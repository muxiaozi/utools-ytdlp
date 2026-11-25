"use strict";

/**
 * 抖音视频解析与下载。
 *
 * yt-dlp 自带的 Douyin 提取器目前无法直接使用（接口要求额外签名），
 * 这里按照社区的接口签名方案直接请求抖音的 Web 详情接口：
 *   1. 通过 /ttwid/register 获取 ttwid；
 *   2. 请求首页，从 x-tt-trace-host 响应头拿到 uifid；
 *   3. 用 uifid + 时间戳 + 固定盐值 + 查询参数计算 x-secsdk-web-signature；
 *   4. 携带签名请求 /aweme/v1/web/aweme/detail/ 获取视频信息。
 *
 * 该方案不需要用户登录，也不需要导出浏览器 Cookie；抖音若调整签名规则，
 * 只需更新 SEC_SALT / 签名算法（见 _signQuery）。
 */

const https = require("node:https");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";
const WEBPAGE_HOST = "https://www.douyin.com/";
const DETAIL_API = "https://www.douyin.com/aweme/v1/web/aweme/detail/";
const TTWID_REGISTER_API = "https://www.douyin.com/ttwid/register";
const SEC_SALT = "A96D855A08C0A9707F8BEF0D9A527E4E";
const AID = 6383;
/** 签名会话有效期，过期后重新获取 ttwid / uifid */
const SESSION_TTL = 10 * 60 * 1000;
const REDIRECT_CODES = [301, 302, 303, 307, 308];

/** 下载质量对应的短边像素上限，与设置页面的选项保持一致 */
const QUALITY_LIMITS = {
  "2160p": 2160,
  "1440p": 1440,
  "1080p": 1080,
  "720p": 720,
  "480p": 480,
  "360p": 360,
  "240p": 240,
  "144p": 144,
};

let session = null;
let infoController = null;

function makeAbortError() {
  const error = new Error("已取消");
  error.name = "AbortError";
  error.code = "ABORT_ERR";
  return error;
}

function isCanceledError(error) {
  return Boolean(
    error && (error.name === "AbortError" || error.code === "ABORT_ERR")
  );
}

function isDouyinHost(hostname) {
  return /(^|\.)(douyin|iesdouyin)\.com$/i.test(hostname || "");
}

/** 从用户输入（可能是一整段分享文案）中提取第一个链接 */
function extractUrlFromText(input) {
  if (!input) {
    return null;
  }
  const text = String(input).trim();
  const match = text.match(/https?:\/\/[^\s"'<>，。！？、；：（）【】]+/i);
  if (!match) {
    return null;
  }
  // 分享文案里的链接后面可能紧跟中文标点或英文标点
  return match[0].replace(/[.,;!?)\]}>]+$/, "");
}

function isDouyinUrl(input) {
  const url = extractUrlFromText(input);
  if (!url) {
    return false;
  }
  try {
    return isDouyinHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** 从抖音链接中提取视频 ID，支持 /video/、/note/、modal_id 等形式 */
function extractVideoId(url) {
  const pathMatch = url.pathname.match(/\/(?:video|note)\/(\d{5,})/);
  if (pathMatch) {
    return pathMatch[1];
  }
  for (const key of ["modal_id", "aweme_id", "item_id", "vid"]) {
    const value = url.searchParams.get(key);
    if (value && /^\d{5,}$/.test(value)) {
      return value;
    }
  }
  return null;
}

function parseSetCookie(setCookie) {
  const cookies = {};
  for (const item of setCookie || []) {
    const pair = String(item).split(";")[0];
    const index = pair.indexOf("=");
    if (index > 0) {
      cookies[pair.slice(0, index).trim()] = pair.slice(index + 1).trim();
    }
  }
  return cookies;
}

function toNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

/**
 * 发起一次普通 HTTP 请求并读取完整响应体
 */
function requestOnce(
  urlString,
  { method = "GET", headers = {}, body, signal, timeout = 30000 } = {}
) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const mod = url.protocol === "http:" ? http : https;
    let settled = false;

    const fail = (error) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(signal && signal.aborted ? makeAbortError() : error);
    };

    const request = mod.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || undefined,
        path: url.pathname + url.search,
        method,
        headers,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("error", fail);
        response.on("end", () => {
          if (settled) {
            return;
          }
          settled = true;
          resolve({
            statusCode: response.statusCode || 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );

    request.on("error", fail);
    request.setTimeout(timeout, () => request.destroy(new Error("请求超时")));

    if (signal) {
      if (signal.aborted) {
        request.destroy(makeAbortError());
      } else {
        signal.addEventListener("abort", () => request.destroy(makeAbortError()), {
          once: true,
        });
      }
    }

    if (body) {
      request.write(body);
    }
    request.end();
  });
}

/**
 * 跟随短链接跳转，直到能从地址中提取出视频 ID
 */
async function resolveVideoIdByRedirects(urlString, signal) {
  let current = urlString;
  for (let hop = 0; hop < 5; hop++) {
    const response = await requestOnce(current, {
      headers: {
        "User-Agent": USER_AGENT,
        Referer: WEBPAGE_HOST,
      },
      signal,
      timeout: 20000,
    });

    if (
      REDIRECT_CODES.includes(response.statusCode) &&
      response.headers.location
    ) {
      current = new URL(response.headers.location, current).toString();
      const id = extractVideoId(new URL(current));
      if (id) {
        return { id, url: current };
      }
      continue;
    }

    const id = extractVideoId(new URL(current));
    return id ? { id, url: current } : null;
  }
  return null;
}

/**
 * 把用户输入（链接或分享文案）转换成抖音视频的规范地址
 *
 * @param {string} input
 * @returns {Promise<{ id: string; url: string } | null>} 不是抖音链接时返回 null
 */
async function normalize(input, { signal } = {}) {
  const raw = extractUrlFromText(input);
  if (!raw) {
    return null;
  }

  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (!isDouyinHost(url.hostname)) {
    return null;
  }

  const directId = extractVideoId(url);
  if (directId) {
    return { id: directId, url: `${WEBPAGE_HOST}video/${directId}` };
  }

  // v.douyin.com 等短链接需要先跟随跳转
  const resolved = await resolveVideoIdByRedirects(url.toString(), signal);
  if (!resolved) {
    return null;
  }
  return { id: resolved.id, url: `${WEBPAGE_HOST}video/${resolved.id}` };
}

/**
 * 获取请求签名所需的 ttwid 和 uifid，短时间内复用
 */
async function getSession(signal, force = false) {
  if (!force && session && Date.now() - session.at < SESSION_TTL) {
    return session;
  }

  const csrf = crypto.randomBytes(16).toString("hex");

  const registerBody = JSON.stringify({ aid: AID, service: "www.douyin.com" });
  const registerResponse = await requestOnce(TTWID_REGISTER_API, {
    method: "POST",
    headers: {
      "User-Agent": USER_AGENT,
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(registerBody),
      Referer: WEBPAGE_HOST,
    },
    body: registerBody,
    signal,
  });

  const registerCookies = parseSetCookie(registerResponse.headers["set-cookie"]);
  const ttwid = registerCookies.ttwid;
  if (!ttwid) {
    throw new Error("获取抖音访问凭证失败，请稍后重试");
  }

  const homeResponse = await requestOnce(WEBPAGE_HOST, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      Referer: WEBPAGE_HOST,
      Cookie: `ttwid=${ttwid}; passport_csrf_token=${csrf}`,
    },
    signal,
  });

  const homeCookies = parseSetCookie(homeResponse.headers["set-cookie"]);
  const uifid =
    homeResponse.headers["x-tt-trace-host"] ||
    homeCookies.uifid ||
    homeCookies.UIFID ||
    homeCookies.UIFID_TEMP ||
    registerCookies.uifid;
  if (!uifid) {
    throw new Error("获取抖音签名标识失败，请稍后重试");
  }

  session = {
    ttwid,
    csrf,
    uifid: String(uifid),
    at: Date.now(),
  };
  return session;
}

/** 按抖音要求对查询参数签名 */
function signQuery(query, currentSession) {
  const uifid = currentSession.uifid;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signedQuery = { ...query, uifid, timestamp };
  const encoded = Object.entries(signedQuery)
    .map(
      ([key, value]) =>
        `${encodeURIComponent(key)}=${encodeURIComponent(value)}`
    )
    .join("&");
  const signature = crypto
    .createHash("md5")
    .update(`${uifid}_${timestamp}_${SEC_SALT}_${encoded}`)
    .digest("hex");
  return `${encoded}&x-secsdk-web-signature=${signature}`;
}

/**
 * 请求视频详情，失败时刷新签名会话重试一次
 */
async function getAwemeDetail(videoId, signal) {
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const currentSession = await getSession(signal, attempt > 0);
      const query = signQuery({ aweme_id: videoId, aid: AID }, currentSession);
      const response = await requestOnce(`${DETAIL_API}?${query}`, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "application/json, text/plain, */*",
          "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
          Referer: `${WEBPAGE_HOST}video/${videoId}`,
          Cookie: `ttwid=${currentSession.ttwid}; passport_csrf_token=${currentSession.csrf}`,
        },
        signal,
      });

      if (response.statusCode !== 200) {
        throw new Error(`抖音接口请求失败 (HTTP ${response.statusCode})`);
      }

      let json;
      try {
        json = JSON.parse(response.body.toString("utf8"));
      } catch {
        throw new Error("抖音接口返回数据异常");
      }

      if (json && json.aweme_detail) {
        return json.aweme_detail;
      }

      // 详情为空通常是签名会话失效，丢弃后重试
      session = null;
      lastError = new Error("抖音视频信息获取失败，视频可能已删除或设为私密");
    } catch (error) {
      if (isCanceledError(error) || (signal && signal.aborted)) {
        throw makeAbortError();
      }
      session = null;
      lastError = error;
    }
  }
  throw lastError;
}

function firstUrl(image) {
  return (image && Array.isArray(image.url_list) && image.url_list[0]) || "";
}

function parseGearQuality(gearName) {
  const match = /(\d{3,4})/.exec(gearName || "");
  return match ? Number(match[1]) : undefined;
}

/**
 * 汇总所有可用清晰度
 */
function buildCandidates(detail) {
  const video = detail.video || {};
  const candidates = [];
  const seen = new Set();

  for (const item of Array.isArray(video.bit_rate) ? video.bit_rate : []) {
    const playAddress = item && item.play_addr;
    const urls = (playAddress && playAddress.url_list
      ? playAddress.url_list
      : []
    ).filter(Boolean);
    if (!urls.length) {
      continue;
    }
    // 各清晰度的 play_addr.uri 可能相同，不能用它去重
    const key = urls[0];
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);

    let shortSide = parseGearQuality(item.gear_name);
    if (!shortSide && video.width && video.height) {
      shortSide = Math.min(video.width, video.height);
    }

    candidates.push({
      urls,
      size: playAddress.data_size,
      shortSide: shortSide || 0,
      height: playAddress.height,
      fps: toNumber(item.FPS),
      label: shortSide ? `${shortSide}p` : "mp4",
      isH265: item.is_h265 === 1 || item.is_h265 === "1",
      bitrate: toNumber(item.bit_rate) || 0,
    });
  }

  // bit_rate 为空时退回主播放地址
  const playAddress = video.play_addr;
  if (
    playAddress &&
    Array.isArray(playAddress.url_list) &&
    playAddress.url_list.length
  ) {
    const key = playAddress.url_list[0];
    if (!seen.has(key)) {
      const shortSide =
        (video.width &&
          video.height &&
          Math.min(video.width, video.height)) ||
        parseGearQuality(playAddress.url_key) ||
        playAddress.height ||
        0;
      candidates.push({
        urls: playAddress.url_list.filter(Boolean),
        size: playAddress.data_size,
        shortSide,
        height: playAddress.height,
        fps: undefined,
        label: shortSide ? `${shortSide}p` : "mp4",
        isH265: /_h265_/i.test(playAddress.url_key || ""),
        bitrate: 0,
      });
    }
  }

  return candidates;
}

/**
 * 根据设置中的下载质量选择清晰度
 */
function selectCandidate(candidates, quality) {
  if (quality === "lowest") {
    return [...candidates].sort(
      (a, b) =>
        a.shortSide - b.shortSide ||
        Number(a.isH265) - Number(b.isH265) ||
        a.bitrate - b.bitrate
    )[0];
  }

  const limit = QUALITY_LIMITS[quality];
  if (!limit) {
    return [...candidates].sort(
      (a, b) =>
        b.shortSide - a.shortSide ||
        Number(a.isH265) - Number(b.isH265) ||
        b.bitrate - a.bitrate
    )[0];
  }

  const allowed = candidates.filter((item) => item.shortSide <= limit);
  if (allowed.length) {
    return allowed.sort(
      (a, b) =>
        b.shortSide - a.shortSide ||
        Number(a.isH265) - Number(b.isH265) ||
        b.bitrate - a.bitrate
    )[0];
  }

  // 所有清晰度都高于目标时，选最低分辨率中码率最低的
  const minShortSide = Math.min(...candidates.map((item) => item.shortSide));
  return candidates
    .filter((item) => item.shortSide === minShortSide)
    .sort(
      (a, b) => Number(a.isH265) - Number(b.isH265) || a.bitrate - b.bitrate
    )[0];
}

/**
 * 抖音网页在没有文案时会把标题生成为
 * “{作者昵称}在抖音记录美好生活{YYYYMMDD}”，这里保持一致
 */
function makeFallbackTitle(detail) {
  const nickname = (detail.author && detail.author.nickname) || "";
  const timestamp = toNumber(detail.create_time);
  if (!nickname) {
    return "抖音视频";
  }
  if (!timestamp || timestamp <= 0) {
    return `${nickname}的抖音视频`;
  }
  // 抖音按北京时间生成日期
  const date = new Date((timestamp + 8 * 3600) * 1000);
  const day = [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
  ].join("");
  return `${nickname}在抖音记录美好生活${day}`;
}

/**
 * 把接口返回的数据转换成与 yt-dlp 解析结果一致的字段
 */
function buildVideoInfo(detail, canonicalUrl, quality, fallbackId) {
  const video = detail.video || {};
  const candidates = buildCandidates(detail);

  if (!candidates.length) {
    if (Array.isArray(detail.images) && detail.images.length) {
      throw new Error("暂不支持下载抖音图文作品");
    }
    throw new Error("未找到可下载的视频，可能是直播或图文作品");
  }

  const selected = selectCandidate(candidates, quality);
  const title =
    String(
      detail.desc ||
        detail.item_title ||
        detail.preview_title ||
        detail.caption ||
        ""
    ).trim() || makeFallbackTitle(detail);

  return {
    id: String(detail.aweme_id || fallbackId || ""),
    title,
    original_url: canonicalUrl,
    filesize_approx: selected.size || video.play_addr?.data_size || 0,
    thumbnail:
      firstUrl(video.cover) ||
      firstUrl(video.origin_cover) ||
      firstUrl(video.dynamic_cover),
    extractor_key: "Douyin",
    format: selected.label,
    width: video.width || 0,
    height: video.height || 0,
    uploader: (detail.author && detail.author.nickname) || "",
    uploader_id: (detail.author && detail.author.sec_uid) || "",
    description: detail.desc || "",
    duration: video.duration ? video.duration / 1000 : 0,
    fps: selected.fps,
    ext: "mp4",
    playlist_index: null,
    playlist_count: null,
    n_entries: null,
  };
}

function sanitizeFilename(name) {
  return String(name || "")
    .replace(/[\\/:*?"<>|]/g, "_")
    .slice(0, 120);
}

function resolveOutputPath(template, { id, ext, title }) {
  if (!template) {
    throw new Error("下载目录未设置");
  }
  let outputPath = String(template)
    .replace(/%\(id\)s/g, id)
    .replace(/%\(ext\)s/g, ext)
    .replace(/%\(title\)s/g, sanitizeFilename(title));
  if (!path.extname(outputPath)) {
    outputPath += `.${ext}`;
  }
  return outputPath;
}

/**
 * 打开视频流，自动跟随 CDN 跳转
 */
function openStream(urlString, { headers, signal, redirects = 5 } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const mod = url.protocol === "http:" ? http : https;

    const request = mod.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || undefined,
        path: url.pathname + url.search,
        method: "GET",
        headers,
      },
      (response) => {
        if (
          REDIRECT_CODES.includes(response.statusCode) &&
          response.headers.location &&
          redirects > 0
        ) {
          response.resume();
          openStream(
            new URL(response.headers.location, urlString).toString(),
            { headers, signal, redirects: redirects - 1 }
          ).then(resolve, reject);
          return;
        }
        resolve({ response, url: urlString });
      }
    );

    request.on("error", (error) =>
      reject(signal && signal.aborted ? makeAbortError() : error)
    );
    request.setTimeout(60000, () => request.destroy(new Error("下载超时")));

    if (signal) {
      if (signal.aborted) {
        request.destroy(makeAbortError());
      } else {
        signal.addEventListener("abort", () => request.destroy(makeAbortError()), {
          once: true,
        });
      }
    }

    request.end();
  });
}

/**
 * 下载单个视频地址到临时文件，完成后重命名为目标文件
 */
async function downloadOne(url, targetPath, expectedSize, options) {
  const { onProgress, signal } = options;

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.part`;
  try {
    fs.unlinkSync(tempPath);
  } catch {
    // 临时文件不存在时忽略
  }

  const { response } = await openStream(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Referer: WEBPAGE_HOST,
      Accept: "*/*",
    },
    signal,
  });

  if (response.statusCode !== 200 && response.statusCode !== 206) {
    response.resume();
    throw new Error(`抖音视频下载失败 (HTTP ${response.statusCode})`);
  }

  const total =
    Number(response.headers["content-length"]) || expectedSize || 0;

  await new Promise((resolve, reject) => {
    const output = fs.createWriteStream(tempPath);
    let downloaded = 0;
    let lastTime = Date.now();
    let lastBytes = 0;
    let settled = false;

    const fail = (error) => {
      if (settled) {
        return;
      }
      settled = true;
      response.destroy();
      output.destroy();
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // 忽略清理失败
      }
      reject(signal && signal.aborted ? makeAbortError() : error);
    };

    response.on("data", (chunk) => {
      downloaded += chunk.length;
      const now = Date.now();
      if (onProgress && now - lastTime >= 100) {
        const seconds = (now - lastTime) / 1000;
        onProgress({
          downloaded,
          total,
          speed: seconds > 0 ? Math.round((downloaded - lastBytes) / seconds) : 0,
          percentage: total
            ? Math.min(100, Math.floor((downloaded / total) * 100))
            : 0,
        });
        lastTime = now;
        lastBytes = downloaded;
      }
    });

    response.on("error", fail);
    response.on("aborted", () => fail(new Error("下载连接中断")));
    output.on("error", fail);

    output.on("finish", () => {
      if (settled) {
        return;
      }
      output.close(() => {
        try {
          fs.renameSync(tempPath, targetPath);
          settled = true;
          if (onProgress) {
            onProgress({
              downloaded,
              total: total || downloaded,
              speed: 0,
              percentage: 100,
            });
          }
          resolve();
        } catch (error) {
          fail(error);
        }
      });
    });

    response.pipe(output);
  });
}

async function downloadCandidate(candidate, targetPath, options) {
  // 已存在同样大小的文件时直接复用，避免重复下载
  if (fs.existsSync(targetPath)) {
    const size = fs.statSync(targetPath).size;
    if (!candidate.size || size === candidate.size) {
      if (options.onProgress) {
        options.onProgress({
          downloaded: size,
          total: size,
          speed: 0,
          percentage: 100,
        });
      }
      return;
    }
  }

  let lastError;
  for (const url of candidate.urls) {
    try {
      await downloadOne(url, targetPath, candidate.size, options);
      return;
    } catch (error) {
      if (isCanceledError(error) || (options.signal && options.signal.aborted)) {
        throw makeAbortError();
      }
      lastError = error;
    }
  }
  throw lastError || new Error("抖音视频下载失败");
}

/**
 * 解析抖音视频信息，返回结构与 yt-dlp 的解析结果一致
 */
async function getInfoAsync(input) {
  const controller = new AbortController();
  infoController = controller;
  const signal = controller.signal;

  try {
    const normalized = await normalize(input, { signal });
    if (!normalized) {
      throw new Error("无法识别的抖音链接，请检查链接是否正确");
    }
    const detail = await getAwemeDetail(normalized.id, signal);
    return buildVideoInfo(detail, normalized.url, "highest", normalized.id);
  } catch (error) {
    if (signal.aborted) {
      throw makeAbortError();
    }
    throw error;
  } finally {
    if (infoController === controller) {
      infoController = null;
    }
  }
}

/** 取消正在进行的链接解析 */
function cancelInfo() {
  if (!infoController) {
    return;
  }
  const controller = infoController;
  infoController = null;
  controller.abort();
}

/**
 * 下载抖音视频，返回结构与 ytdlp.downloadAsync 一致
 */
async function downloadAsync(input, options = {}) {
  const normalized = await normalize(input);
  if (!normalized) {
    throw new Error("无法识别的抖音链接，请检查链接是否正确");
  }

  const detail = await getAwemeDetail(normalized.id);
  const info = buildVideoInfo(
    detail,
    normalized.url,
    options.quality,
    normalized.id
  );
  const candidate = selectCandidate(buildCandidates(detail), options.quality);

  const outputPath = resolveOutputPath(options.output, {
    id: normalized.id,
    ext: "mp4",
    title: info.title,
  });

  await downloadCandidate(candidate, outputPath, {
    onProgress: options.onProgress,
  });

  return { filePaths: [outputPath], info: [info] };
}

module.exports = {
  isDouyinUrl,
  normalize,
  getInfoAsync,
  downloadAsync,
  cancelInfo,
  isCanceledError,
};

"use strict";

/**
 * 微信视频号解析与下载。
 *
 * 视频号的分享链接（weixin.qq.com/sph/xxx）只是一个拉起微信客户端的启动页，
 * 浏览器里拿不到视频地址，yt-dlp 也没有对应的提取器。官方链路需要两步：
 *   1. 用腾讯元宝的登录态请求 /api/weixin/get_parse_result，
 *      得到带回放 token 和 exportId 的 playable_url；
 *   2. 再用这两个值请求视频号预览接口 feed/get_feed_info，
 *      才能拿到 h264 / h265 的视频地址。
 *
 * 登录态由设置页通过 uTools 浏览器扫码获得，保存在插件设置里。
 * 视频地址是临时的，解析后需要尽快下载。
 */

const https = require("node:https");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const DESKTOP_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36";
const YUANBAO_ORIGIN = "https://yuanbao.tencent.com";
const CHANNELS_ORIGIN = "https://channels.weixin.qq.com";
const PREVIEW_PAGE = `${CHANNELS_ORIGIN}/finder-preview/pages/feed`;
const PREVIEW_API = `${CHANNELS_ORIGIN}/finder-preview/api/feed/get_feed_info`;
const PREVIEW_API_PAGE_URL = encodeURIComponent(PREVIEW_PAGE);
/** 元宝解析接口使用的 agent id，与网页端保持一致 */
const AGENT_ID = "naQivTmsDa/cf4d0079-ed1b-4c55-a3f3-2ca1379727d1";
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
const SPH_ID_RE = /^[A-Za-z0-9_-]+$/;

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

/**
 * 从分享链接中提取短 ID
 *
 * 支持：
 *   - https://weixin.qq.com/sph/<id>
 *   - https://channels.weixin.qq.com/finder-preview/pages/sph?id=<id>
 *
 * @returns {{ shortId: string; shareUrl: string } | null}
 */
function parseShareUrl(input) {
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

  if (/(^|\.)weixin\.qq\.com$/i.test(url.hostname)) {
    const match = url.pathname.match(/^\/sph\/([A-Za-z0-9_-]+)/);
    if (match) {
      return {
        shortId: match[1],
        shareUrl: `https://weixin.qq.com/sph/${match[1]}`,
      };
    }
  }

  if (/(^|\.)channels\.weixin\.qq\.com$/i.test(url.hostname)) {
    if (/^\/finder-preview\/pages\/sph\/?$/.test(url.pathname)) {
      const id = url.searchParams.get("id");
      if (id && SPH_ID_RE.test(id)) {
        return {
          shortId: id,
          shareUrl: `https://weixin.qq.com/sph/${id}`,
        };
      }
    }
  }

  return null;
}

function isWechatChannelsUrl(input) {
  return Boolean(parseShareUrl(input));
}

/**
 * 发起一次 HTTP 请求并读取完整响应体
 */
function requestOnce(
  urlString,
  { method = "GET", headers = {}, body, signal, timeout = 30000 } = {}
) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const mod = url.protocol === "http:" ? http : https;
    const payload = body ? Buffer.from(body) : null;
    const requestHeaders = payload
      ? { "Content-Length": payload.length, ...headers }
      : headers;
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
        headers: requestHeaders,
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

    if (payload) {
      request.write(payload);
    }
    request.end();
  });
}

function parseJson(buffer, label) {
  try {
    return JSON.parse(buffer.toString("utf8"));
  } catch {
    throw new Error(`${label}返回数据异常`);
  }
}

function isSuccessStatus(statusCode) {
  return statusCode >= 200 && statusCode < 300;
}

/** 检查登录态里是否带着元宝的登录 Cookie */
function hasLoginCookie(cookie) {
  return /(?:^|;\s*)hy_(?:user|token)=/.test(String(cookie || ""));
}

/** 去掉接口错误信息里可能混入的 HTML 标签 */
function plainText(value) {
  return String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function yuanbaoHeaders(cookie, extra) {
  return {
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    Origin: YUANBAO_ORIGIN,
    Referer: `${YUANBAO_ORIGIN}/chat/${AGENT_ID}`,
    "User-Agent": DESKTOP_UA,
    "X-Requested-With": "XMLHttpRequest",
    "X-Source": "web",
    "X-Platform": "mac",
    Cookie: cookie,
    ...extra,
  };
}

function assertLoginCookie(cookie) {
  if (!hasLoginCookie(cookie)) {
    throw new Error(
      "微信视频号需要先登录腾讯元宝：请到「设置 → 微信视频号」扫码登录后重试"
    );
  }
}

function loginExpiredError() {
  return new Error(
    "腾讯元宝登录已过期，请到「设置 → 微信视频号」重新扫码登录"
  );
}

function pickUserId(userInfo) {
  const data =
    userInfo && typeof userInfo.data === "object" && userInfo.data
      ? userInfo.data
      : userInfo || {};
  for (const key of ["userId", "userid", "user_id", "id"]) {
    const value = data[key];
    if (value) {
      return String(value);
    }
  }
  return "";
}

/** 获取元宝登录用户 ID，顺便验证登录态是否有效 */
async function getUserId(cookie, signal) {
  const response = await requestOnce(`${YUANBAO_ORIGIN}/api/getuserinfo`, {
    headers: yuanbaoHeaders(cookie),
    signal,
    timeout: 20000,
  });

  if (response.statusCode === 401 || response.statusCode === 403) {
    throw loginExpiredError();
  }
  if (!isSuccessStatus(response.statusCode)) {
    throw new Error(`腾讯元宝登录检查失败 (HTTP ${response.statusCode})`);
  }

  return pickUserId(parseJson(response.body, "腾讯元宝"));
}

/**
 * 让元宝解析分享链接，返回带回放 token / exportId 的数据
 */
async function parseShareUrlOnYuanbao(shareUrl, cookie, userId, signal) {
  const extra = {
    "Content-Type": "application/json",
    "X-AgentID": AGENT_ID,
  };
  if (userId) {
    extra["T-UserID"] = userId;
    extra["X-ID"] = userId;
  }

  const response = await requestOnce(
    `${YUANBAO_ORIGIN}/api/weixin/get_parse_result`,
    {
      method: "POST",
      headers: yuanbaoHeaders(cookie, extra),
      body: JSON.stringify({
        type: "video_channel_url",
        url: shareUrl,
        scene: 1,
      }),
      signal,
      timeout: 30000,
    }
  );

  if (response.statusCode === 401 || response.statusCode === 403) {
    throw loginExpiredError();
  }
  if (!isSuccessStatus(response.statusCode)) {
    throw new Error(`腾讯元宝解析失败 (HTTP ${response.statusCode})`);
  }

  const json = parseJson(response.body, "腾讯元宝");
  if (json && json.code != null && json.code !== 0) {
    const message = plainText(json.msg || json.message || json.code);
    throw new Error(`腾讯元宝解析失败：${message || "未知错误"}`);
  }

  const data = (json && json.data) || {};
  if (!data.playable_url && !data.wx_export_id) {
    throw new Error(
      "视频号解析失败：链接可能已失效、内容被删除或仅作者可见"
    );
  }
  return data;
}

/** 从 playable_url 中取出回放 token 和 exportId */
function tokenEidFromParse(data) {
  let token = "";
  let eid = "";

  const playable = data.playable_url || "";
  if (playable) {
    try {
      const url = new URL(playable);
      token = url.searchParams.get("token") || "";
      eid = url.searchParams.get("eid") || url.searchParams.get("exportId") || "";
    } catch {
      // playable_url 不是合法地址时只使用 wx_export_id
    }
  }

  if (!eid) {
    eid = data.wx_export_id || "";
  }
  return { token, eid };
}

function generateRid() {
  return `${Date.now().toString(16)}-${crypto.randomBytes(4).toString("hex")}`;
}

/**
 * 请求视频号预览接口，拿到包含视频地址的 feedInfo
 */
async function fetchFeedInfo(token, eid, signal) {
  const referer =
    `${PREVIEW_PAGE}?entry_card_type=48&comment_scene=39&appid=0` +
    `&token=${encodeURIComponent(token)}&entry_scene=0&eid=${encodeURIComponent(eid)}`;

  const response = await requestOnce(
    `${PREVIEW_API}?_rid=${generateRid()}&_pageUrl=${PREVIEW_API_PAGE_URL}`,
    {
      method: "POST",
      headers: {
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Content-Type": "application/json",
        Origin: CHANNELS_ORIGIN,
        Referer: referer,
        "User-Agent": DESKTOP_UA,
      },
      body: JSON.stringify({
        baseReq: { generalToken: token },
        exportId: eid,
      }),
      signal,
      timeout: 30000,
    }
  );

  if (!isSuccessStatus(response.statusCode)) {
    throw new Error(`视频号详情请求失败 (HTTP ${response.statusCode})`);
  }

  const json = parseJson(response.body, "视频号详情接口");
  if (json && json.errCode != null && json.errCode !== 0) {
    throw new Error(
      `视频号详情请求失败：${plainText(json.errMsg) || json.errCode}`
    );
  }

  const data = (json && json.data) || {};
  const errMsg = data.errMsg;
  if (
    errMsg &&
    (errMsg.type !== 0 ||
      plainText(errMsg.title) ||
      plainText(errMsg.content))
  ) {
    const message = [plainText(errMsg.title), plainText(errMsg.content)]
      .filter(Boolean)
      .join("：");
    throw new Error(`视频号内容无法播放：${message || `错误码 ${errMsg.type}`}`);
  }

  const feedInfo = data.feedInfo;
  if (!feedInfo) {
    throw new Error("视频号详情返回为空，链接可能已失效");
  }
  return { data, feedInfo };
}

/** 把毫秒/秒混用的时长字段统一成秒 */
function toDuration(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    return 0;
  }
  const seconds = number > 10000 ? number / 1000 : number;
  return seconds >= 1 && seconds <= 36000 ? Math.round(seconds) : 0;
}

function extractDuration(feedInfo) {
  const blobs = [
    feedInfo,
    feedInfo.h264VideoInfo || {},
    feedInfo.h265VideoInfo || {},
  ];
  for (const blob of blobs) {
    for (const key of [
      "videoPlayLen",
      "videoDuration",
      "duration",
      "playLen",
      "videoLen",
    ]) {
      const seconds = toDuration(blob[key]);
      if (seconds) {
        return seconds;
      }
    }
  }
  return 0;
}

/**
 * 选择视频地址：H.264 兼容性最好，其次通用地址，最后才用 H.265
 */
function pickVideoUrl(feedInfo) {
  const h264 = String(
    (feedInfo.h264VideoInfo && feedInfo.h264VideoInfo.videoUrl) || ""
  ).trim();
  if (h264) {
    return h264;
  }
  const generic = String(feedInfo.videoUrl || "").trim();
  if (generic) {
    return generic;
  }
  return String(
    (feedInfo.h265VideoInfo && feedInfo.h265VideoInfo.videoUrl) || ""
  ).trim();
}

/**
 * 把接口返回的数据转换成与 yt-dlp 解析结果一致的字段
 */
function buildVideoInfo(data, feedInfo, shareUrl, shortId) {
  if (feedInfo.mediaType === 2) {
    throw new Error("暂不支持下载视频号图文内容");
  }

  const videoUrl = pickVideoUrl(feedInfo);
  if (!videoUrl) {
    throw new Error(
      "未找到可下载的视频，可能是直播回放、图文内容或视频已下架"
    );
  }

  const author = (data.authorInfo && data.authorInfo.nickname) || "";
  const description = String(feedInfo.description || "").trim();
  const title = description || (author ? `${author}的视频号视频` : "视频号视频");

  return {
    info: {
      id: shortId,
      title,
      original_url: shareUrl,
      filesize_approx: 0,
      thumbnail: feedInfo.coverUrl || "",
      extractor_key: "WeChatChannels",
      format: "mp4",
      width: 0,
      height: 0,
      uploader: author,
      uploader_id: "",
      description,
      duration: extractDuration(feedInfo),
      fps: undefined,
      ext: "mp4",
      playlist_index: null,
      playlist_count: null,
      n_entries: null,
    },
    videoUrl,
  };
}

/**
 * 解析视频号链接，返回视频信息与临时视频地址
 */
async function resolve(input, { cookie, signal } = {}) {
  const parsed = parseShareUrl(input);
  if (!parsed) {
    throw new Error("无法识别的视频号链接，请检查链接是否正确");
  }

  assertLoginCookie(cookie);

  const userId = await getUserId(cookie, signal);
  const parseData = await parseShareUrlOnYuanbao(
    parsed.shareUrl,
    cookie,
    userId,
    signal
  );
  const { token, eid } = tokenEidFromParse(parseData);
  if (!eid) {
    throw new Error("视频号解析失败：没有获取到内容标识，请稍后重试");
  }

  const { data, feedInfo } = await fetchFeedInfo(token, eid, signal);
  const result = buildVideoInfo(data, feedInfo, parsed.shareUrl, parsed.shortId);
  return { ...parsed, ...result };
}

/**
 * 解析视频号视频信息，返回结构与 yt-dlp 的解析结果一致
 */
async function getInfoAsync(input, { cookie } = {}) {
  const controller = new AbortController();
  infoController = controller;

  try {
    const resolved = await resolve(input, {
      cookie,
      signal: controller.signal,
    });
    return resolved.info;
  } catch (error) {
    if (controller.signal.aborted) {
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
          REDIRECT_CODES.has(response.statusCode) &&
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
 * 下载视频到临时文件，完成后重命名为目标文件
 */
async function downloadOne(url, targetPath, options) {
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
      "User-Agent": DESKTOP_UA,
      Referer: `${CHANNELS_ORIGIN}/`,
      Accept: "*/*",
    },
    signal,
  });

  if (response.statusCode !== 200 && response.statusCode !== 206) {
    response.resume();
    throw new Error(`视频号视频下载失败 (HTTP ${response.statusCode})`);
  }

  const total = Number(response.headers["content-length"]) || 0;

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

/**
 * 下载视频号视频，返回结构与 ytdlp.downloadAsync 一致
 */
async function downloadAsync(input, options = {}) {
  const resolved = await resolve(input, { cookie: options.cookie });

  const outputPath = resolveOutputPath(options.output, {
    id: resolved.shortId,
    ext: "mp4",
    title: resolved.info.title,
  });

  // 已存在同样大小的文件时直接复用（文件大小未知时只要文件存在就跳过）
  if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0) {
    if (options.onProgress) {
      const size = fs.statSync(outputPath).size;
      options.onProgress({
        downloaded: size,
        total: size,
        speed: 0,
        percentage: 100,
      });
    }
    return { filePaths: [outputPath], info: [resolved.info] };
  }

  await downloadOne(resolved.videoUrl, outputPath, {
    onProgress: options.onProgress,
  });

  return { filePaths: [outputPath], info: [resolved.info] };
}

module.exports = {
  isWechatChannelsUrl,
  parseShareUrl,
  getInfoAsync,
  downloadAsync,
  cancelInfo,
  isCanceledError,
};

"use strict";

/**
 * 小红书链接处理。
 *
 * 笔记内容本身由 yt-dlp 的 XiaoHongShu 提取器解析（读取笔记页面里的
 * window.__INITIAL_STATE__），这里只负责 yt-dlp 做不到的部分：
 *   1. 从分享文案中提取链接；
 *   2. 把 xhslink.com / xhslink.cn 短链接还原成带 xsec_token 的笔记地址。
 *      短链接必须用手机 UA 请求，否则会被跳转到首页或登录页；
 *   3. 把 yt-dlp 的原始报错转换成对用户更有意义的提示。
 *
 * 注意：小红书的 xsec_token 有有效期，过期后页面会返回“当前笔记暂时无法浏览”，
 * 此时只能让用户重新复制分享链接。
 */

const https = require("node:https");
const http = require("node:http");

const MOBILE_USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const WEBPAGE_HOST = "https://www.xiaohongshu.com/";
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
const NOTE_PATH_RE = /\/(?:explore|discovery\/item|red_video)\/([0-9a-f]{16,32})/i;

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

function isXiaohongshuHost(hostname) {
  return /(^|\.)(xiaohongshu\.com|rednote\.com|xhslink\.com|xhslink\.cn)$/i.test(
    hostname || ""
  );
}

/** 笔记页所在的域名（rednote.com 是小红书的海外域名） */
function isNoteHost(hostname) {
  return /(^|\.)(xiaohongshu\.com|rednote\.com)$/i.test(hostname || "");
}

function isShortHost(hostname) {
  return /(^|\.)xhslink\.(com|cn)$/i.test(hostname || "");
}

function isXiaohongshuUrl(input) {
  const url = extractUrlFromText(input);
  if (!url) {
    return false;
  }
  try {
    return isXiaohongshuHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** 从笔记地址中提取笔记 ID */
function extractNoteId(url) {
  const match = url.pathname.match(NOTE_PATH_RE);
  return match ? match[1] : null;
}

function isNoteUrl(url) {
  return isNoteHost(url.hostname) && Boolean(extractNoteId(url));
}

/**
 * 统一成笔记地址：保留原有的 /explore/ 或 /discovery/item/ 路径，
 * 旧版 /red_video/ 改成 /explore/，查询参数（含 xsec_token）原样保留。
 * 域名统一用 www.xiaohongshu.com，yt-dlp 的提取器只认这个域名。
 */
function buildNoteUrl(url, noteId) {
  const pathMatch = url.pathname.match(NOTE_PATH_RE);
  let pathname = pathMatch ? pathMatch[0] : `/explore/${noteId}`;
  pathname = pathname.replace(/^\/red_video\//i, "/explore/");

  const canonical = new URL(pathname, WEBPAGE_HOST);
  canonical.search = url.search;
  return canonical.toString();
}

/**
 * 发起一次 HTTP 请求，默认读取完整响应体
 */
function requestOnce(
  urlString,
  { headers = {}, signal, timeout = 20000, readBody = true } = {}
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
        method: "GET",
        headers,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => {
          if (readBody) {
            chunks.push(chunk);
          }
        });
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

    request.end();
  });
}

/**
 * 跟随短链接跳转，直到拿到带 xsec_token 的笔记地址
 *
 * @returns {Promise<string | null>} 短链接失效时返回 null
 */
async function resolveShortLink(urlString, signal) {
  let current = urlString;

  for (let hop = 0; hop < 6; hop++) {
    const response = await requestOnce(current, {
      headers: {
        "User-Agent": MOBILE_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        Referer: WEBPAGE_HOST,
      },
      signal,
      timeout: 15000,
    });

    const location = response.headers.location;
    if (REDIRECT_CODES.has(response.statusCode) && location) {
      const next = new URL(location, current);
      if (isNoteUrl(next)) {
        return next.toString();
      }
      // 失效的短链接会被跳到首页、登录页或 404 页
      if (!isShortHost(next.hostname)) {
        return null;
      }
      current = next.toString();
      continue;
    }

    if (isNoteUrl(new URL(current))) {
      return current;
    }

    // 少数情况下短链接返回的是带跳转地址的 HTML 页面
    if (response.body.length) {
      const match = response.body
        .toString("utf8")
        .match(
          /https?:\/\/www\.(?:xiaohongshu|rednote)\.com\/(?:explore|discovery\/item)\/[0-9a-f]{16,32}[^"'<>\\\s]*/i
        );
      if (match) {
        return match[0].replace(/&amp;/g, "&");
      }
    }
    return null;
  }

  return null;
}

/**
 * 把用户输入转换成 yt-dlp 能直接解析的笔记地址
 *
 * @param {string} input 笔记链接或分享文案
 * @param {{ signal?: AbortSignal }} options
 * @returns {Promise<string | null>} 不是小红书链接时返回 null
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
  if (!isXiaohongshuHost(url.hostname)) {
    return null;
  }

  const noteId = extractNoteId(url);
  if (noteId) {
    return buildNoteUrl(url, noteId);
  }

  if (isShortHost(url.hostname)) {
    const resolved = await resolveShortLink(url.toString(), signal);
    if (!resolved) {
      throw new Error(
        "小红书分享链接已失效或无法解析，请在小红书 App 中重新复制分享链接"
      );
    }
    const resolvedUrl = new URL(resolved);
    const resolvedId = extractNoteId(resolvedUrl);
    return resolvedId ? buildNoteUrl(resolvedUrl, resolvedId) : resolved;
  }

  // 小红书站点上的非笔记地址（如用户主页），交给 yt-dlp 判断
  return null;
}

/**
 * 把 yt-dlp 针对小红书的报错换成更明确的提示
 */
function toFriendlyError(error) {
  const message = String((error && error.message) || error || "");

  if (/No video formats found/i.test(message)) {
    return new Error(
      "小红书笔记解析失败：分享链接可能已失效，或该笔记中没有视频（图文笔记暂不支持）。请在小红书 App 中重新复制分享链接后重试"
    );
  }

  if (/Unsupported URL/i.test(message)) {
    return new Error(
      "当前 yt-dlp 版本不支持小红书，请在设置页面更新 yt-dlp 组件后重试"
    );
  }

  return error;
}

module.exports = {
  isXiaohongshuUrl,
  normalize,
  isCanceledError,
  toFriendlyError,
};

const { YtDlp, helpers } = require("./ytdlp-nodejs");
const douyin = require("./douyin");
const xiaohongshu = require("./xiaohongshu");
const wechatChannels = require("./wechat_channels");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");

/**
 * 检测文件是否存在
 * @param {string} filePath
 * @returns {boolean}
 */
window.fileExists = (filePath) => {
  return fs.existsSync(filePath);
};

/**
 * 删除文件
 * @param {string} filePath
 */
window.deleteFile = (filePath) => {
  fs.unlinkSync(filePath);
};

/**
 * 重命名/移动文件
 * @param {string} srcPath 源文件路径
 * @param {string} destPath 目标文件路径
 */
window.renameFile = (srcPath, destPath) => {
  fs.renameSync(srcPath, destPath);
};

/**
 * 获取文件大小（单位：字节）
 * @param {string} filePath 文件路径
 * @returns {number}
 */
window.fileSize = (filePath) => {
  return fs.statSync(filePath).size;
};

/**
 * 创建文件夹
 * @param {string} dirPath 文件夹路径
 */
window.mkdir = (dirPath) => {
  fs.mkdirSync(dirPath, { recursive: true });
};

/**
 * 设置文件权限
 * @param {string} path 文件路径
 * @param {string | number} mode 文件权限
 */
window.chmod = (path, mode) => {
  fs.chmodSync(path, mode);
};

/**
 * 合并路径
 * @param {string[]} args
 */
window.pathJoin = (...args) => {
  return path.join(...args);
};

/**
 * 异步下载文件
 * @param {string} url 下载链接
 * @param {string} outputPath 文件保存路径
 *
 * @returns {Promise<void>}
 */
window.downloadFileAsync = async (url, outputPath, onProgress) => {
  // TODO: 如果文件存在，则重命名文件，然后再下载
  return await helpers.downloadFile(url, outputPath, onProgress);
};

/**
 * 计算文件的SHA256摘要
 * @param {string} filePath 文件路径
 * @returns {Promise<string>} SHA256摘要
 */
window.fileSha256 = async (filePath) => {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => {
      hash.update(chunk);
    });
    stream.on("end", () => {
      const sha256 = hash.digest("hex");
      resolve(sha256);
    });
    stream.on("error", (err) => {
      reject(err);
    });
  });
};

// YtDlp Manager
let ytdlp = null;

// 当前正在进行的链接分析任务，同一时间只保留一个
let infoTask = null;

// 小红书短链接还原任务（分析阶段），取消时中止
let xhsInfoController = null;

/**
 * 结束 yt-dlp 进程及其子进程。
 * PyInstaller 打包的 yt-dlp.exe（onefile）会再启动一个子进程执行真正的逻辑，
 * 只 kill 父进程的话解析仍在后台继续，所以 Windows 上要结束整棵进程树。
 * @param {import("node:child_process").ChildProcess} child
 */
function killProcessTree(child) {
  if (!child.pid) {
    return;
  }
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  } else {
    child.kill("SIGKILL");
  }
}

window.ytdlp = {
  // 初始化 YtDlp 实例
  init: (config) => {
    ytdlp = new YtDlp(config);
    console.log("YtDlp initialized");
    return true;
  },
  // 检查是否初始化
  isInitialized: () => {
    return ytdlp !== null;
  },
  // 检查安装是否有效
  checkInstallationAsync: async (options) => {
    if (!ytdlp) {
      throw new Error("YtDlp is not initialized");
    }
    return await ytdlp.checkInstallationAsync(options);
  },
  // 下载视频
  downloadAsync: async (url, options) => {
    // 视频号分享链接需要借助腾讯元宝的登录态换取临时视频地址
    if (wechatChannels.isWechatChannelsUrl(url)) {
      return await wechatChannels.downloadAsync(url, {
        output: options.output,
        quality: options.quality,
        onProgress: options.onProgress,
        cookie: options.wechatChannelsCookie,
      });
    }
    // 抖音使用单独的解析/下载逻辑（yt-dlp 目前无法直接下载）
    if (douyin.isDouyinUrl(url)) {
      return await douyin.downloadAsync(url, {
        output: options.output,
        quality: options.quality,
        onProgress: options.onProgress,
      });
    }
    // 小红书短链接需要先还原成笔记地址，yt-dlp 只认识笔记页
    const hasXhsUrl = xiaohongshu.isXiaohongshuUrl(url);
    if (hasXhsUrl) {
      url = await xiaohongshu.normalize(url);
      if (!url) {
        throw new Error("无法识别的小红书笔记链接，请检查链接是否正确");
      }
    }
    if (!ytdlp) {
      throw new Error("YtDlp is not initialized");
    }
    try {
      return await ytdlp.downloadAsync(url, {
        output: options.output,
        format: options.format,
        proxy: options.proxy,
        cookies: options.cookies,
        onProgress: options.onProgress,
        jsRuntime: options.jsRuntime,
      });
    } catch (error) {
      if (hasXhsUrl) {
        throw xiaohongshu.toFriendlyError(error);
      }
      throw error;
    }
  },
  // 获取视频信息
  getInfoAsync: async (url, options) => {
    if (wechatChannels.isWechatChannelsUrl(url)) {
      return await wechatChannels.getInfoAsync(url, {
        cookie: options.wechatChannelsCookie,
      });
    }
    if (!ytdlp) {
      throw new Error("YtDlp is not initialized");
    }
    const hasXhsUrl = xiaohongshu.isXiaohongshuUrl(url);
    if (hasXhsUrl) {
      url = await xiaohongshu.normalize(url);
      if (!url) {
        throw new Error("无法识别的小红书笔记链接，请检查链接是否正确");
      }
    }
    try {
      return await ytdlp.getInfoAsync(url, {
        flatPlaylist: false,
        proxy: options.proxy,
        cookies: options.cookies,
        jsRuntime: options.jsRuntime,
      });
    } catch (error) {
      if (hasXhsUrl) {
        throw xiaohongshu.toFriendlyError(error);
      }
      throw error;
    }
  },
  // 取消正在进行的链接分析
  cancelInfoStream: () => {
    // 抖音使用原生的解析请求，单独取消
    douyin.cancelInfo();
    // 视频号解析同样使用原生请求
    wechatChannels.cancelInfo();
    // 小红书短链接还原同样使用原生请求
    if (xhsInfoController) {
      const controller = xhsInfoController;
      xhsInfoController = null;
      controller.abort();
    }
    if (!infoTask) {
      return;
    }
    const task = infoTask;
    const { child } = task;
    infoTask = null;
    task.canceled = true;
    // 进程已经退出就不用再杀了，避免误伤到复用了该 PID 的进程
    if (child.exitCode === null && child.signalCode === null) {
      killProcessTree(child);
    }
  },
  /**
   * 流式获取视频信息：yt-dlp 每解析出一个视频就回调一次 onItem，
   * 合集因此可以边解析边渲染，不必等全部解析完成。
   * @param {string} url 视频或合集链接
   * @param {{ cookies?: string; proxy?: string; jsRuntime?: string; wechatChannelsCookie?: string }} options
   * @param {(item: object) => void} onItem 每解析出一个视频时调用
   * @returns {Promise<{ count: number; stderr: string; canceled: boolean }>}
   */
  getInfoStreamAsync: async (url, options = {}, onItem = () => {}) => {
    if (!ytdlp) {
      throw new Error("YtDlp is not initialized");
    }

    // 同一时间只允许一个分析任务
    window.ytdlp.cancelInfoStream();

    // 抖音链接使用原生解析，无需启动 yt-dlp
    if (douyin.isDouyinUrl(url)) {
      try {
        const info = await douyin.getInfoAsync(url);
        onItem(info);
        return { count: 1, stderr: "", canceled: false };
      } catch (error) {
        if (douyin.isCanceledError(error)) {
          return { count: 0, stderr: "", canceled: true };
        }
        throw error;
      }
    }

    // 视频号链接使用原生解析，无需启动 yt-dlp
    if (wechatChannels.isWechatChannelsUrl(url)) {
      try {
        const info = await wechatChannels.getInfoAsync(url, {
          cookie: options.wechatChannelsCookie,
        });
        onItem(info);
        return { count: 1, stderr: "", canceled: false };
      } catch (error) {
        if (wechatChannels.isCanceledError(error)) {
          return { count: 0, stderr: "", canceled: true };
        }
        throw error;
      }
    }

    // 小红书短链接需要先还原成笔记地址，yt-dlp 只认识笔记页
    const hasXhsUrl = xiaohongshu.isXiaohongshuUrl(url);
    if (hasXhsUrl) {
      const controller = new AbortController();
      xhsInfoController = controller;
      try {
        url = await xiaohongshu.normalize(url, { signal: controller.signal });
        if (!url) {
          throw new Error("无法识别的小红书笔记链接，请检查链接是否正确");
        }
      } catch (error) {
        if (xiaohongshu.isCanceledError(error) || controller.signal.aborted) {
          return { count: 0, stderr: "", canceled: true };
        }
        throw error;
      } finally {
        if (xhsInfoController === controller) {
          xhsInfoController = null;
        }
      }
    }

    // 不使用 --dump-single-json，改用 --dump-json：逐个视频输出 JSON 行
    // --no-warnings 保证 stderr 里只有真正的错误，便于判断失败原因
    const args = [
      "--dump-json",
      "--no-warnings",
      "--js-runtime",
      options.jsRuntime ?? "node",
    ];
    if (options.proxy) {
      args.push("--proxy", options.proxy);
    }
    if (options.cookies) {
      args.push("--cookies", options.cookies);
    }
    args.push(url);

    // 小红书的 --dump-json 结果里没有 filesize_approx，但顶层的 filesize
    // 就是默认选中格式的大小，补上之后列表里才能显示文件大小
    const emitItem = hasXhsUrl
      ? (item) => {
          if (
            item &&
            item.filesize_approx == null &&
            typeof item.filesize === "number"
          ) {
            item.filesize_approx = item.filesize;
          }
          onItem(item);
        }
      : onItem;

    return new Promise((resolve, reject) => {
      const child = spawn(ytdlp.binaryPath, args, { shell: false });
      const task = { child, canceled: false };
      infoTask = task;

      let buffer = "";
      let stderr = "";
      let count = 0;

      // --dump-json 一行一个视频，需要自己按换行切分
      child.stdout.on("data", (chunk) => {
        // 取消之后可能还有残留输出
        if (task.canceled) {
          return;
        }
        buffer += chunk.toString();
        let index;
        while ((index = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (!line) {
            continue;
          }

          let item;
          try {
            item = JSON.parse(line);
          } catch (error) {
            console.warn("解析 yt-dlp 输出失败:", line, error);
            continue;
          }

          count++;
          try {
            emitItem(item);
          } catch (error) {
            // 渲染回调出问题不应该中断整个解析
            console.error("处理解析结果失败:", error);
          }
        }
      });

      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });

      child.on("error", (error) => {
        if (infoTask === task) {
          infoTask = null;
        }
        if (task.canceled) {
          resolve({ count, stderr, canceled: true });
        } else {
          reject(error);
        }
      });

      child.on("close", () => {
        if (infoTask === task) {
          infoTask = null;
        }
        if (task.canceled) {
          resolve({ count, stderr, canceled: true });
          return;
        }
        // 合集里个别视频解析失败时 yt-dlp 也会返回非 0 退出码，
        // 因此只要解析出结果就算成功，是否有失败交给上层看 stderr
        if (count === 0 && stderr.trim()) {
          const error = new Error(stderr.trim());
          reject(hasXhsUrl ? xiaohongshu.toFriendlyError(error) : error);
          return;
        }
        resolve({ count, stderr, canceled: false });
      });
    });
  },
};

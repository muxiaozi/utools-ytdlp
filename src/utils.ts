import { componentMetadataList } from './data';
import { globalSettingState, localSettingState } from './store';
import { ComponentMetadata, VideoItem, VideoQuality } from './types';

export async function isPrepared(): Promise<boolean> {
  if (window.ytdlp.isInitialized()) {
    return true;
  }

  const ffmpegPath = localSettingState.ffmpegPath;
  if (!ffmpegPath || !window.fileExists(ffmpegPath)) {
    console.error('ffmpegPath is not set');
    return false;
  }

  const ytdlpPath = localSettingState.ytdlpPath;
  if (!ytdlpPath || !window.fileExists(ytdlpPath)) {
    console.error('ytdlpPath is not set or does not exist');
    return false;
  }

  try {
    window.ytdlp.init({ ffmpegPath, binaryPath: ytdlpPath });
    return true;
  } catch (err) {
    console.error('ytdlp init error:', err);
    return false;
  }
}

export function formatDuration(seconds: number | undefined): string {
  if (!seconds) {
    return '-';
  }
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.trunc(seconds % 60);
  return `${hrs > 0 ? hrs + 'h ' : ''}${mins > 0 ? mins + 'm ' : ''}${secs}s`;
}

export function formatSize(bytes: number | undefined): string {
  if (!bytes) {
    return '-';
  }
  if (bytes < 1024) return bytes + ' B';
  else if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(2) + ' KB';
  else if (bytes < 1024 * 1024 * 1024)
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
  else return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

export function formatQuality(format: string | undefined): string {
  if (!format) {
    return '-';
  }
  const qualitParts = format.split('+');
  return qualitParts.length > 0 ? qualitParts[0] : '-';
}

export function makeYtdlpFormat(quality: VideoQuality): string {
  switch (quality) {
    case 'highest':
      return 'bv*+ba/b*';
    case 'lowest':
      return 'wv*+wa/w*';
    case '2160p':
      return 'bv[height<=2160]+ba/b*[height<=2160]';
    case '1440p':
      return 'bv[height<=1440]+ba/b*[height<=1440]';
    case '1080p':
      return 'bv[height<=1080]+ba/b*[height<=1080]';
    case '720p':
      return 'bv[height<=720]+ba/b*[height<=720]';
    case '480p':
      return 'bv[height<=480]+ba/b*[height<=480]';
    case '360p':
      return 'bv[height<=360]+ba/b*[height<=360]';
    case '240p':
      return 'bv[height<=240]+ba/b*[height<=240]';
    case '144p':
      return 'bv[height<=144]+ba/b*[height<=144]';
    default:
      return 'bv*+ba/b*';
  }
}

export function getComponentMetadata(): ComponentMetadata {
  if (utools.isWindows()) {
    return componentMetadataList.windows;
  } else if (utools.isMacOS()) {
    return componentMetadataList.macos;
  } else if (utools.isLinux()) {
    return componentMetadataList.linux;
  } else {
    throw new Error('Unsupported platform');
  }
}

export function exename(basename: string): string {
  if (utools.isWindows()) {
    return `${basename}.exe`;
  } else if (utools.isMacOS()) {
    return `${basename}`;
  } else if (utools.isLinux()) {
    return `${basename}`;
  } else {
    throw new Error('Unsupported platform');
  }
}

/**
 * 根据UP主ID和平台生成UP主链接
 * @param platform 平台
 * @param uploaderId UP主ID
 * @returns
 */
export function makeUploaderLink(
  platform: string,
  uploaderId: string
): string | undefined {
  const DICT: Record<string, string> = {
    BiliBili: 'https://space.bilibili.com/{id}',
    Youtube: 'https://www.youtube.com/{id}',
    PornHub: 'https://cn.pornhub.com/model/{id}',
    XVideos: 'https://www.xvideos.com/{id}',
    Douyin: 'https://www.douyin.com/user/{id}',
    XiaoHongShu: 'https://www.xiaohongshu.com/user/profile/{id}',
  };

  const template = DICT[platform];
  if (!template) {
    return undefined;
  }

  return template.replace('{id}', uploaderId);
}

export function makeFilePath(row: VideoItem) {
  return row.filePath || guessFilePath(row);
}

/**
 * 未记录实际文件路径时的兜底路径（与 yt-dlp 默认命名规则一致）
 */
function guessFilePath(row: VideoItem) {
  return window.pathJoin(localSettingState.outputDir, row.id + '.' + row.ext);
}

/**
 * 下载完成后定位实际生成的文件，如果设置为按视频标题命名则改名，
 * 返回文件最终路径（未找到文件时返回 undefined）
 */
export function finalizeDownloadedFile(
  item: VideoItem,
  downloadedPath?: string
): string | undefined {
  const sourcePath =
    downloadedPath && window.fileExists(downloadedPath)
      ? downloadedPath
      : guessFilePath(item);

  if (!window.fileExists(sourcePath)) {
    return undefined;
  }

  // 按视频 ID 命名时，文件名固定为 yt-dlp 的默认模板，无需处理
  if (globalSettingState.filenameMode !== 'title') {
    return sourcePath;
  }

  const fileExt = getExtension(sourcePath);
  const fileName = sanitizeFileName(item.title);
  const targetPath = window.pathJoin(
    localSettingState.outputDir,
    fileExt ? `${fileName}.${fileExt}` : fileName
  );
  if (targetPath === sourcePath) {
    return targetPath;
  }

  if (window.fileExists(targetPath)) {
    // 同一个视频被重复下载：标题文件已存在且大小一致，删掉这次的副本
    if (window.fileSize(targetPath) === window.fileSize(sourcePath)) {
      window.deleteFile(sourcePath);
      return targetPath;
    }
    // 不同视频但标题相同：追加序号，避免覆盖已有文件
    const uniquePath = nextAvailablePath(targetPath);
    window.renameFile(sourcePath, uniquePath);
    return uniquePath;
  }

  window.renameFile(sourcePath, targetPath);
  return targetPath;
}

/**
 * 把视频标题转换为合法的文件名
 */
function sanitizeFileName(title: string): string {
  const name = Array.from(title)
    // 去掉控制字符
    .filter((char) => char.charCodeAt(0) > 31)
    .join('')
    // Windows/macOS/Linux 不允许的字符
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim();

  // 过长的标题会被系统截断，留出序号和扩展名的余量
  const maxLength = 120;
  const safeName = Array.from(name)
    .slice(0, maxLength)
    .join('')
    // Windows 不允许文件名以空格或点号结尾
    .replace(/[. ]+$/, '');

  if (!safeName) {
    return 'video';
  }

  // Windows 保留设备名不能作为文件名
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(safeName)
    ? `_${safeName}`
    : safeName;
}

/**
 * 在文件名后追加序号，直到不重名为止
 */
function nextAvailablePath(filePath: string): string {
  const ext = getExtension(filePath);
  const basePath = ext ? filePath.slice(0, -(ext.length + 1)) : filePath;
  for (let i = 1; i < 100; i++) {
    const candidate = ext ? `${basePath} (${i}).${ext}` : `${basePath} (${i})`;
    if (!window.fileExists(candidate)) {
      return candidate;
    }
  }
  // 极端情况下（同名文件过多）直接覆盖，避免无限查找
  return filePath;
}

/**
 * 获取文件扩展名（不含点号）
 */
function getExtension(filePath: string): string {
  const filename = filePath.slice(
    Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\')) + 1
  );
  const dotIndex = filename.lastIndexOf('.');
  return dotIndex > 0 ? filename.slice(dotIndex + 1) : '';
}

export function getUpdatableComponents(): Array<string> {
  const componentMetadata = getComponentMetadata();
  const updateList = [];
  if (localSettingState.ytdlpSha256 !== componentMetadata.ytdlp.sha256) {
    updateList.push('yt-dlp');
  }
  if (localSettingState.ffmpegSha256 !== componentMetadata.ffmpeg.sha256) {
    updateList.push('ffmpeg');
  }
  if (localSettingState.denoSha256 !== componentMetadata.deno.sha256) {
    updateList.push('deno');
  }
  return updateList;
}

export function shouldNotifyComponentUpdate(): boolean {
  return (
    globalSettingState.notifyComponentUpdate &&
    getUpdatableComponents().length > 0
  );
}

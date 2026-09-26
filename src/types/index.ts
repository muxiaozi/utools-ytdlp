export type VideoQuality =
  | '2160p'
  | '1440p'
  | '1080p'
  | '720p'
  | '480p'
  | '360p'
  | '240p'
  | '144p'
  | 'highest'
  | 'lowest';

/** 下载文件的命名方式：视频标题或视频 ID */
export type FilenameMode = 'title' | 'id';

export type VideoItem = {
  id: string;
  title: string;
  url: string;
  time: string;
  size: number;
  thumbnail: string;
  type: 'video' | 'audio' | 'playlist';
  platform: string;
  quality: string;
  width: number;
  height: number;
  uploader: string;
  uploader_id: string;
  description: string;
  duration: number;
  fps: number | undefined;
  ext: string;
  /** 下载完成后实际生成的文件路径，用于判断文件是否还存在 */
  filePath?: string;
};

export type LocalSetting = {
  ytdlpPath: string;
  ytdlpSha256: string;
  ffmpegPath: string;
  ffmpegSha256: string;
  denoPath: string;
  denoSha256: string;
  aria2cPath: string;
  aria2cSha256: string;
  outputDir: string;
  proxy: string;
  useProxy: boolean;
  cookiePath: string | undefined;
};

export type GlobalSetting = {
  quality: VideoQuality;
  codec: string;
  videoCount: number;
  filenameMode: FilenameMode;
  notifyComponentUpdate: boolean;
  notifyDownloadFinish: boolean;
};

export type DisplayVideoItem = VideoItem & {
  state: 'pending' | 'downloading' | 'finished' | 'failed';
  progress: number;
  index: number;
};

export type ComponentMetadata = {
  ytdlp: {
    url: string;
    sha256: string;
  };
  ffmpeg: {
    url: string;
    sha256: string;
  };
  deno: {
    url: string;
    sha256: string;
  };
  aria2c: {
    url: string;
    sha256: string;
  };
};

// 错误类型枚举
export enum ErrorType {
  NETWORK = 'NETWORK',
  FILE_SYSTEM = 'FILE_SYSTEM',
  YTDLP = 'YTDLP',
  VALIDATION = 'VALIDATION',
  PERMISSION = 'PERMISSION',
  UNKNOWN = 'UNKNOWN',
}

// 自定义错误类
export class AppError extends Error {
  constructor(
    public type: ErrorType,
    public message: string,
    public originalError?: unknown,
    public context?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'AppError';
  }
}

// 下载错误详情
export interface DownloadErrorDetail {
  videoId: string;
  videoTitle: string;
  url: string;
  errorType: ErrorType;
  errorMessage: string;
  timestamp: number;
}

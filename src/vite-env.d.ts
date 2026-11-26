/// <reference types="vite/client" />

import type {
  VideoQuality,
  YtdlpInfoStreamResult,
  YtdlpVideoInfo,
} from './types';

declare global {
  interface DownloadProcess {
    filename: string;
    status: 'downloading' | 'finished';
    downloaded: number;
    downloaded_str: string;
    total: number;
    total_str: string;
    speed: number;
    speed_str: string;
    eta: number;
    eta_str: string;
    percentage: number;
    percentage_str: string;
  }

  interface YtdlpManager {
    init(options: { ffmpegPath: string; binaryPath: string }): void;
    isInitialized(): boolean;
    checkInstallationAsync(options: { ffmpeg: boolean }): Promise<boolean>;
    downloadAsync(
      url: string,
      options: {
        output: string;
        format: string;
        quality?: VideoQuality;
        cookies?: string;
        proxy?: string;
        onProgress?: (progress: DownloadProcess) => void;
        jsRuntime?: string;
        /** 视频号解析所需的腾讯元宝登录态 */
        wechatChannelsCookie?: string;
      }
    ): Promise<{ filePaths?: string[]; info?: unknown }>;
    getInfoAsync(
      url: string,
      options: {
        cookies?: string;
        proxy?: string;
        jsRuntime?: string;
        /** 视频号解析所需的腾讯元宝登录态 */
        wechatChannelsCookie?: string;
      }
    ): Promise<any>;
    /**
     * 流式获取视频信息：每解析出一个视频就调用一次 onItem
     */
    getInfoStreamAsync(
      url: string,
      options: {
        cookies?: string;
        proxy?: string;
        jsRuntime?: string;
        /** 视频号解析所需的腾讯元宝登录态 */
        wechatChannelsCookie?: string;
      },
      onItem: (item: YtdlpVideoInfo) => void
    ): Promise<YtdlpInfoStreamResult>;
    /** 取消正在进行的链接分析 */
    cancelInfoStream(): void;
  }

  interface Window {
    ytdlp: YtdlpManager;

    fileExists(filePath: string): boolean;
    deleteFile(filePath: string): void;
    renameFile(srcPath: string, destPath: string): void;
    fileSize(filePath: string): number;
    mkdir(dirPath: string): void;
    pathJoin(...args: string[]): string;
    chmod(path: string, mode: string | number): void;
    downloadFileAsync(
      url: string,
      outputPath: string,
      onProgress?: (progress: {
        downloaded: number;
        total: number;
        percentage: number;
      }) => void
    ): Promise<void>;
    fileSha256(filePath: string): Promise<string>;
  }
}

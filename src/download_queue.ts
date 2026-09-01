import { DisplayVideoItem, ErrorType, AppError } from './types';
import { globalSettingState, localSettingState } from './store';
import { makeYtdlpFormat } from './utils';
import { parseError, showErrorNotification } from './error-handler';
import _ from 'lodash';

type DownloadResult = {
  filePath: string;
  info: {
    id: string;
    original_url: string;
    title: string;
  };
};

interface DownloadError {
  type: ErrorType;
  message: string;
  videoId: string;
  videoTitle: string;
  originalError?: unknown;
}

// 下载队列管理器
export class DownloadQueue {
  private queue: Array<{
    item: DisplayVideoItem;
    resolve: (result: DownloadResult) => void;
    reject: (error: DownloadError) => void;
  }> = [];
  private isProcessing = false;
  private retryAttempts = new Map<string, number>();
  private maxRetries = 2;

  // 添加任务到队列
  async add(item: DisplayVideoItem): Promise<DownloadResult> {
    return new Promise((resolve, reject) => {
      this.queue.push({ item, resolve, reject });
      this.processQueue();
    });
  }

  // 处理队列
  private async processQueue() {
    if (this.isProcessing || this.queue.length === 0) {
      return;
    }

    this.isProcessing = true;
    const task = this.queue.shift();
    if (!task) {
      this.isProcessing = false;
      return;
    }

    const { item, resolve, reject } = task;

    try {
      // 开始下载时设置状态
      item.state = 'downloading';
      item.progress = 0;
      console.warn(`开始下载 [队列剩余: ${this.queue.length}]:`, item.title);

      // 执行下载
      const result = await this.download(item);
      item.state = 'finished';
      item.progress = 100;

      // 清除重试计数
      this.retryAttempts.delete(item.id);

      resolve(result);
    } catch (error) {
      const appError = this.handleDownloadError(error, item);

      // 检查是否需要重试
      const attempts = this.retryAttempts.get(item.id) || 0;
      if (attempts < this.maxRetries && this.shouldRetry(appError)) {
        console.warn(
          `下载失败，准备重试 (${attempts + 1}/${this.maxRetries}):`,
          item.title
        );
        this.retryAttempts.set(item.id, attempts + 1);
        // 将任务重新加入队列
        this.queue.push(task);
        item.state = 'pending';
      } else {
        item.state = 'failed';
        item.progress = 0;

        // 清除重试计数
        this.retryAttempts.delete(item.id);

        // 显示错误通知
        showErrorNotification(
          appError,
          `下载失败: ${item.title.length > 30 ? item.title.substring(0, 30) + '...' : item.title}`
        );

        reject({
          type: appError.type,
          message: appError.message,
          videoId: item.id,
          videoTitle: item.title,
          originalError: error,
        });
      }
    } finally {
      this.isProcessing = false;
      // 继续处理下一个任务
      this.processQueue();
    }
  }

  // 处理下载错误
  private handleDownloadError(
    error: unknown,
    item: DisplayVideoItem
  ): AppError {
    const appError = parseError(error, `下载视频: ${item.title}`);

    // 记录详细错误日志
    console.error(`下载失败 [${item.id}]:`, {
      title: item.title,
      url: item.url,
      errorType: appError.type,
      errorMessage: appError.message,
      originalError: appError.originalError,
    });

    return appError;
  }

  // 判断是否应该重试
  private shouldRetry(error: AppError): boolean {
    // 网络错误可以重试
    if (error.type === ErrorType.NETWORK) {
      return true;
    }

    // 某些 yt-dlp 错误可以重试（例如临时性错误）
    if (
      error.type === ErrorType.YTDLP &&
      (error.message.includes('timeout') || error.message.includes('temporary'))
    ) {
      return true;
    }

    // 其他错误不重试
    return false;
  }

  // 执行下载
  private async download(item: DisplayVideoItem): Promise<DownloadResult> {
    return new Promise((resolve, reject) => {
      // 参数验证
      if (!item.url) {
        reject(
          new AppError(ErrorType.VALIDATION, '视频 URL 不能为空', null, {
            videoId: item.id,
          })
        );
        return;
      }

      if (!localSettingState.outputDir) {
        reject(
          new AppError(
            ErrorType.VALIDATION,
            '输出目录未设置，请在设置页面配置',
            null,
            { videoId: item.id }
          )
        );
        return;
      }

      try {
        window.ytdlp
          .downloadAsync(item.url, {
            output: window.pathJoin(
              localSettingState.outputDir,
              '%(id)s.%(ext)s'
            ),
            format: makeYtdlpFormat(globalSettingState.quality),
            cookies: localSettingState.cookiePath,
            proxy: localSettingState.useProxy
              ? localSettingState.proxy
              : undefined,
            jsRuntime: localSettingState.denoPath
              ? `deno:${localSettingState.denoPath}`
              : 'node',
            onProgress: (progress) => {
              item.progress = _.isNumber(progress.percentage)
                ? Math.floor(progress.percentage)
                : 0;
            },
          })
          .then(resolve)
          .catch((error) => {
            // 将 yt-dlp 错误包装为 AppError，同时保留网络等更具体的错误分类以便重试
            const parsed = parseError(error);
            const type =
              parsed.type === ErrorType.UNKNOWN ? ErrorType.YTDLP : parsed.type;
            reject(
              new AppError(
                type,
                error?.message || '下载失败',
                error,
                { videoId: item.id, videoUrl: item.url }
              )
            );
          });
      } catch (error) {
        // 捕获同步错误
        reject(parseError(error, `下载配置错误: ${item.id}`));
      }
    });
  }

  // 获取队列长度
  get length() {
    return this.queue.length;
  }

  // 获取当前是否正在处理
  get processing() {
    return this.isProcessing;
  }
}

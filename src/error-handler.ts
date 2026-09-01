import { AppError, ErrorType } from './types';
import { ElNotification } from 'element-plus';

// 重新导出类型，方便其他模块使用
export { AppError, ErrorType } from './types';

/**
 * 解析错误信息，将未知错误转换为 AppError
 */
export function parseError(error: unknown, context?: string): AppError {
  // 如果已经是 AppError，直接返回
  if (error instanceof AppError) {
    return error;
  }

  // 错误消息
  let message = '未知错误';
  let type = ErrorType.UNKNOWN;

  if (error instanceof Error) {
    message = error.message;

    // 根据错误消息判断错误类型
    if (
      message.includes('ENOENT') ||
      message.includes('EACCES') ||
      message.includes('EPERM')
    ) {
      type = ErrorType.FILE_SYSTEM;
    } else if (
      message.includes('ETIMEDOUT') ||
      message.includes('ECONNREFUSED') ||
      message.includes('ENOTFOUND') ||
      message.includes('network') ||
      message.includes('timeout')
    ) {
      type = ErrorType.NETWORK;
    } else if (
      message.includes('yt-dlp') ||
      message.includes('ytdlp') ||
      message.includes('download')
    ) {
      type = ErrorType.YTDLP;
    } else if (message.includes('permission') || message.includes('denied')) {
      type = ErrorType.PERMISSION;
    }
  } else if (typeof error === 'string') {
    message = error;
  } else if (error && typeof error === 'object' && 'message' in error) {
    message = String(error.message);
  }

  return new AppError(type, message, error, context ? { context } : undefined);
}

/**
 * 获取用户友好的错误消息
 */
export function getUserFriendlyMessage(error: AppError): string {
  const errorMessages: Record<ErrorType, string> = {
    [ErrorType.NETWORK]: '网络连接失败，请检查网络设置或代理配置',
    [ErrorType.FILE_SYSTEM]: '文件操作失败，请检查文件路径和磁盘空间',
    [ErrorType.YTDLP]: 'yt-dlp 下载失败，请检查视频链接是否有效',
    [ErrorType.VALIDATION]: '参数验证失败，请检查输入内容',
    [ErrorType.PERMISSION]: '权限不足，请检查文件或目录访问权限',
    [ErrorType.UNKNOWN]: '操作失败，请稍后重试',
  };

  const baseMessage = errorMessages[error.type] || errorMessages.UNKNOWN;

  // 如果有具体错误信息，附加到基础消息后
  if (error.message && error.message !== '未知错误') {
    return `${baseMessage}\n详细信息: ${error.message}`;
  }

  return baseMessage;
}

/**
 * 显示错误通知
 */
export function showErrorNotification(
  error: AppError | unknown,
  title = '操作失败'
) {
  const appError = error instanceof AppError ? error : parseError(error);
  const message = getUserFriendlyMessage(appError);

  ElNotification({
    title,
    message,
    type: 'error',
    duration: 5000,
    dangerouslyUseHTMLString: false,
  });

  // 在控制台输出详细错误信息，方便调试
  console.error(`[${appError.type}] ${title}:`, {
    message: appError.message,
    originalError: appError.originalError,
    context: appError.context,
  });
}

/**
 * 显示成功通知
 */
export function showSuccessNotification(message: string, title = '操作成功') {
  ElNotification({
    title,
    message,
    type: 'success',
    duration: 3000,
  });
}

/**
 * 显示警告通知
 */
export function showWarningNotification(message: string, title = '提示') {
  ElNotification({
    title,
    message,
    type: 'warning',
    duration: 4000,
  });
}

/**
 * 包装异步函数，自动处理错误
 */
export function withErrorHandler<T extends unknown[], R>(
  fn: (...args: T) => Promise<R>,
  errorTitle?: string
): (...args: T) => Promise<R | null> {
  return async (...args: T): Promise<R | null> => {
    try {
      return await fn(...args);
    } catch (error) {
      showErrorNotification(error, errorTitle);
      return null;
    }
  };
}

/**
 * 重试函数
 */
export async function retry<T>(
  fn: () => Promise<T>,
  options: {
    maxAttempts?: number;
    delay?: number;
    onRetry?: (attempt: number, error: unknown) => void;
  } = {}
): Promise<T> {
  const { maxAttempts = 3, delay = 1000, onRetry } = options;

  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;

      if (attempt < maxAttempts) {
        onRetry?.(attempt, error);
        await new Promise((resolve) => setTimeout(resolve, delay * attempt));
      }
    }
  }

  throw lastError;
}

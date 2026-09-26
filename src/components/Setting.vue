<template>
  <div class="setting-container">
    <el-page-header class="page-header" @back="goBack">
      <template #content>
        <span> 设置 </span>
      </template>
      <template #extra>
        <el-button
          v-if="downloadComponentsVisible"
          :loading="downloadComponentsLoading"
          @click="installComponents"
          >安装组件</el-button
        >
      </template>
    </el-page-header>

    <el-divider style="margin: 0px" />

    <div v-if="downloadComponentsLoading" class="download-progress">
      <span class="download-progress-label">
        正在下载 {{ downloadingComponent }} ...
      </span>
      <el-progress
        :percentage="downloadProgress"
        :stroke-width="14"
        :text-inside="true"
      />
    </div>

    <el-form label-width="auto" class="setting-form">
      <el-form-item label="下载质量">
        <el-radio-group v-model="globalSettingState.quality">
          <el-radio value="highest">最高</el-radio>
          <el-radio value="2160p">4K</el-radio>
          <el-radio value="1440p">2K</el-radio>
          <el-radio value="1080p">1080P</el-radio>
          <el-radio value="720p">720P</el-radio>
          <el-radio value="360p">360P</el-radio>
          <el-radio value="lowest">最低</el-radio>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="下载目录">
        <div class="singleline-box">
          <el-input
            v-model="localSettingState.outputDir"
            readonly
            style="flex: 1"
          />
          <el-button-group>
            <el-button @click="selectOutputDir">选择目录</el-button>
            <el-button @click="openOutputDir">打开目录</el-button>
          </el-button-group>
        </div>
      </el-form-item>
      <el-form-item label="YtDlp 路径">
        <div class="singleline-box">
          <el-input
            v-model="localSettingState.ytdlpPath"
            readonly
            :suffix-icon="ytdlpPathIcon"
          />
          <el-button @click="selectYtdlpFile">选择文件</el-button>
        </div>
      </el-form-item>
      <el-form-item label="FFmpeg 路径">
        <div class="singleline-box">
          <el-input
            v-model="localSettingState.ffmpegPath"
            readonly
            :suffix-icon="ffmpegPathIcon"
          />
          <el-button @click="selectFFmpegFile">选择文件</el-button>
        </div>
      </el-form-item>
      <el-form-item label="Deno 路径">
        <div class="singleline-box">
          <el-input
            v-model="localSettingState.denoPath"
            readonly
            :suffix-icon="denoPathIcon"
          />
          <el-button @click="selectDenoFile">选择文件</el-button>
        </div>
      </el-form-item>
      <el-form-item label="Cookie 路径">
        <div class="singleline-box">
          <el-input v-model="localSettingState.cookiePath" readonly />
          <el-button @click="selectCookieFile">选择文件</el-button>
        </div>
      </el-form-item>
      <el-form-item label="代理地址">
        <div class="singleline-box">
          <el-input
            v-model="localSettingState.proxy"
            :disabled="!localSettingState.useProxy"
            placeholder="例如 http://127.0.0.1:1080"
          />
          <el-checkbox v-model="localSettingState.useProxy" border
            >启用</el-checkbox
          >
        </div>
      </el-form-item>
      <el-form-item label="通知">
        <div class="singleline-box">
          <el-checkbox v-model="globalSettingState.notifyComponentUpdate"
            >组件有更新</el-checkbox
          >
          <el-checkbox v-model="globalSettingState.notifyDownloadFinish"
            >下载完成</el-checkbox
          >
        </div>
      </el-form-item>
      <el-form-item label="文件名">
        <el-select
          v-model="globalSettingState.filenameMode"
          style="width: 160px"
        >
          <el-option label="视频标题" value="title" />
          <el-option label="视频 ID" value="id" />
        </el-select>
      </el-form-item>
    </el-form>
  </div>
</template>

<script setup lang="ts">
import { onMounted, computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessageBox } from 'element-plus';
import { localSettingState, globalSettingState } from '../store';
import {
  getUpdatableComponents,
  exename,
  getComponentMetadata,
  shouldNotifyComponentUpdate,
} from '../utils';
import {
  showErrorNotification,
  showSuccessNotification,
  retry,
  ErrorType,
  AppError,
} from '../error-handler';

const router = useRouter();
const downloadComponentsVisible = computed(() => {
  return (
    !localSettingState.ytdlpPath ||
    !localSettingState.ffmpegPath ||
    !localSettingState.denoPath ||
    getUpdatableComponents().length > 0
  );
});
const downloadComponentsLoading = ref(false);
const downloadingComponent = ref('');
const downloadProgress = ref(0);
const ytdlpPathIcon = computed(() => {
  if (
    !localSettingState.ytdlpPath ||
    localSettingState.ytdlpSha256 !== getComponentMetadata().ytdlp.sha256
  ) {
    return 'Download';
  }
  return '';
});
const ffmpegPathIcon = computed(() => {
  if (
    !localSettingState.ffmpegPath ||
    localSettingState.ffmpegSha256 !== getComponentMetadata().ffmpeg.sha256
  ) {
    return 'Download';
  }
  return '';
});
const denoPathIcon = computed(() => {
  if (
    !localSettingState.denoPath ||
    localSettingState.denoSha256 !== getComponentMetadata().deno.sha256
  ) {
    return 'Download';
  }
  return '';
});

onMounted(async () => {
  try {
    if (!window.ytdlp.isInitialized()) {
      ElMessageBox.confirm('未找到 FFmpeg 或 YtDlp 组件', '提示', {
        confirmButtonText: '帮我搞定',
        cancelButtonText: '我自己来',
        type: 'primary',
        showClose: false,
        closeOnClickModal: false,
      })
        .then(() => {
          installComponents();
        })
        .catch(() => {});
    } else if (shouldNotifyComponentUpdate()) {
      const component_list = getUpdatableComponents().join(', ');
      ElMessageBox.confirm(`组件新版本可用: ${component_list}`, '提示', {
        confirmButtonText: '开始更新',
        cancelButtonText: '稍后再说',
        type: 'primary',
        showClose: false,
        closeOnClickModal: false,
      })
        .then(() => {
          installComponents();
        })
        .catch(() => {});
    }
  } catch (error) {
    console.error('Error during YtdlpManager initialization:', error);
  }
});

const goBack = () => {
  router.back();
};

const selectOutputDir = () => {
  const path = utools.showOpenDialog({
    title: '选择下载目录',
    defaultPath: localSettingState.outputDir,
    properties: ['openDirectory'],
  });
  if (path && path.length > 0) {
    localSettingState.outputDir = path[0];
  }
};

const openOutputDir = () => {
  utools.shellOpenPath(localSettingState.outputDir);
};

const selectYtdlpFile = async () => {
  const path = utools.showOpenDialog({
    title: '选择 YtDlp 可执行文件',
    defaultPath: localSettingState.ytdlpPath,
    properties: ['openFile'],
  });
  if (path && path.length > 0) {
    localSettingState.ytdlpPath = path[0];
    localSettingState.ytdlpSha256 = await window.fileSha256(
      localSettingState.ytdlpPath
    );
    window.ytdlp.init({
      ffmpegPath: localSettingState.ffmpegPath,
      binaryPath: localSettingState.ytdlpPath,
    });
  }
};

const selectFFmpegFile = async () => {
  const path = utools.showOpenDialog({
    title: '选择 FFmpeg 可执行文件',
    defaultPath: localSettingState.ffmpegPath,
    properties: ['openFile'],
  });
  if (path && path.length > 0) {
    localSettingState.ffmpegPath = path[0];
    localSettingState.ffmpegSha256 = await window.fileSha256(
      localSettingState.ffmpegPath
    );
    window.ytdlp.init({
      ffmpegPath: localSettingState.ffmpegPath,
      binaryPath: localSettingState.ytdlpPath,
    });
  }
};

const selectDenoFile = async () => {
  const path = utools.showOpenDialog({
    title: '选择 Deno 可执行文件',
    defaultPath: localSettingState.denoPath,
    properties: ['openFile'],
  });
  if (path && path.length > 0) {
    localSettingState.denoPath = path[0];
    localSettingState.denoSha256 = await window.fileSha256(
      localSettingState.denoPath
    );
  }
};

const selectCookieFile = () => {
  const path = utools.showOpenDialog({
    title: '选择 Cookie 文件',
    defaultPath: localSettingState.cookiePath,
    properties: ['openFile'],
    filters: [{ name: 'Cookie Files', extensions: ['txt'] }],
  });
  if (path && path.length > 0) {
    localSettingState.cookiePath = path[0];
  }
};

// 下载单个组件并汇报进度
const downloadComponent = async (
  name: string,
  url: string,
  outputPath: string
) => {
  downloadingComponent.value = name;
  downloadProgress.value = 0;

  await retry(
    () =>
      window.downloadFileAsync(url, outputPath, (progress) => {
        downloadingComponent.value = name;
        downloadProgress.value = progress.percentage;
      }),
    {
      maxAttempts: 3,
      delay: 2000,
      onRetry: (attempt) => {
        console.warn(`${name} 下载重试 (${attempt}/3)`);
      },
    }
  ).catch((error) => {
    throw new AppError(ErrorType.NETWORK, `${name} 下载失败`, error, {
      url,
    });
  });
};

const installComponents = async () => {
  downloadComponentsLoading.value = true;

  try {
    const componentsDir = window.pathJoin(
      utools.getPath('appData'),
      'utools-ytdlp'
    );

    // 创建目录
    try {
      window.mkdir(componentsDir);
    } catch (error) {
      throw new AppError(ErrorType.FILE_SYSTEM, '无法创建组件目录', error, {
        path: componentsDir,
      });
    }

    const componentMetadata = getComponentMetadata();

    // 下载 YtDlp
    console.warn('Checking YtDlp');
    if (
      !localSettingState.ytdlpPath ||
      !window.fileExists(localSettingState.ytdlpPath) ||
      localSettingState.ytdlpSha256 !== componentMetadata.ytdlp.sha256
    ) {
      const outputPath = window.pathJoin(componentsDir, exename('yt-dlp'));
      console.warn('Downloading yt-dlp to:', outputPath);

      await downloadComponent(
        'yt-dlp',
        componentMetadata.ytdlp.url,
        outputPath
      );

      localSettingState.ytdlpPath = outputPath;
      localSettingState.ytdlpSha256 = await window.fileSha256(outputPath);

      // 验证 SHA256
      if (localSettingState.ytdlpSha256 !== componentMetadata.ytdlp.sha256) {
        throw new AppError(
          ErrorType.VALIDATION,
          'yt-dlp 文件校验失败，可能已损坏',
          null,
          {
            expected: componentMetadata.ytdlp.sha256,
            actual: localSettingState.ytdlpSha256,
          }
        );
      }

      try {
        window.chmod(outputPath, 0o755);
      } catch (error) {
        console.warn('设置 yt-dlp 可执行权限失败:', error);
      }
    }

    // 下载 FFmpeg
    console.warn('Checking FFmpeg');
    if (
      !localSettingState.ffmpegPath ||
      !window.fileExists(localSettingState.ffmpegPath) ||
      localSettingState.ffmpegSha256 !== componentMetadata.ffmpeg.sha256
    ) {
      const outputPath = window.pathJoin(componentsDir, exename('ffmpeg'));
      console.warn('Downloading ffmpeg to:', outputPath);

      await downloadComponent(
        'FFmpeg',
        componentMetadata.ffmpeg.url,
        outputPath
      );

      localSettingState.ffmpegPath = outputPath;
      localSettingState.ffmpegSha256 = await window.fileSha256(outputPath);

      // 验证 SHA256
      if (localSettingState.ffmpegSha256 !== componentMetadata.ffmpeg.sha256) {
        throw new AppError(
          ErrorType.VALIDATION,
          'FFmpeg 文件校验失败，可能已损坏',
          null,
          {
            expected: componentMetadata.ffmpeg.sha256,
            actual: localSettingState.ffmpegSha256,
          }
        );
      }

      try {
        window.chmod(outputPath, 0o755);
      } catch (error) {
        console.warn('设置 FFmpeg 可执行权限失败:', error);
      }
    }

    // 初始化 ytdlp
    try {
      window.ytdlp.init({
        binaryPath: localSettingState.ytdlpPath,
        ffmpegPath: localSettingState.ffmpegPath,
      });
    } catch (error) {
      throw new AppError(ErrorType.YTDLP, 'yt-dlp 初始化失败', error, {
        ytdlpPath: localSettingState.ytdlpPath,
        ffmpegPath: localSettingState.ffmpegPath,
      });
    }

    // 下载 Deno
    console.warn('Checking Deno');
    if (
      !localSettingState.denoPath ||
      !window.fileExists(localSettingState.denoPath) ||
      localSettingState.denoSha256 !== componentMetadata.deno.sha256
    ) {
      const outputPath = window.pathJoin(componentsDir, exename('deno'));
      console.warn('Downloading deno to:', outputPath);

      await downloadComponent('Deno', componentMetadata.deno.url, outputPath);

      localSettingState.denoPath = outputPath;
      localSettingState.denoSha256 = await window.fileSha256(outputPath);

      // 验证 SHA256
      if (localSettingState.denoSha256 !== componentMetadata.deno.sha256) {
        throw new AppError(
          ErrorType.VALIDATION,
          'Deno 文件校验失败，可能已损坏',
          null,
          {
            expected: componentMetadata.deno.sha256,
            actual: localSettingState.denoSha256,
          }
        );
      }

      try {
        window.chmod(outputPath, 0o755);
      } catch (error) {
        console.warn('设置 Deno 可执行权限失败:', error);
      }
    }

    showSuccessNotification('组件下载完成');
  } catch (error) {
    showErrorNotification(error, '组件下载失败');
  } finally {
    downloadComponentsLoading.value = false;
    downloadingComponent.value = '';
    downloadProgress.value = 0;
  }
};
</script>

<style scoped>
.setting-container {
  border-top: 1px solid var(--el-border-color-light);
}

.page-header {
  margin: 8px 12px;
  min-height: 32px;
}

.page-header :deep(.el-page-header__content) {
  display: flex;
  align-items: center;
  min-height: 32px;
}

.setting-form {
  margin: 12px;
}

.download-progress {
  margin: 12px;
}

.download-progress-label {
  display: block;
  margin-bottom: 8px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.singleline-box {
  display: flex;
  gap: 10px;
  width: 100%;
}
</style>

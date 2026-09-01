<template>
  <div>
    <div style="display: flex; gap: 10px">
      <el-input
        v-model="downloadState.url"
        clearable
        placeholder="请输入视频链接"
        style="width: 100%; margin-bottom: 20px"
        @input="onUrlChanged"
      />
      <el-button
        :type="btnType"
        :disabled="!btnEnabled"
        :loading="btnLoading"
        @click="onClick"
        >{{ btnText }}</el-button
      >
    </div>
    <el-table
      row-key="id"
      :data="tableData"
      style="width: 100%"
      @selection-change="onSelectionChange"
    >
      <el-table-column type="selection" width="30" />
      <el-table-column label="标题" prop="title">
        <template #default="{ row }">
          <el-tooltip effect="dark" :content="row.title" placement="top">
            <span style="white-space: nowrap">{{ row.title }}</span>
          </el-tooltip>
        </template>
      </el-table-column>
      <el-table-column label="大小" prop="size" width="100">
        <template #default="{ row }">{{ formatSize(row.size) }}</template>
      </el-table-column>
      <el-table-column label="时长" prop="duration" width="100">
        <template #default="{ row }">{{
          formatDuration(row.duration)
        }}</template>
      </el-table-column>
      <el-table-column label="最高品质" prop="quality" width="100">
        <template #default="{ row }">{{ formatQuality(row.quality) }}</template>
      </el-table-column>
      <el-table-column label="平台" prop="platform" width="100" />
    </el-table>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue';
import { VideoItem } from '../types';
import { formatSize, formatDuration, formatQuality } from '../utils';
import { localSettingState, downloadState } from '../store';
import {
  showErrorNotification,
  parseError,
  ErrorType,
  AppError,
} from '../error-handler';

const btnState = ref<'analyize' | 'download'>('analyize');
const btnText = computed(() => {
  return btnState.value === 'analyize' ? '分析' : '下载';
});
const btnType = computed(() => {
  return btnState.value === 'analyize' ? 'primary' : 'success';
});
const tableData = ref<VideoItem[]>([]);
const multipleSelection = ref<VideoItem[]>([]);
const btnEnabled = computed(() => {
  return (
    (btnState.value === 'analyize' && downloadState.url != '') ||
    (btnState.value === 'download' && multipleSelection.value.length > 0)
  );
});
const btnLoading = ref(false);

const emits = defineEmits(['download']);

const onUrlChanged = (_value: string) => {
  btnState.value = 'analyize';
};

const onSelectionChange = (selection: VideoItem[]) => {
  multipleSelection.value = selection;
};

const onClick = () => {
  if (btnState.value === 'analyize') {
    analyzeLink();
  } else {
    emits('download', multipleSelection.value);
    downloadState.prepareDialogVisible = false;
  }
};

function collectVideoItem(result: {
  _type?: string;
  entries?: unknown[];
  id: string;
  title: string;
  original_url: string;
  filesize_approx: number;
  thumbnail: string;
  extractor_key: string;
  format: string;
  width: number;
  height: number;
  uploader: string;
  uploader_id: string;
  description: string;
  duration: number;
  fps?: number;
  ext: string;
}): VideoItem[] {
  const items: VideoItem[] = [];
  if (result._type == 'playlist') {
    for (const item of result.entries || []) {
      items.push(...collectVideoItem(item as typeof result));
    }
  } else {
    items.push({
      id: result.id,
      title: result.title,
      url: result.original_url,
      time: new Date().toLocaleString(),
      size: result.filesize_approx,
      thumbnail: result.thumbnail,
      type: 'video',
      platform: result.extractor_key,
      quality: result.format,
      width: result.width,
      height: result.height,
      uploader: result.uploader,
      uploader_id: result.uploader_id,
      description: result.description,
      duration: result.duration,
      fps: result.fps,
      ext: result.ext,
    });
  }
  return items;
}

const analyzeLink = async () => {
  tableData.value = [];
  console.warn('分析链接:', downloadState.url);

  try {
    btnLoading.value = true;

    // 验证 URL
    if (!downloadState.url || downloadState.url.trim() === '') {
      throw new AppError(ErrorType.VALIDATION, '请输入有效的视频链接', null, {
        url: downloadState.url,
      });
    }

    // 验证必要组件
    if (!window.ytdlp.isInitialized()) {
      throw new AppError(
        ErrorType.YTDLP,
        'yt-dlp 未初始化，请先在设置页面安装组件',
        null
      );
    }

    const result = await window.ytdlp.getInfoAsync(downloadState.url, {
      cookies: localSettingState.cookiePath,
      proxy: localSettingState.useProxy ? localSettingState.proxy : undefined,
      jsRuntime: localSettingState.denoPath
        ? `deno:${localSettingState.denoPath}`
        : 'node',
    });

    console.warn('分析结果:', result);

    const items = collectVideoItem(result);

    if (items.length === 0) {
      throw new AppError(
        ErrorType.VALIDATION,
        '未找到可下载的视频，请检查链接是否正确',
        null,
        { url: downloadState.url }
      );
    }

    tableData.value = items;
    btnState.value = 'download';
  } catch (error) {
    const appError = parseError(error, '分析视频链接');

    // 根据错误类型提供具体的解决建议（纯文本，避免 HTML 注入）
    const suggestions: Partial<Record<ErrorType, string>> = {
      [ErrorType.NETWORK]: [
        '网络错误，可能的解决方案：',
        '- 检查网络连接是否正常',
        '- 尝试在设置中配置代理',
        '- 某些网站可能需要 Cookie 才能访问',
      ].join('\n'),
      [ErrorType.VALIDATION]: [
        '链接验证失败，请检查：',
        '- 链接格式是否正确',
        '- 视频是否已被删除或私密',
        '- 是否需要登录才能观看',
      ].join('\n'),
      [ErrorType.PERMISSION]: [
        '权限不足，可能的原因：',
        '- 视频需要登录后才能访问',
        '- 视频为会员专享内容',
        '- 请在设置中配置 Cookie 文件',
      ].join('\n'),
    };
    const defaultSuggestion = [
      '分析失败，请尝试：',
      '- 检查链接是否正确',
      '- 检查是否需要设置代理',
      '- 检查是否需要配置 Cookie',
      '- 查看控制台获取详细错误信息',
    ].join('\n');

    showErrorNotification(
      new AppError(
        appError.type,
        `分析链接失败\n\n${appError.message}\n\n${suggestions[appError.type] ?? defaultSuggestion}`,
        appError.originalError,
        appError.context
      ),
      '分析链接失败'
    );
  } finally {
    btnLoading.value = false;
  }
};
</script>

<style scoped></style>

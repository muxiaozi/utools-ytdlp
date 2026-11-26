<template>
  <div>
    <div class="url-row">
      <el-input
        v-model="downloadState.url"
        clearable
        placeholder="请输入视频链接"
        style="width: 100%"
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
    <div v-if="analyzing" class="analyze-tip">
      <el-icon class="is-loading"><Loading /></el-icon>
      <span>{{ analyzeText }}</span>
    </div>
    <el-progress
      v-if="analyzing"
      class="analyze-progress"
      :percentage="analyzePercentage"
      :indeterminate="analyzeTotal === null"
      :stroke-width="6"
      :show-text="false"
    />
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
import { ref, computed, onUnmounted } from 'vue';
import { Loading } from '@element-plus/icons-vue';
import { VideoItem, YtdlpVideoInfo } from '../types';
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
const analyzing = computed(
  () => btnLoading.value && btnState.value === 'analyize'
);
/** 合集总数，只有确认过是平铺合集才有值；为 null 时进度条走不定长动画 */
const analyzeTotal = ref<number | null>(null);
const analyzeText = computed(() => {
  if (tableData.value.length === 0) {
    return '正在解析…';
  }
  return analyzeTotal.value
    ? `正在解析，已解析 ${tableData.value.length}/${analyzeTotal.value} 个视频…`
    : `正在解析，已解析到 ${tableData.value.length} 个视频…`;
});
const analyzePercentage = computed(() => {
  // 总数未知时用 indeterminate 动画，这里的值只决定动画条的宽度
  if (!analyzeTotal.value) {
    return 50;
  }
  return Math.min(
    100,
    Math.floor((tableData.value.length / analyzeTotal.value) * 100)
  );
});

/**
 * 判定"平铺合集"需要连续多少个序号、总数都一致的条目
 */
const FLAT_CONFIRM_COUNT = 3;
const flatState = {
  total: null as number | null,
  nextIndex: 1,
  hits: 0,
  /** 一旦发现不是平铺合集就锁定，避免再显示不可靠的百分比 */
  broken: false,
};

const resetAnalyzeProgress = () => {
  analyzeTotal.value = null;
  flatState.total = null;
  flatState.nextIndex = 1;
  flatState.hits = 0;
  flatState.broken = false;
};

/**
 * 判断 yt-dlp 给的进度信息是否可靠。
 * 只有"平铺合集"（合集里每条就是一个视频）中 playlist_index/playlist_count
 * 才是"已解析/总数"；嵌套合集（例如 B 站合集里又有分P）里内层分P 会把这两个
 * 字段覆盖成内层的值，渲染出的行数也会大于条目数，此时不能给百分比，
 * 只能显示已解析数量。
 */
const trackAnalyzeProgress = (item: YtdlpVideoInfo) => {
  if (flatState.broken) {
    return;
  }
  const index = item.playlist_index;
  const total = item.playlist_count ?? item.n_entries;
  // 单个视频，或总数未知（如电台），不参与判定
  if (typeof index !== 'number' || typeof total !== 'number' || total <= 0) {
    return;
  }

  if (flatState.total === null) {
    flatState.total = total;
  }

  if (total === flatState.total && index === flatState.nextIndex) {
    flatState.nextIndex = index + 1;
    flatState.hits++;
    if (flatState.hits >= FLAT_CONFIRM_COUNT) {
      analyzeTotal.value = flatState.total;
    }
    return;
  }

  // 总数变了或序号不连续 → 不是平铺合集，之后只显示已解析数量
  flatState.broken = true;
  analyzeTotal.value = null;
};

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

function collectVideoItem(result: YtdlpVideoInfo): VideoItem[] {
  const items: VideoItem[] = [];
  if (result._type == 'playlist') {
    for (const item of result.entries || []) {
      items.push(...collectVideoItem(item as YtdlpVideoInfo));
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
  resetAnalyzeProgress();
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

    const result = await window.ytdlp.getInfoStreamAsync(
      downloadState.url,
      {
        cookies: localSettingState.cookiePath,
        proxy: localSettingState.useProxy ? localSettingState.proxy : undefined,
        jsRuntime: localSettingState.denoPath
          ? `deno:${localSettingState.denoPath}`
          : 'node',
        wechatChannelsCookie: localSettingState.wechatChannelsCookie,
      },
      // 解析出一个就渲染一个，合集不用等全部解析完
      (item) => {
        trackAnalyzeProgress(item);
        tableData.value.push(...collectVideoItem(item));
      }
    );

    console.warn('分析结果:', result);

    // 分析被取消（例如弹窗已关闭），不再更新界面
    if (result.canceled) {
      return;
    }

    if (result.stderr.trim()) {
      // 合集里个别视频解析失败不影响其它视频
      console.warn('部分视频解析失败:', result.stderr);
    }

    if (tableData.value.length === 0) {
      throw new AppError(
        ErrorType.VALIDATION,
        '未找到可下载的视频，请检查链接是否正确',
        null,
        { url: downloadState.url }
      );
    }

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

// 关闭弹窗（或切换链接）时，取消还在进行的解析
onUnmounted(() => {
  window.ytdlp.cancelInfoStream();
});
</script>

<style scoped>
.url-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 20px;
}

.analyze-tip {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
  font-size: 13px;
  color: var(--el-color-primary);
}

.analyze-progress {
  margin-bottom: 12px;
}
</style>

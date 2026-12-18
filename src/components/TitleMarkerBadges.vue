<script setup lang="ts">
/**
 * 使用者命名標記徽章（v2.8.1）：檔名/標籤含 [E] → Explicit、
 * [C] → Clean，描邊風格與 HiFi/HR/AAC 成套，顯示在歌名後。
 * [M] → Apple Master 走品質槽位（titleBadgeKind），不在這裡重複。
 * 歌名文字本身不修改。
 */
import { computed } from 'vue';
import HrBadge from './HrBadge.vue';
import { songTitleMarkers } from '@/services/playback/hiResBadge';

const props = defineProps<{
  song?: { title?: string | null; localFileName?: string | null } | null;
  size?: 'sm' | 'md';
}>();

const markers = computed(() => songTitleMarkers(props.song));
</script>

<template>
  <HrBadge
    v-if="markers.explicit"
    kind="explicit"
    :size="size"
    class="shrink-0"
    data-title-explicit-badge
  />
  <HrBadge
    v-if="markers.clean"
    kind="clean"
    :size="size"
    class="shrink-0"
    data-title-clean-badge
  />
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { Icon } from '@iconify/vue';
import iconBrandGithub from '@iconify/icons-tabler/brand-github';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconShieldCheck from '@iconify/icons-tabler/shield-check';
import PureToneMark from './PureToneMark.vue';
import miyinClayIcon from '@/assets/miyin-icon-clay.png';
import {
  APP_AUTHOR,
  APP_REPO_URL,
  checkForAppUpdate,
  FALLBACK_APP_VERSION,
  getCurrentAppVersion,
} from '@/services/update/updateService';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { echoSystem } from '@/native/echoSystem';

const props = withDefaults(
  defineProps<{
    variant?: 'tv' | 'car' | 'mobile';
  }>(),
  {
    variant: 'tv',
  },
);

const settings = useSettingsStore();
const ui = useUiStore();
const appVersion = ref(FALLBACK_APP_VERSION);
const checking = ref(false);

onMounted(async () => {
  appVersion.value = await getCurrentAppVersion();
});

async function handleCheckUpdate() {
  if (checking.value) return;
  checking.value = true;
  echoSystem.haptic('light');
  try {
    const info = await checkForAppUpdate({
      silent: false,
      channel: settings.updateChannel,
      mirrorMode: settings.updateMirrorMode,
      customMirror: settings.customUpdateMirror,
    });
    if (info && info.hasUpdate) {
      ui.availableUpdateVersion = info.latestVersion;
      ui.updateReleaseInfo = info;
    } else {
      ui.showToast(`當前已是最新${settings.updateChannel === 'beta' ? '測試版' : '穩定版'} v${appVersion.value}`);
    }
  } catch {
    ui.showToast('檢查更新失敗，請檢查網路後重試');
  } finally {
    checking.value = false;
  }
}

function openCompliance() {
  echoSystem.haptic('light');
  ui.complianceModalOpen = true;
}

function openGithub() {
  echoSystem.haptic('light');
  void echoSystem.openExternalUrl(APP_REPO_URL);
}
</script>

<template>
  <section
    class="ml-brand-card"
    :class="`is-${props.variant}`"
    data-melune-brand-about-card
  >
    <img
      :src="miyinClayIcon"
      alt=""
      class="ml-brand-hero"
      draggable="false"
      data-melune-brand-hero
    />
    <div class="ml-brand-top">
      <PureToneMark :size="props.variant === 'car' ? 46 : 52" class="ml-brand-logo shrink-0" />
      <div class="min-w-0 flex-1">
        <div class="ml-brand-title-row">
          <h3 class="ml-brand-title">迷音 · MIYIN</h3>
          <span class="ml-brand-ver">v{{ appVersion }} · GPL-3.0</span>
        </div>
        <p class="ml-brand-slogan">
          流光入耳，純粹如初 · 跨手機 / 平板 / PC / TV / 車機五端一體化原生無損音樂播放器
        </p>
      </div>
    </div>

    <div class="ml-brand-philosophy">
      <div class="ml-phil-item">
        <span class="ml-phil-char">迷</span>
        <span>沉浸流轉，隨封面光影與多端場景自由呼吸</span>
      </div>
      <div class="ml-phil-item">
        <span class="ml-phil-char">音</span>
        <span>純端側直連零廣告，還原 Hi-Res / FLAC 母帶質感</span>
      </div>
    </div>

    <div class="ml-brand-author" data-melune-brand-author>
      <span class="ml-author-avatar">HX</span>
      <div class="min-w-0 flex-1">
        <div class="ml-author-name-row">
          <span class="ml-author-name">{{ APP_AUTHOR }}</span>
          <span class="ml-author-handle">@HaydenXue</span>
          <span class="ml-author-role">獨立作者 · 開源維護</span>
        </div>
        <div class="ml-author-repo">基於上游 github.com/HaydenXue/puretone（彌音 · MELUNE）· GPL-3.0 修改版，可與原版共存</div>
      </div>
    </div>

    <div class="ml-brand-actions">
      <button
        type="button"
        class="ml-brand-btn is-primary"
        :class="props.variant === 'tv' ? 'tv-focusable' : ''"
        :data-tv-focusable="props.variant === 'tv' ? '' : undefined"
        :disabled="checking"
        data-brand-check-update
        @click="handleCheckUpdate"
      >
        <Icon :icon="iconRefresh" class="w-4 h-4 shrink-0" :class="{ 'animate-spin': checking }" />
        <span>{{ checking ? '檢查中…' : '檢查應用更新' }}</span>
      </button>

      <button
        type="button"
        class="ml-brand-btn"
        :class="props.variant === 'tv' ? 'tv-focusable' : ''"
        :data-tv-focusable="props.variant === 'tv' ? '' : undefined"
        data-brand-compliance-btn
        @click="openCompliance"
      >
        <Icon :icon="iconShieldCheck" class="w-4 h-4 shrink-0" />
        <span>開源合規聲明</span>
      </button>

      <button
        v-if="props.variant !== 'car'"
        type="button"
        class="ml-brand-btn"
        :class="props.variant === 'tv' ? 'tv-focusable' : ''"
        :data-tv-focusable="props.variant === 'tv' ? '' : undefined"
        @click="openGithub"
      >
        <Icon :icon="iconBrandGithub" class="w-4 h-4 shrink-0" />
        <span>GitHub 倉庫</span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.ml-brand-card {
  border-radius: 20px;
  padding: 20px 22px;
  background: linear-gradient(145deg, #223060 0%, #171d33 55%, #111524 100%);
  border: 1px solid rgba(124, 152, 255, 0.28);
  color: #f6f7fb;
  display: flex;
  flex-direction: column;
  gap: 14px;
  box-sizing: border-box;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.24);
}

.ml-brand-card.is-car {
  padding: 16px 18px;
  border-radius: 18px;
  gap: 11px;
}

.ml-brand-hero {
  width: 100%;
  height: 190px;
  object-fit: cover;
  object-position: 50% 30%;
  border-radius: 16px;
  display: block;
}

.ml-brand-card.is-car .ml-brand-hero {
  height: 130px;
}

.ml-brand-top {
  display: flex;
  align-items: center;
  gap: 14px;
}

.ml-brand-logo {
  border-radius: 13px;
  box-shadow: 0 10px 26px rgba(52, 86, 190, 0.42);
}

.ml-brand-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.ml-brand-title {
  margin: 0;
  font-size: 20px;
  font-weight: 800;
  letter-spacing: -0.015em;
  color: #ffffff;
}

.ml-brand-card.is-car .ml-brand-title {
  font-size: 17px;
}

.ml-brand-ver {
  padding: 2px 9px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  color: rgba(255, 255, 255, 0.92);
  font-size: 11.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.ml-brand-slogan {
  margin: 4px 0 0;
  font-size: 13px;
  line-height: 1.45;
  color: rgba(246, 247, 251, 0.78);
}

.ml-brand-philosophy {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  padding: 11px 13px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.08);
}

.ml-phil-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12.5px;
  line-height: 1.4;
  color: rgba(246, 247, 251, 0.84);
}

.ml-phil-char {
  width: 20px;
  height: 20px;
  border-radius: 6px;
  background: rgba(92, 124, 250, 0.32);
  color: #dbe4ff;
  font-size: 11px;
  font-weight: 800;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-top: 1px;
}

.ml-brand-author {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 11px 13px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.07);
}

.ml-author-avatar {
  width: 38px;
  height: 38px;
  border-radius: 11px;
  background: linear-gradient(135deg, #4b6ee6 0%, #2a47a8 100%);
  color: #ffffff;
  font-size: 13px;
  font-weight: 800;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.ml-author-name-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.ml-author-name {
  font-size: 14.5px;
  font-weight: 800;
  color: #ffffff;
}

.ml-author-handle {
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.12);
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: rgba(255, 255, 255, 0.85);
}

.ml-author-role {
  font-size: 11.5px;
  color: rgba(246, 247, 251, 0.65);
}

.ml-author-repo {
  margin-top: 2px;
  font-size: 12px;
  color: rgba(246, 247, 251, 0.65);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ml-brand-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.ml-brand-btn {
  height: 40px;
  padding: 0 16px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.1);
  color: #ffffff;
  font-size: 13.5px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
}

.ml-brand-btn.is-primary {
  background: #ffffff;
  color: #0b0d14;
  border-color: transparent;
}

.ml-brand-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

@media (max-width: 720px) {
  .ml-brand-philosophy {
    grid-template-columns: 1fr;
  }
}
</style>

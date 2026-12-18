<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Icon } from '@iconify/vue';
import iconBrandGithub from '@iconify/icons-tabler/brand-github';
import iconChevronDown from '@iconify/icons-tabler/chevron-down';
import iconCopy from '@iconify/icons-tabler/copy';
import iconExternalLink from '@iconify/icons-tabler/external-link';
import iconFileText from '@iconify/icons-tabler/file-text';
import iconShieldCheck from '@iconify/icons-tabler/shield-check';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import iconWorld from '@iconify/icons-tabler/world';
import ChangelogCardView from '@/components/ChangelogCardView.vue';
import PureToneMark from '@/components/PureToneMark.vue';
import miyinClayIcon from '@/assets/miyin-icon-clay.png';
import { echoSystem } from '@/native/echoSystem';
import {
  APP_AUTHOR,
  APP_REPO_URL,
  FALLBACK_APP_VERSION,
  getCurrentAppVersion,
} from '@/services/update/updateService';
import { usePluginsStore } from '@/stores/plugins';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { extractVersionChangelog } from '@/utils/changelogParser';
import { useI18n } from '@/i18n';
import changelogMd from '../../../CHANGELOG-DESKTOP.md?raw';

const { t } = useI18n();
const ui = useUiStore();
const settings = useSettingsStore();
const plugins = usePluginsStore();

const appVersion = ref(FALLBACK_APP_VERSION);
const showChangelog = ref(false);

const currentChangelogBody = computed(() => extractVersionChangelog(changelogMd, appVersion.value));

onMounted(async () => {
  appVersion.value = await getCurrentAppVersion().catch(() => FALLBACK_APP_VERSION);
});

async function openUrl(url: string) {
  await echoSystem.openExternalUrl(url);
}

async function copyDiagnostics() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown';
  const info = [
    `App: Miyin Desktop v${appVersion.value}`,
    `Author: @${APP_AUTHOR} (https://github.com/zorely/melune-zh-tw)`,
    `Channel: ${settings.updateChannel} (${settings.updateMirrorMode})`,
    `Theme: ${settings.appearance} / ${settings.accentMode} / Scale ${settings.desktopUiScale}%`,
    `Quality: ${settings.quality} / EQ: ${settings.eqPreset}`,
    `Plugins: ${plugins.installed.filter((p) => p.enabled).length}/${plugins.installed.length} enabled`,
    `UA: ${ua}`,
  ].join('\n');
  await echoSystem.copyToClipboard(info);
  ui.showToast(t('about.diagnosticsCopied'));
}
</script>

<template>
  <div class="space-y-5" data-desktop-about-brand>
    <!-- Dual Column Editorial Brand Philosophy & Author Identity -->
    <div class="dt-about-hero-grid" data-desktop-about-grid>
      <!-- Left: Brand Philosophy Card ("弥" & "音") -->
      <section
        class="dt-editorial-hero p-6 flex flex-col justify-between relative min-w-0"
        data-brand-philosophy
      >
        <div
          class="pointer-events-none absolute -top-20 -right-16 w-64 h-64 rounded-full opacity-28 blur-3xl"
          style="background: radial-gradient(circle, var(--accent) 0%, transparent 70%);"
        />

        <div class="relative z-10">
          <img
            :src="miyinClayIcon"
            alt=""
            class="w-full h-[210px] object-cover rounded-2xl mb-5 block"
            style="object-position: 50% 30%"
            draggable="false"
            data-desktop-brand-hero
          />
          <div class="flex flex-wrap items-center justify-between gap-4">
            <div class="flex items-center gap-3.5 min-w-0">
              <PureToneMark
                :size="54"
                class="rounded-[15px] shadow-[0_12px_28px_rgba(15,23,42,0.18)] shrink-0"
              />
              <div class="min-w-0">
                <div class="flex items-center gap-2 flex-wrap">
                  <h2 class="text-[21px] font-extrabold tracking-[0.03em] text-[var(--text-primary)] m-0">
                    {{ t('app.fullName') }}
                  </h2>
                  <span class="px-2.5 py-0.5 rounded-full bg-[var(--accent)]/12 am-accent-text text-[11px] font-bold tabular-nums">
                    v{{ appVersion }} · GPL-3.0
                  </span>
                </div>
                <p class="mt-1 mb-0 text-[13px] font-medium text-[var(--text-secondary)]">
                  {{ t('app.slogan') }}
                </p>
              </div>
            </div>

            <button
              type="button"
              class="dt-liquid-pill dt-spring-press h-8.5 px-3.5 rounded-full text-[12px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
              data-replay-splash-btn
              @click="ui.replaySplash()"
            >
              <Icon :icon="iconSparkles" class="w-3.5 h-3.5 am-accent-text" />
              <span>{{ t('about.replaySplash') }}</span>
            </button>
          </div>

          <div class="mt-5 pt-4 border-t border-[var(--hairline)] space-y-3">
            <div class="text-[12px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              {{ t('about.philosophyToggle') }}
            </div>

            <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div class="p-3.5 rounded-2xl bg-[var(--bg-subtle)]/75 border border-[var(--hairline)] space-y-1.5">
                <div class="flex items-center gap-2">
                  <span class="w-6 h-6 rounded-lg am-accent-bg text-[var(--accent-fg)] text-[12px] font-extrabold inline-flex items-center justify-center shadow-xs">
                    {{ t('about.miChar') }}
                  </span>
                  <span class="text-[12.5px] font-bold text-[var(--text-primary)]">
                    {{ t('about.miChar') }} · 彌散餘韻
                  </span>
                </div>
                <p class="m-0 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                  {{ t('about.miDesc') }}
                </p>
              </div>

              <div class="p-3.5 rounded-2xl bg-[var(--bg-subtle)]/75 border border-[var(--hairline)] space-y-1.5">
                <div class="flex items-center gap-2">
                  <span class="w-6 h-6 rounded-lg bg-[#0f172a] dark:bg-white dark:text-[#0f172a] text-white text-[12px] font-extrabold inline-flex items-center justify-center shadow-xs">
                    {{ t('about.yinChar') }}
                  </span>
                  <span class="text-[12.5px] font-bold text-[var(--text-primary)]">
                    {{ t('about.yinChar') }} · 純粹本音
                  </span>
                </div>
                <p class="m-0 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                  {{ t('about.yinDesc') }}
                </p>
              </div>
            </div>
          </div>
        </div>

        <p class="relative z-10 m-0 mt-4 pt-3 border-t border-[var(--hairline)] text-[12.5px] font-semibold am-accent-text">
          {{ t('about.closing') }}
        </p>
      </section>

      <!-- Right: Author Identity & Direct Community Links -->
      <section
        class="dt-glass-card p-6 rounded-[24px] flex flex-col justify-between space-y-4 min-w-0"
        data-about-author-card
      >
        <div class="space-y-4">
          <div class="flex items-center gap-3.5">
            <div
              class="w-12 h-12 rounded-2xl am-accent-bg text-[var(--accent-fg)] text-[16px] font-black tracking-tight flex items-center justify-center shrink-0 shadow-[0_10px_22px_color-mix(in_srgb,var(--accent)_34%,transparent)]"
            >
              迷
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 flex-wrap">
                <h3 class="text-[16px] font-bold text-[var(--text-primary)] m-0">
                  {{ t('about.authorTitle') }}
                </h3>
                <span class="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] border border-[var(--hairline)] text-[11px] font-mono text-[var(--text-secondary)]">
                  @{{ APP_AUTHOR }}
                </span>
              </div>
              <p class="m-0 mt-1 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                {{ t('about.authorShortBio') }}
              </p>
            </div>
          </div>

          <div class="flex flex-col gap-2">
            <button
              type="button"
              class="dt-liquid-card dt-liquid-card-interactive dt-spring-press h-9.5 px-3.5 rounded-xl flex items-center justify-between gap-2.5 text-left cursor-pointer"
              data-about-link-website
              @click="openUrl('https://github.com/zorely/melune-zh-tw')"
            >
              <span class="flex items-center gap-2.5 min-w-0 text-[12.5px] font-semibold text-[var(--text-primary)]">
                <Icon :icon="iconWorld" class="w-4 h-4 am-accent-text shrink-0" />
                <span class="whitespace-nowrap">{{ t('about.websiteLabel') }}</span>
              </span>
              <span class="flex items-center gap-1.5 text-[11px] font-mono text-[var(--text-tertiary)] shrink-0">
                <span>zorely/melune-zh-tw</span>
                <Icon :icon="iconExternalLink" class="w-3.5 h-3.5" />
              </span>
            </button>

            <button
              type="button"
              class="dt-liquid-card dt-liquid-card-interactive dt-spring-press h-9.5 px-3.5 rounded-xl flex items-center justify-between gap-2.5 text-left cursor-pointer"
              data-about-link-github
              @click="openUrl(`https://github.com/${APP_AUTHOR}`)"
            >
              <span class="flex items-center gap-2.5 min-w-0 text-[12.5px] font-semibold text-[var(--text-primary)]">
                <Icon :icon="iconBrandGithub" class="w-4 h-4 text-[var(--text-primary)] shrink-0" />
                <span class="whitespace-nowrap">GitHub</span>
              </span>
              <span class="flex items-center gap-1.5 text-[11px] font-mono text-[var(--text-tertiary)] shrink-0">
                <span>@{{ APP_AUTHOR }}</span>
                <Icon :icon="iconExternalLink" class="w-3.5 h-3.5" />
              </span>
            </button>

            <button
              type="button"
              class="dt-liquid-card dt-liquid-card-interactive dt-spring-press h-9.5 px-3.5 rounded-xl flex items-center justify-between gap-2.5 text-left cursor-pointer"
              data-about-link-plugins
              @click="openUrl('https://github.com/zorely/melune-zh-tw')"
            >
              <span class="flex items-center gap-2.5 min-w-0 text-[12.5px] font-semibold text-[var(--text-primary)]">
                <Icon :icon="iconSparkles" class="w-4 h-4 am-accent-text shrink-0" />
                <span class="whitespace-nowrap">{{ t('about.pluginRepoLabel') }}</span>
              </span>
              <span class="flex items-center gap-1.5 text-[11px] font-mono text-[var(--text-tertiary)] shrink-0">
                <span>zorely/melune-zh-tw</span>
                <Icon :icon="iconExternalLink" class="w-3.5 h-3.5" />
              </span>
            </button>

            <button
              type="button"
              class="dt-liquid-card dt-liquid-card-interactive dt-spring-press h-9.5 px-3.5 rounded-xl flex items-center justify-between gap-2.5 text-left cursor-pointer"
              data-about-link-repo
              @click="openUrl(APP_REPO_URL)"
            >
              <span class="flex items-center gap-2.5 min-w-0 text-[12.5px] font-semibold text-[var(--text-primary)]">
                <Icon :icon="iconBrandGithub" class="w-4 h-4 am-accent-text shrink-0" />
                <span class="whitespace-nowrap">{{ t('about.repoTitle') }}</span>
              </span>
              <span class="flex items-center gap-1.5 text-[11px] font-mono text-[var(--text-tertiary)] shrink-0">
                <span>zorely/melune-zh-tw · ★ Star</span>
                <Icon :icon="iconExternalLink" class="w-3.5 h-3.5" />
              </span>
            </button>
          </div>
        </div>

        <p class="m-0 pt-3 border-t border-[var(--hairline)] text-[11.5px] leading-relaxed text-[var(--text-tertiary)]">
          {{ t('about.thanks') }}
        </p>
      </section>
    </div>

    <!-- Diagnostics, Changelog & Compliance Inset Group -->
    <section class="dt-settings-group">
      <button
        type="button"
        class="w-full dt-settings-row bg-transparent border-0 text-left cursor-pointer hover:bg-[var(--dt-hover-row)] transition-colors"
        data-desktop-github-star-cta
        @click="openUrl(APP_REPO_URL)"
      >
        <div class="flex items-center gap-3 min-w-0">
          <span class="dt-icon-badge" style="background: linear-gradient(135deg, #f59e0b 0%, #ea580c 100%)">
            <span class="text-[14px] leading-none">★</span>
          </span>
          <div>
            <div class="text-[13.5px] font-semibold text-[var(--text-primary)]">喜歡迷音？去 GitHub 點顆 Star 支援開源</div>
            <div class="text-[11.5px] text-[var(--text-secondary)]">完全免費無廣告 · zorely/melune-zh-tw</div>
          </div>
        </div>
        <span class="px-3 h-7 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] text-[11.5px] font-semibold inline-flex items-center gap-1 shrink-0">
          <span>點亮 Star</span>
          <Icon :icon="iconExternalLink" class="w-3 h-3" />
        </span>
      </button>
      <button
        type="button"
        class="w-full dt-settings-row bg-transparent border-0 text-left cursor-pointer hover:bg-[var(--dt-hover-row)] transition-colors"
        @click="showChangelog = !showChangelog"
      >
        <div class="flex items-center gap-3 min-w-0">
          <span class="dt-icon-badge" style="background: linear-gradient(135deg, #3b82f6 0%, #6366f1 100%)">
            <Icon :icon="iconFileText" class="w-4 h-4" />
          </span>
          <div>
            <div class="text-[13.5px] font-semibold text-[var(--text-primary)]">
              {{ showChangelog ? t('update.hideCurrentChangelog') : t('update.viewCurrentChangelog') }}
            </div>
            <div class="text-[11.5px] text-[var(--text-secondary)]">v{{ appVersion }}</div>
          </div>
        </div>
        <Icon
          :icon="iconChevronDown"
          class="w-4 h-4 text-[var(--text-tertiary)] transition-transform duration-200"
          :class="{ 'rotate-180': showChangelog }"
        />
      </button>

      <div v-if="showChangelog" class="px-5 pb-4 pt-1 border-t border-[var(--hairline)]">
        <ChangelogCardView :markdown="currentChangelogBody || `v${appVersion}`" compact />
      </div>

      <button
        type="button"
        class="w-full dt-settings-row bg-transparent border-0 text-left cursor-pointer hover:bg-[var(--dt-hover-row)] transition-colors"
        data-copy-diagnostics-btn
        @click="copyDiagnostics"
      >
        <div class="flex items-center gap-3 min-w-0">
          <span class="dt-icon-badge" style="background: linear-gradient(135deg, #10b981 0%, #14b8a6 100%)">
            <Icon :icon="iconCopy" class="w-4 h-4" />
          </span>
          <div>
            <div class="text-[13.5px] font-semibold text-[var(--text-primary)]">{{ t('about.copyDiagnostics') }}</div>
            <div class="text-[11.5px] text-[var(--text-secondary)]">v{{ appVersion }} · {{ settings.appearance }} / {{ settings.quality }}</div>
          </div>
        </div>
        <span class="text-[11.5px] font-mono text-[var(--text-tertiary)]">{{ t('common.copy') || 'Copy' }}</span>
      </button>

      <button
        type="button"
        class="w-full dt-settings-row bg-transparent border-0 text-left cursor-pointer hover:bg-[var(--dt-hover-row)] transition-colors"
        data-open-compliance-btn
        @click="ui.complianceModalOpen = true"
      >
        <div class="flex items-center gap-3 min-w-0">
          <span class="dt-icon-badge" style="background: linear-gradient(135deg, #f59e0b 0%, #f97316 100%)">
            <Icon :icon="iconShieldCheck" class="w-4 h-4" />
          </span>
          <div>
            <div class="text-[13.5px] font-semibold text-[var(--text-primary)]">{{ t('about.disclaimerShort') }}</div>
            <div class="text-[11.5px] text-[var(--text-secondary)]">{{ t('desktop.settings.openSourceLine') }}</div>
          </div>
        </div>
        <span class="text-[11.5px] font-medium text-[var(--text-tertiary)]">{{ t('common.view') }}</span>
      </button>
    </section>
  </div>
</template>

<style scoped>
.dt-about-hero-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  align-items: stretch;
}

@container dtstage (min-width: 820px) {
  .dt-about-hero-grid {
    grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
  }
}
</style>

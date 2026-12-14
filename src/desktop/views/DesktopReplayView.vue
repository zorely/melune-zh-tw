<script setup lang="ts">
import { computed, ref } from 'vue';
import { Icon } from '@iconify/vue';
import iconUserPlus from '@iconify/icons-tabler/user-plus';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconCheck from '@iconify/icons-tabler/check';
import iconTrash from '@iconify/icons-tabler/trash';
import iconCrown from '@iconify/icons-tabler/crown';
import iconShieldLock from '@iconify/icons-tabler/shield-lock';
import iconHeadphones from '@iconify/icons-tabler/headphones';
import iconMusic from '@iconify/icons-tabler/music';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconDevices from '@iconify/icons-tabler/devices';
import type { AccountProfile } from '@/stores/accounts';
import { useAccountsStore } from '@/stores/accounts';
import { usePlayerStore } from '@/stores/player';
import { useStatsStore, type SongPlayStat } from '@/stores/stats';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import ListeningStatsChart from '@/components/ListeningStatsChart.vue';
import LoginDevicesSheet from '@/components/LoginDevicesSheet.vue';

const accounts = useAccountsStore();
const player = usePlayerStore();
const stats = useStatsStore();
const ui = useUiStore();
const { t } = useI18n();
const loginDevicesOpen = ref(false);

const active = computed(() => accounts.activeAccount);

function formatMinutesLabel(rawMins?: number): string {
  const mins = Math.max(0, Math.round(Number(rawMins) || 0));
  if (mins < 60) return t('profile.durM', { m: mins });
  const hours = Math.floor(mins / 60);
  const remMin = mins % 60;
  if (hours < 24) return t('profile.durHM', { h: hours, m: remMin });
  const days = Math.floor(hours / 24);
  const remHr = hours % 24;
  return t('profile.durDH', { d: days, h: remHr });
}

function genderLabel(gender?: number): string {
  if (gender === 1) return t('profile.genderMale');
  if (gender === 0 || gender === 2) return t('profile.genderFemale');
  return t('profile.genderSecret');
}

function regionLabel(acc: AccountProfile | null): string {
  if (!acc) return '';
  return [acc.province, acc.city].filter(Boolean).join(' · ');
}

function musicAgeLabel(regTime?: number): string {
  const raw = Number(regTime || 0);
  if (!raw || !Number.isFinite(raw)) return '—';
  const ms = raw < 1e12 ? raw * 1000 : raw;
  const diffDays = Math.max(1, Math.floor((Date.now() - ms) / 86_400_000));
  if (diffDays >= 365) {
    const years = Math.floor(diffDays / 365);
    const months = Math.floor((diffDays % 365) / 30);
    return t('profile.ageYM', { y: years, m: months });
  }
  const months = Math.floor(diffDays / 30);
  const days = diffDays % 30;
  return t('profile.ageMD', { m: months, d: days });
}

const localDurationLabel = computed(() => formatMinutesLabel(Math.floor(stats.totalSeconds / 60)));

const cloudDurationLabel = computed(() =>
  active.value ? formatMinutesLabel(active.value.listenDurationMin) : '—',
);

const vipMatrix = computed(() => {
  const acc = active.value;
  if (!acc) return [];
  const tiers = acc.vipTiers;
  const hasAnyGranular = Boolean(
    tiers?.svip?.active ||
      tiers?.luxuryVip?.active ||
      tiers?.conceptVip?.active ||
      tiers?.listenVip?.active,
  );
  const conceptTier =
    tiers?.conceptVip?.active || (!hasAnyGranular && acc.isVip)
      ? { active: true, endTime: tiers?.conceptVip?.endTime || acc.vipEndTime }
      : { active: false, endTime: tiers?.conceptVip?.endTime };
  return [
    {
      id: 'svip',
      label: t('desktop.account.vipSvip'),
      active: Boolean(tiers?.svip?.active),
      endTime: tiers?.svip?.endTime,
      dotClass: 'bg-amber-500',
    },
    {
      id: 'luxury',
      label: t('desktop.account.vipLuxury'),
      active: Boolean(tiers?.luxuryVip?.active),
      endTime: tiers?.luxuryVip?.endTime,
      dotClass: 'bg-rose-500',
    },
    {
      id: 'concept',
      label: t('desktop.account.vipConcept'),
      active: conceptTier.active,
      endTime: conceptTier.endTime,
      dotClass: 'bg-[var(--accent)]',
    },
    {
      id: 'listen',
      label: t('desktop.account.vipListen'),
      active: Boolean(tiers?.listenVip?.active),
      endTime: tiers?.listenVip?.endTime,
      dotClass: 'bg-emerald-500',
    },
  ];
});

const topSongMaxCount = computed(() => Math.max(1, stats.topSongs[0]?.count || 1));

function playTopStatSong(stat: SongPlayStat) {
  const matched =
    player.recentPlays.find(
      (s) =>
        (s.hash || s.id).toLowerCase() === stat.key.toLowerCase() ||
        (s.title === stat.title && s.artist === stat.artist),
    ) || null;
  if (matched) {
    void player.playSong(matched);
    return;
  }
  ui.showToast(`${stat.title} — ${stat.artist}`);
}

async function onRefreshProfile() {
  if (!active.value || accounts.refreshing) return;
  await accounts.refreshAccountProfile(active.value.userid);
}
</script>

<template>
  <div
    class="h-full overflow-y-auto dt-scroll px-8 pt-6 pb-28 select-none dt-stage-pad relative"
    data-desktop-replay-view
  >
    <div class="dt-ambient-top-glow" aria-hidden="true" />
    <div class="dt-stage-container max-w-[1280px] mx-auto space-y-6 relative z-10">
      <!-- Apple Music Minimalist Page Header -->
      <header class="dt-page-header">
        <div class="min-w-0">
          <h1 class="dt-apple-title">{{ t('desktop.account.title') }}</h1>
          <p class="text-[13px] text-[var(--text-secondary)] mt-1.5 mb-0">
            {{
              active
                ? `${t('desktop.library.replayTitle')} · ${stats.totalPlays} ${t('stats.songUnit')} · ${localDurationLabel}`
                : t('desktop.account.notLoggedInHint')
            }}
          </p>
        </div>

        <div class="flex items-center gap-2 shrink-0">
          <button
            v-if="active"
            type="button"
            class="dt-ghost-btn !rounded-full"
            data-desktop-login-devices-btn
            @click="loginDevicesOpen = true"
          >
            <Icon :icon="iconDevices" class="w-4 h-4" />
            <span>登入裝置</span>
          </button>
          <button
            v-if="active"
            type="button"
            class="dt-ghost-btn !rounded-full"
            :disabled="accounts.refreshing"
            @click="onRefreshProfile"
          >
            <Icon :icon="iconRefresh" class="w-4 h-4" :class="accounts.refreshing ? 'animate-spin' : ''" />
            <span>{{ t('desktop.account.refreshProfile') }}</span>
          </button>
          <button
            v-if="active"
            type="button"
            class="dt-spring-press h-8.5 px-4 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            @click="ui.loginModalOpen = true"
          >
            <Icon :icon="iconUserPlus" class="w-3.5 h-3.5" />
            <span>{{ t('desktop.account.addAccount') }}</span>
          </button>
        </div>
      </header>

      <!-- Apple ID Minimalist Editorial Profile Banner (Zero Gaudy Colored Boxes!) -->
      <section
        class="relative overflow-hidden rounded-[16px] bg-[var(--dt-glass-card-bg)] border border-[var(--dt-panel-border)]"
        data-replay-identity-hero
      >
        <div
          v-if="active?.avatar"
          class="absolute -top-14 -left-10 w-[320px] h-[180px] pointer-events-none opacity-[0.14] blur-3xl"
          aria-hidden="true"
        >
          <img :src="active.avatar" alt="" class="w-full h-full object-cover rounded-full" />
        </div>

        <template v-if="active">
          <!-- Upper Identity Row -->
          <div class="p-6 flex flex-wrap items-center justify-between gap-5 relative z-10">
            <div class="flex items-center gap-4 min-w-0">
              <div class="relative w-[76px] h-[76px] rounded-full overflow-hidden shrink-0 ring-2 ring-[var(--dt-panel-border)] bg-[var(--bg-subtle)] shadow-sm">
                <img v-if="active.avatar" :src="active.avatar" alt="" class="w-full h-full object-cover" />
                <div v-else class="w-full h-full flex items-center justify-center text-2xl font-bold text-[var(--text-secondary)]">
                  {{ active.nickname?.slice(0, 1) || 'K' }}
                </div>
              </div>

              <div class="min-w-0 space-y-1.5">
                <div class="flex flex-wrap items-center gap-2">
                  <h2 class="text-[22px] font-bold tracking-tight text-[var(--text-primary)] truncate m-0">
                    {{ active.nickname }}
                  </h2>
                  <span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--dt-glass-pill-bg)] text-[var(--text-secondary)]">
                    Lv.{{ active.pGrade || 0 }}
                  </span>
                  <span
                    class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1"
                    :class="
                      active.isVip
                        ? 'bg-[var(--accent)]/14 am-accent-text'
                        : 'bg-[var(--dt-glass-pill-bg)] text-[var(--text-tertiary)]'
                    "
                  >
                    <Icon :icon="iconCrown" class="w-3 h-3" />
                    <span>{{ active.isVip ? t('desktop.account.vipActive') : t('desktop.account.vipInactive') }}</span>
                  </span>
                </div>

                <div class="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[12px] text-[var(--text-secondary)]">
                  <span class="font-mono text-[var(--text-tertiary)]">UID {{ active.userid }}</span>
                  <span>{{ genderLabel(active.gender) }}</span>
                  <span v-if="regionLabel(active)">{{ regionLabel(active) }}</span>
                  <span v-if="active.vipEndTime && active.isVip" class="text-[var(--text-tertiary)]">
                    {{ t('desktop.account.vipValidUntil', { date: active.vipEndTime }) }}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <!-- Clean Borderless Editorial Metric Strip (Hairline Vertical Dividers) -->
          <div
            class="grid grid-cols-[repeat(auto-fit,minmax(168px,1fr))] border-t border-[var(--dt-hairline)] divide-y sm:divide-y-0 sm:divide-x divide-[var(--dt-hairline)] relative z-10"
            data-replay-metrics-grid
          >
            <div class="px-6 py-4">
              <div class="text-[11px] font-medium text-[var(--text-tertiary)]">{{ t('desktop.account.musicAge') }}</div>
              <div class="text-[18px] font-bold tracking-tight text-[var(--text-primary)] mt-1 tabular-nums">
                {{ musicAgeLabel(active.registerTime) }}
              </div>
            </div>
            <div class="px-6 py-4">
              <div class="text-[11px] font-medium text-[var(--text-tertiary)]">{{ t('desktop.account.cloudDuration') }}</div>
              <div class="text-[18px] font-bold tracking-tight text-[var(--text-primary)] mt-1 tabular-nums">
                {{ cloudDurationLabel }}
              </div>
            </div>
            <div class="px-6 py-4">
              <div class="text-[11px] font-medium text-[var(--text-tertiary)]">{{ t('desktop.account.socialStats') }}</div>
              <div class="text-[18px] font-bold tracking-tight text-[var(--text-primary)] mt-1 tabular-nums">
                {{ active.follows ?? 0 }}
                <span class="text-[13px] font-normal text-[var(--text-tertiary)]">/ {{ active.fans ?? 0 }}</span>
              </div>
            </div>
            <div class="px-6 py-4">
              <div class="text-[11px] font-medium text-[var(--text-tertiary)]">{{ t('desktop.account.localPlays') }}</div>
              <div class="text-[18px] font-bold tracking-tight text-[var(--text-primary)] mt-1 tabular-nums">
                {{ stats.totalPlays }}
                <span class="text-[12.5px] font-medium text-[var(--text-secondary)]">· {{ localDurationLabel }}</span>
              </div>
            </div>
          </div>
        </template>

        <!-- Clean Logged-out Apple ID Prompt -->
        <div v-else class="p-6 flex flex-wrap items-center justify-between gap-4 relative z-10">
          <div class="flex items-center gap-4">
            <div class="w-14 h-14 rounded-full bg-[var(--accent)]/12 am-accent-text flex items-center justify-center shrink-0">
              <Icon :icon="iconHeadphones" class="w-6.5 h-6.5" />
            </div>
            <div>
              <div class="text-[16px] font-bold text-[var(--text-primary)]">
                {{ t('desktop.account.overview') }}
              </div>
              <div class="text-[12.5px] text-[var(--text-secondary)] mt-0.5">
                {{ t('desktop.account.notLoggedInHint') }}
              </div>
            </div>
          </div>
          <button
            type="button"
            class="dt-spring-press h-9 px-5 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12.5px] font-semibold cursor-pointer"
            @click="ui.loginModalOpen = true"
          >
            {{ t('desktop.titlebar.login') }}
          </button>
        </div>
      </section>

      <!-- Main Editorial Split: Left Replay Insights & Top 5 | Right VIP Grouped Rows & Multi-Account Vault -->
      <div class="dt-replay-split grid gap-6 items-start">
        <!-- Left Column -->
        <div class="space-y-6 min-w-0">
          <div class="dt-replay-chart min-w-0">
            <ListeningStatsChart />
          </div>

          <section
            v-if="stats.topSongs.length > 0"
            class="rounded-[16px] bg-[var(--dt-glass-card-bg)] border border-[var(--dt-panel-border)] overflow-hidden"
            data-replay-top-tracks
          >
            <div class="px-5 py-4 border-b border-[var(--dt-hairline)] flex items-baseline justify-between gap-2">
              <h2 class="text-[15px] font-bold tracking-tight text-[var(--text-primary)] m-0">
                {{ t('desktop.account.topTracksTitle') }}
              </h2>
              <span v-if="stats.topArtist" class="text-[12px] text-[var(--text-secondary)] truncate">
                {{ t('desktop.account.topArtistLine', { name: stats.topArtist.name, count: stats.topArtist.count }) }}
              </span>
            </div>

            <div class="p-2 divide-y divide-[var(--dt-hairline)]">
              <button
                v-for="(item, idx) in stats.topSongs"
                :key="item.key"
                type="button"
                class="group w-full px-3 py-2.5 rounded-[10px] border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center gap-3 text-left cursor-pointer transition-colors"
                @click="playTopStatSong(item)"
              >
                <span class="w-5 text-center text-[12.5px] font-bold tabular-nums text-[var(--text-tertiary)] shrink-0">
                  {{ idx + 1 }}
                </span>
                <div class="relative w-10 h-10 rounded-[10px] overflow-hidden bg-[var(--bg-subtle)] border border-[var(--dt-hairline)] shrink-0 flex items-center justify-center">
                  <img v-if="item.coverUrl" :src="item.coverUrl" alt="" class="w-full h-full object-cover" />
                  <Icon v-else :icon="iconMusic" class="w-4 h-4 text-[var(--text-tertiary)]" />
                  <span class="absolute inset-0 bg-black/45 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                    <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5" />
                  </span>
                </div>
                <div class="flex-1 min-w-0">
                  <div class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">{{ item.title }}</div>
                  <div class="text-[11.5px] text-[var(--text-secondary)] truncate">{{ item.artist }}</div>
                </div>
                <div class="w-24 hidden sm:block">
                  <div class="h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                    <div
                      class="h-full rounded-full bg-[var(--accent)]"
                      :style="{ width: `${Math.max(12, Math.round((item.count / topSongMaxCount) * 100))}%` }"
                    />
                  </div>
                </div>
                <span class="text-[12px] font-semibold tabular-nums text-[var(--text-secondary)] shrink-0">
                  {{ item.count }}×
                </span>
              </button>
            </div>
          </section>
        </div>

        <!-- Right Column: Apple Inset Grouped VIP List + Multi-Account Vault -->
        <div class="space-y-5 min-w-0">
          <!-- VIP Entitlements — Clean Apple Grouped Inset Rows -->
          <section
            v-if="active && vipMatrix.length > 0"
            class="rounded-[16px] bg-[var(--dt-glass-card-bg)] border border-[var(--dt-panel-border)] overflow-hidden"
            data-replay-vip-list
          >
            <div class="px-5 py-3.5 border-b border-[var(--dt-hairline)]">
              <h2 class="text-[13.5px] font-semibold text-[var(--text-primary)] m-0">
                {{ t('desktop.account.vipMatrix') }}
              </h2>
            </div>

            <div class="divide-y divide-[var(--dt-hairline)]">
              <div
                v-for="tier in vipMatrix"
                :key="tier.id"
                class="px-5 py-3 flex items-center justify-between gap-3"
              >
                <div class="min-w-0">
                  <div class="flex items-center gap-2">
                    <span
                      class="w-2 h-2 rounded-full shrink-0"
                      :class="tier.active ? tier.dotClass : 'bg-[var(--text-tertiary)]/35'"
                    />
                    <span class="text-[13px] font-medium text-[var(--text-primary)] truncate">{{ tier.label }}</span>
                  </div>
                  <div class="text-[11px] text-[var(--text-tertiary)] mt-0.5 pl-4 truncate">
                    {{ tier.endTime ? t('desktop.account.vipValidUntil', { date: tier.endTime }) : '—' }}
                  </div>
                </div>
                <span
                  class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold shrink-0"
                  :class="
                    tier.active
                      ? 'bg-[var(--accent)]/12 am-accent-text'
                      : 'bg-[var(--dt-glass-pill-bg)] text-[var(--text-tertiary)]'
                  "
                >
                  {{ tier.active ? t('desktop.account.vipActive') : t('desktop.account.vipInactive') }}
                </span>
              </div>
            </div>
          </section>

          <!-- Multi-Account Security Vault -->
          <section class="dt-replay-accounts rounded-[16px] bg-[var(--dt-glass-card-bg)] border border-[var(--dt-panel-border)] overflow-hidden">
            <div class="px-5 py-3.5 border-b border-[var(--dt-hairline)] flex items-center justify-between gap-2">
              <div>
                <h2 class="text-[13.5px] font-semibold text-[var(--text-primary)] m-0">
                  {{ t('desktop.account.multiTitle') }}
                </h2>
                <p class="text-[11px] text-[var(--text-tertiary)] mt-0.5 mb-0">
                  {{ t('desktop.account.quickSwitch') }}
                </p>
              </div>
              <button
                type="button"
                class="w-8 h-8 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer disabled:opacity-40 transition-colors"
                :disabled="!active || accounts.refreshing"
                :title="t('desktop.account.refreshProfile')"
                @click="onRefreshProfile"
              >
                <Icon :icon="iconRefresh" class="w-4 h-4" :class="accounts.refreshing ? 'animate-spin' : ''" />
              </button>
            </div>

            <div class="p-2.5 space-y-1.5">
              <div
                v-for="acc in accounts.accounts"
                :key="acc.userid"
                class="p-2.5 rounded-[12px] border flex items-center gap-3 transition-colors"
                :class="
                  acc.userid === accounts.activeUserId
                    ? 'border-[var(--accent)]/38 bg-[var(--dt-selected-row)]'
                    : 'border-transparent hover:bg-[var(--dt-hover-row)]'
                "
              >
                <button
                  type="button"
                  class="flex-1 min-w-0 border-0 bg-transparent p-0 flex items-center gap-3 text-left cursor-pointer"
                  @click="accounts.switchAccount(acc.userid)"
                >
                  <img
                    v-if="acc.avatar"
                    :src="acc.avatar"
                    alt=""
                    class="w-9 h-9 rounded-full object-cover shrink-0 border border-[var(--dt-hairline)]"
                  />
                  <div
                    v-else
                    class="w-9 h-9 rounded-full bg-[var(--bg-subtle)] flex items-center justify-center text-[12.5px] font-bold text-[var(--text-primary)] shrink-0"
                  >
                    {{ acc.nickname?.slice(0, 1) || 'K' }}
                  </div>
                  <div class="flex-1 min-w-0">
                    <div class="flex items-center gap-1.5">
                      <span class="text-[13px] font-semibold text-[var(--text-primary)] truncate">{{ acc.nickname }}</span>
                      <span class="text-[10px] px-1.5 py-0.5 rounded-full bg-[var(--dt-glass-pill-bg)] text-[var(--text-secondary)]">
                        Lv.{{ acc.pGrade || 0 }}
                      </span>
                    </div>
                    <div class="text-[11px] text-[var(--text-tertiary)] truncate mt-0.5">
                      {{
                        acc.isVip && acc.vipEndTime
                          ? t('desktop.account.vipValidUntil', { date: acc.vipEndTime })
                          : `UID ${acc.userid}`
                      }}
                    </div>
                  </div>
                  <Icon
                    v-if="acc.userid === accounts.activeUserId"
                    :icon="iconCheck"
                    class="w-4 h-4 am-accent-text shrink-0"
                  />
                </button>
                <button
                  type="button"
                  class="w-7 h-7 rounded-full border-0 bg-transparent hover:bg-rose-500/15 text-[var(--text-tertiary)] hover:text-rose-500 flex items-center justify-center cursor-pointer shrink-0 transition-colors"
                  :title="t('desktop.account.signOut')"
                  @click.stop="accounts.removeAccount(acc.userid)"
                >
                  <Icon :icon="iconTrash" class="w-3.5 h-3.5" />
                </button>
              </div>

              <div class="pt-1.5 px-1">
                <button
                  type="button"
                  class="w-full h-9 rounded-full border border-[var(--dt-panel-border)] bg-[var(--dt-panel-bg)]/70 hover:bg-[var(--dt-hover-row)] text-[12.5px] font-semibold text-[var(--text-primary)] flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  @click="ui.loginModalOpen = true"
                >
                  <Icon :icon="iconUserPlus" class="w-3.5 h-3.5" />
                  <span>{{ t('desktop.account.addAccount') }}</span>
                </button>
              </div>
            </div>

            <div class="px-5 py-3 border-t border-[var(--dt-hairline)] flex items-start gap-2 text-[11px] text-[var(--text-tertiary)] leading-relaxed">
              <Icon :icon="iconShieldLock" class="w-4 h-4 shrink-0 mt-0.5 text-emerald-500/80" />
              <span>{{ t('desktop.account.vaultHint') }}</span>
            </div>
          </section>
        </div>
      </div>
    </div>
    <LoginDevicesSheet :open="loginDevicesOpen" @close="loginDevicesOpen = false" />
  </div>
</template>

<style scoped>
.dt-replay-split {
  grid-template-columns: 1fr;
}

@container dtstage (min-width: 880px) {
  .dt-replay-split {
    grid-template-columns: minmax(0, 1.75fr) minmax(300px, 1fr);
  }
}
</style>

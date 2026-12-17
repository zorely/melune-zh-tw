<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconHome from '@iconify/icons-tabler/home';
import iconPlaylist from '@iconify/icons-tabler/books';
import iconSearch from '@iconify/icons-tabler/search';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import iconRadio from '@iconify/icons-tabler/radio';
import iconTrophy from '@iconify/icons-tabler/trophy';
import iconClock from '@iconify/icons-tabler/clock';
import iconCloud from '@iconify/icons-tabler/cloud';
import iconFolder from '@iconify/icons-tabler/folder';
import iconPuzzle from '@iconify/icons-tabler/puzzle';
import iconSettings from '@iconify/icons-tabler/settings';
import { useUiStore } from '@/stores/ui';
import { useSettingsStore } from '@/stores/settings';
import { usePlayerStore } from '@/stores/player';
import { visibleCoverUrlFor } from '@/services/playback/localOfflineGuard';
import { useAccountsStore } from '@/stores/accounts';
import { usePlaylistsStore } from '@/stores/playlists';
import { usePluginsStore } from '@/stores/plugins';
import { getPlaylistCacheKey } from '@/services/playback/playlistCoverResolver';
import type { PlaylistSummary } from '@/types/music';
import { useI18n } from '@/i18n';
import { echoSystem } from '@/native/echoSystem';
import MiniPlayerPill from '@/components/MiniPlayerPill.vue';
import AvatarButton from '@/components/AvatarButton.vue';
import PureToneMark from '@/components/PureToneMark.vue';
import PlaylistCover from '@/components/PlaylistCover.vue';
import { useEdgeSwipeBack } from '@/composables/useEdgeSwipeBack';
import { useOpticalGlassLens } from '@/composables/useOpticalGlassLens';

const route = useRoute();
const router = useRouter();
const ui = useUiStore();
const settings = useSettingsStore();
const player = usePlayerStore();
const wallpaperUrl = computed(() =>
  settings.coverWallpaperEnabled
    ? visibleCoverUrlFor(player.currentSong, settings.localOfflineModeEnabled)
    : '',
);
const accounts = useAccountsStore();
const playlistsStore = usePlaylistsStore();
const pluginsStore = usePluginsStore();
const { t } = useI18n();

const mainViewportRef = ref<HTMLElement | null>(null);
const tabbarRef = ref<HTMLElement | null>(null);
const tabDropletRef = ref<HTMLElement | null>(null);
useOpticalGlassLens(tabbarRef, 'capsule');
useOpticalGlassLens(tabDropletRef, 'droplet');
const activeTab = computed(() => String(route.meta?.tab || 'home'));
const transitionName = ref<'ios-push' | 'ios-pop' | 'ios-tab' | 'ios-instant'>('ios-tab');
let suppressNextPopTransition = false;

const { onEdgeTouchStart, onEdgeTouchMove, onEdgeTouchEnd, onEdgeTouchCancel } = useEdgeSwipeBack({
  containerRef: mainViewportRef,
  canGoBack: () => Number(route.meta?.depth ?? 0) > 0 && !ui.nowPlayingOpen,
  onCommitBack: () => {
    suppressNextPopTransition = true;
    router.back();
  },
});

const removeBeforeEach = router.beforeEach((to, from) => {
  if (to.fullPath !== from.fullPath && ui.batchDockActive) {
    ui.setBatchDock(false);
  }
  if (suppressNextPopTransition) {
    suppressNextPopTransition = false;
    transitionName.value = 'ios-instant';
    return;
  }
  const toDepth = Number(to.meta?.depth ?? 0);
  const fromDepth = Number(from.meta?.depth ?? 0);
  if (toDepth > fromDepth) {
    transitionName.value = 'ios-push';
  } else if (toDepth < fromDepth) {
    transitionName.value = 'ios-pop';
  } else {
    transitionName.value = 'ios-tab';
  }
});

onUnmounted(() => {
  removeBeforeEach();
});

const tabs = computed(() => [
  { id: 'home', path: '/home', label: t('nav.home'), icon: iconHome },
  { id: 'library', path: '/library', label: t('nav.library'), icon: iconPlaylist },
  { id: 'search', path: '/search', label: t('nav.search'), icon: iconSearch },
]);

const tabletShortcuts = computed(() => [
  { id: 'daily', path: '/daily', label: t('daily.title'), icon: iconSparkles },
  { id: 'fm', path: '/fm', label: t('home.fmTitle'), icon: iconRadio },
  { id: 'rankings', path: '/rankings', label: t('home.rankingsTitle'), icon: iconTrophy },
  { id: 'recent', path: '/recent', label: t('recent.title'), icon: iconClock },
  { id: 'cloud', path: '/cloud', label: t('nav.cloudDrive'), icon: iconCloud },
]);

const tabletSidebarPlaylists = computed(() => playlistsStore.playlists.slice(0, 8));

function openTabletLocalMusic() {
  echoSystem.haptic('selection');
  if (pluginsStore.isPluginActive('melune-local-music')) {
    pluginsStore.openPlugin('melune-local-music');
    return;
  }
  ui.openAccountSheet('plugins');
}

function openTabletPlaylist(pl: PlaylistSummary) {
  echoSystem.haptic('selection');
  void router.push({
    path: `/playlist/${encodeURIComponent(pl.globalCollectionId || pl.id)}`,
    query: {
      name: pl.name,
      cover: pl.coverUrl,
      count: String(pl.trackCount),
      listId: pl.listId || '',
      favorite: pl.isFavorite ? '1' : '0',
      owner: pl.isOwner === false ? '0' : '1',
      intro: pl.description || '',
      createUserId: pl.createUserId || '',
      createListId: pl.createListId || '',
    },
  });
}

const activeTabIndex = computed(() => {
  const idx = tabs.value.findIndex((tItem) => tItem.id === activeTab.value);
  return idx >= 0 ? idx : 0;
});

function goTab(path: string) {
  echoSystem.haptic('selection');
  if (route.path !== path) void router.push(path);
}

function openAccountSection(section: 'plugins' | 'settings') {
  echoSystem.haptic('selection');
  ui.openAccountSheet(section);
}
</script>

<template>
  <div class="shell-stage">
    <div
      v-if="wallpaperUrl"
      class="shell-cover-wallpaper"
      data-shell-cover-wallpaper
      aria-hidden="true"
      :style="{ backgroundImage: `url(${wallpaperUrl})` }"
    />
    <div class="shell-root" :class="{ 'has-cover-wallpaper': wallpaperUrl }">
      <!-- Tablet / Landscape iPadOS-style Liquid Glass Sidebar (>= 768px) -->
      <aside class="tablet-sidebar am-glass hidden md:flex flex-col" data-tablet-sidebar>
        <div class="pt-[calc(var(--safe-top)+18px)] px-4 pb-4 flex items-center justify-between">
          <div class="flex items-center gap-2.5 min-w-0">
            <PureToneMark :size="30" />
            <span class="text-[19px] font-bold tracking-tight text-[var(--text-primary)] truncate">{{ t('app.name') }}</span>
          </div>
          <AvatarButton />
        </div>

        <nav class="px-3 space-y-1 flex-1 am-scroll pb-4">
          <button
            v-for="tab in tabs"
            :key="tab.id"
            type="button"
            class="w-full h-11 px-3 rounded-2xl flex items-center gap-3 border-0 text-[15px] font-semibold transition-all am-tap"
            :class="
              route.path === tab.path || (activeTab === tab.id && Number(route.meta?.depth ?? 0) === 0)
                ? 'bg-[var(--bg-subtle)] am-accent-text'
                : 'bg-transparent text-[var(--text-primary)]'
            "
            @click="goTab(tab.path)"
          >
            <Icon :icon="tab.icon" class="w-5 h-5 shrink-0" />
            <span class="truncate">{{ tab.label }}</span>
          </button>

          <div class="pt-4 pb-1.5 px-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-tertiary)]">
            {{ t('home.quickAccess') }}
          </div>

          <button
            v-for="item in tabletShortcuts"
            :key="item.id"
            type="button"
            class="w-full h-10 px-3 rounded-2xl flex items-center gap-3 border-0 text-[14px] font-medium transition-all am-tap"
            :class="
              route.path === item.path
                ? 'bg-[var(--bg-subtle)] am-accent-text font-semibold'
                : 'bg-transparent text-[var(--text-secondary)]'
            "
            :data-tablet-nav="item.id"
            @click="goTab(item.path)"
          >
            <Icon :icon="item.icon" class="w-4.5 h-4.5 shrink-0" />
            <span class="truncate">{{ item.label }}</span>
          </button>

          <button
            type="button"
            class="w-full h-10 px-3 rounded-2xl flex items-center gap-3 border-0 text-[14px] font-medium transition-all am-tap"
            :class="
              route.path === '/plugin/melune-local-music'
                ? 'bg-[var(--bg-subtle)] am-accent-text font-semibold'
                : 'bg-transparent text-[var(--text-secondary)]'
            "
            data-tablet-nav="local"
            @click="openTabletLocalMusic"
          >
            <Icon :icon="iconFolder" class="w-4.5 h-4.5 shrink-0" />
            <span class="truncate">{{ t('nav.localMusic') }}</span>
          </button>

          <!-- Tablet iPadOS Direct Playlists Rail -->
          <template v-if="accounts.isLoggedIn && tabletSidebarPlaylists.length">
            <div class="pt-4 pb-1.5 px-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-tertiary)]">
              {{ t('nav.myPlaylists') }}
            </div>
            <button
              v-for="pl in tabletSidebarPlaylists"
              :key="pl.id"
              type="button"
              class="w-full h-9.5 px-2.5 rounded-xl flex items-center gap-2.5 border-0 text-[13.5px] font-medium transition-all am-tap text-left"
              :class="
                route.path.includes(encodeURIComponent(pl.globalCollectionId || pl.id))
                  ? 'bg-[var(--bg-subtle)] am-accent-text font-semibold'
                  : 'bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              "
              data-tablet-sidebar-playlist
              @click="openTabletPlaylist(pl)"
            >
              <span class="w-6.5 h-6.5 rounded-md overflow-hidden bg-[var(--bg-subtle)] shrink-0">
                <PlaylistCover
                  :playlist-key="getPlaylistCacheKey(pl)"
                  :cover-url="pl.coverUrl"
                  :alt="pl.name"
                />
              </span>
              <span class="truncate flex-1">{{ pl.name }}</span>
            </button>
          </template>
        </nav>

        <div class="px-3 pt-2 pb-[calc(var(--safe-bottom)+14px)] am-hairline-t space-y-1">
          <button
            type="button"
            class="w-full h-10 px-3 rounded-2xl flex items-center gap-3 border-0 bg-transparent text-[13.5px] font-medium text-[var(--text-secondary)] am-tap"
            @click="openAccountSection('plugins')"
          >
            <Icon :icon="iconPuzzle" class="w-4.5 h-4.5 shrink-0" />
            <span class="truncate">{{ t('profile.tab.plugins') }}</span>
          </button>
          <button
            type="button"
            class="w-full h-10 px-3 rounded-2xl flex items-center gap-3 border-0 bg-transparent text-[13.5px] font-medium text-[var(--text-secondary)] am-tap"
            @click="openAccountSection('settings')"
          >
            <Icon :icon="iconSettings" class="w-4.5 h-4.5 shrink-0" />
            <span class="truncate">{{ t('profile.tab.settings') }}</span>
          </button>
        </div>
      </aside>

      <!-- Main Viewport with Directional iOS 26 Transitions & Interactive Left-Edge Swipe Back -->
      <main
        ref="mainViewportRef"
        class="flex-1 min-w-0 h-full relative overflow-hidden bg-[var(--bg-canvas)]"
        @touchstart.passive="onEdgeTouchStart"
        @touchmove="onEdgeTouchMove"
        @touchend.passive="onEdgeTouchEnd"
        @touchcancel.passive="onEdgeTouchCancel"
      >
        <router-view v-slot="{ Component, route: currentRoute }">
          <Transition :name="transitionName">
            <KeepAlive include="HomeView,LibraryView,SearchView">
              <component :is="Component" :key="currentRoute.meta?.depth ? currentRoute.fullPath : String(currentRoute.name)" class="page-layer" />
            </KeepAlive>
          </Transition>
        </router-view>

        <!-- Bottom subtle fade mask so scrolled content melts smoothly behind Liquid Glass capsules -->
        <div class="bottom-veil md:hidden pointer-events-none" :class="{ 'is-dock-hidden': ui.batchDockActive }" />

        <!-- Floating iOS 26 Liquid Glass MiniPlayer Pill -->
        <div class="mini-holder" :class="{ 'is-dock-hidden': ui.batchDockActive }">
          <Transition name="am-dock-slide">
            <MiniPlayerPill />
          </Transition>
        </div>

        <!-- Floating iOS 26 Liquid Glass Capsule Tab Bar (< 768px) -->
        <div
          v-if="tabs.length > 1"
          class="tabbar-holder md:hidden"
          :class="{ 'is-dock-hidden': ui.batchDockActive }"
        >
          <nav
            ref="tabbarRef"
            class="lg-tabbar lg-capsule lg-optical-lens"
            :style="{ gridTemplateColumns: `repeat(${tabs.length}, 1fr)` }"
            aria-label="Main Navigation"
          >
            <!-- Animated Sliding Liquid Glass Lens Indicator -->
            <div
              class="lg-tab-indicator"
              :style="{
                width: `calc((100% - 8px) / ${tabs.length})`,
                transform: `translate3d(${activeTabIndex * 100}%, 0, 0)`,
              }"
            >
              <div ref="tabDropletRef" class="lg-tab-indicator-inner lg-optical-droplet" />
            </div>

            <button
              v-for="tab in tabs"
              :key="tab.id"
              type="button"
              class="tab-btn"
              :class="activeTab === tab.id ? 'am-accent-text is-active' : 'text-[var(--text-secondary)]'"
              @click="goTab(tab.path)"
            >
              <Icon :icon="tab.icon" class="w-[22px] h-[22px] transition-transform duration-200" />
              <span class="text-[10px] font-semibold mt-0.5 tracking-tight">{{ tab.label }}</span>
            </button>
          </nav>
        </div>
      </main>
    </div>
  </div>
</template>

<style scoped>
.shell-stage {
  width: 100%;
  height: 100%;
  background: var(--bg-grouped);
  overflow: hidden;
}

.dark .shell-stage {
  background: #000000;
}

.shell-root {
  width: 100%;
  height: 100%;
  display: flex;
  background-color: var(--bg-canvas);
  position: relative;
  z-index: 1;
}

/* Main-interface cover wallpaper material (v2.5): blurred current cover
   behind a translucent shell; pages keep their own surfaces above it. */
.shell-stage {
  position: relative;
}
.shell-cover-wallpaper {
  position: absolute;
  inset: -12%;
  background-size: cover;
  background-position: center;
  filter: blur(72px) saturate(160%) brightness(0.82);
  opacity: 0.55;
  pointer-events: none;
}
.shell-root.has-cover-wallpaper {
  background-color: rgba(255, 255, 255, 0.55);
}
.dark .shell-root.has-cover-wallpaper {
  background-color: rgba(0, 0, 0, 0.45);
}

.page-layer {
  width: 100%;
  height: 100%;
  background-color: var(--bg-canvas);
}

.tablet-sidebar {
  width: calc(240px + var(--safe-left));
  padding-left: var(--safe-left);
  height: 100%;
  flex-shrink: 0;
  border-right: 0.5px solid var(--hairline);
}

.bottom-veil {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: calc(var(--tabbar-height) + var(--safe-bottom) + 114px);
  z-index: 24;
  opacity: var(--lg-refract-veil-opacity, var(--lg-veil-opacity, 0.80));
  background: linear-gradient(
    to top,
    var(--bg-canvas) 0%,
    var(--bg-canvas) 46%,
    transparent 100%
  );
  transition: opacity 280ms ease;
}

.bottom-veil.is-dock-hidden {
  opacity: 0;
}

.mini-holder {
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: calc(var(--tabbar-height) + var(--safe-bottom) + 20px);
  z-index: 35;
  transition:
    transform 380ms var(--spring-ease),
    opacity 220ms ease;
}

.mini-holder.is-dock-hidden {
  transform: translate3d(0, calc(100% + 120px), 0) scale(0.94);
  opacity: 0;
  pointer-events: none;
}

@media (min-width: 768px) {
  .mini-holder {
    left: 24px;
    right: 24px;
    bottom: calc(var(--safe-bottom) + 16px);
    max-width: 780px;
    margin: 0 auto;
  }

  .tabbar-holder,
  .bottom-veil {
    display: none !important;
  }
}

.tabbar-holder {
  position: absolute;
  left: 18px;
  right: 18px;
  bottom: calc(var(--safe-bottom) + 10px);
  z-index: 32;
  display: flex;
  justify-content: center;
  transition:
    transform 380ms var(--spring-ease),
    opacity 220ms ease;
}

.tabbar-holder.is-dock-hidden {
  transform: translate3d(0, calc(100% + 48px), 0) scale(0.95);
  opacity: 0;
  pointer-events: none;
}

.lg-tabbar {
  position: relative;
  width: 100%;
  max-width: 380px;
  height: var(--tabbar-height);
  border-radius: 999px;
  padding: 4px;
  display: grid;
  grid-template-columns: repeat(3, 1fr);
}

.lg-tab-indicator {
  position: absolute;
  z-index: 0;
  top: 4px;
  bottom: 4px;
  left: 4px;
  width: calc((100% - 8px) / 3);
  padding: 1px;
  pointer-events: none;
  transition: transform 360ms var(--spring-pop);
}

.lg-tab-indicator-inner {
  width: 100%;
  height: 100%;
  border-radius: 999px;
  background: var(--lg-active-pill);
  border: 0.5px solid var(--lg-active-pill-border, rgba(255, 255, 255, 0.3));
  box-shadow: var(--lg-active-pill-shadow);
}

.tab-btn {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: 0;
  border-radius: 999px;
  padding: 2px 0;
  transition: color 220ms ease, transform 200ms var(--spring-pop);
}

.tab-btn:active {
  transform: scale(0.91);
}

.tab-btn.is-active svg {
  transform: scale(1.04);
  animation: am-tab-pop 340ms var(--spring-pop);
}

@keyframes am-tab-pop {
  0% {
    transform: scale(0.86);
  }
  55% {
    transform: scale(1.12);
  }
  100% {
    transform: scale(1.04);
  }
}
</style>

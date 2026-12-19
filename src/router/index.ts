import { createMemoryHistory, createRouter, createWebHashHistory } from 'vue-router';
import HomeView from '@/views/HomeView.vue';

const router = createRouter({
  history: typeof window !== 'undefined' ? createWebHashHistory() : createMemoryHistory(),
  routes: [
    {
      path: '/',
      redirect: '/home',
    },
    {
      path: '/home',
      name: 'home',
      component: HomeView,
      meta: { tab: 'home', depth: 0, title: 'Home' },
    },
    {
      path: '/library',
      name: 'library',
      component: () => import('@/views/LibraryView.vue'),
      meta: { tab: 'library', depth: 0, title: 'Library' },
    },
    {
      path: '/search',
      name: 'search',
      component: () => import('@/views/SearchView.vue'),
      meta: { tab: 'search', depth: 0, title: 'Search' },
    },
    {
      path: '/playlist/:id',
      name: 'playlist',
      component: () => import('@/views/PlaylistDetailView.vue'),
      meta: { tab: 'library', depth: 1, title: 'Playlist' },
    },
    {
      path: '/daily',
      name: 'daily',
      component: () => import('@/views/DailyRecommendView.vue'),
      meta: { tab: 'home', depth: 1, title: 'Daily' },
    },
    {
      path: '/fm',
      name: 'fm',
      component: () => import('@/views/PersonalFmView.vue'),
      meta: { tab: 'home', depth: 1, title: 'PersonalFm' },
    },
    {
      path: '/rankings',
      name: 'rankings',
      component: () => import('@/views/RankingsView.vue'),
      meta: { tab: 'home', depth: 1, title: 'Rankings' },
    },
    {
      path: '/rank/:id',
      name: 'rank-detail',
      component: () => import('@/views/RankDetailView.vue'),
      meta: { tab: 'home', depth: 2, title: 'Rank' },
    },
    {
      path: '/new-songs',
      name: 'new-songs',
      component: () => import('@/views/NewSongsView.vue'),
      meta: { tab: 'home', depth: 1, title: 'NewSongs' },
    },
    {
      path: '/recent',
      name: 'recent',
      component: () => import('@/views/RecentPlaysView.vue'),
      meta: { tab: 'library', depth: 1, title: 'Recent' },
    },
    {
      path: '/cloud',
      name: 'cloud',
      component: () => import('@/views/CloudView.vue'),
      meta: { tab: 'library', depth: 1, title: 'Cloud' },
    },
    {
      path: '/artist/:id',
      name: 'artist',
      component: () => import('@/views/ArtistDetailView.vue'),
      meta: { tab: 'search', depth: 1, title: 'Artist' },
    },
    {
      path: '/album/:id',
      name: 'album',
      component: () => import('@/views/AlbumDetailView.vue'),
      meta: { tab: 'search', depth: 2, title: 'Album' },
    },
    {
      path: '/local-music',
      name: 'local-music',
      component: () => import('@/views/LocalMusicView.vue'),
      meta: { tab: 'library', depth: 1, title: 'LocalMusic' },
    },
    {
      path: '/plugin/:id',
      name: 'plugin-page',
      component: () => import('@/views/PluginPageView.vue'),
      meta: { tab: 'library', depth: 1, title: 'Plugin' },
    },
    {
      path: '/desktop/replay',
      name: 'desktop-replay',
      component: () => import('@/desktop/views/DesktopReplayView.vue'),
      meta: { tab: 'library', depth: 0, title: 'Replay' },
    },
    {
      path: '/desktop/plugins',
      name: 'desktop-plugins',
      component: () => import('@/desktop/views/DesktopPluginsView.vue'),
      meta: { tab: 'library', depth: 0, title: 'Plugins' },
    },
    {
      path: '/desktop/settings',
      name: 'desktop-settings',
      component: () => import('@/desktop/views/DesktopSettingsView.vue'),
      meta: { tab: 'library', depth: 0, title: 'Settings' },
    },
    {
      path: '/desktop/cloud',
      name: 'desktop-cloud',
      component: () => import('@/desktop/views/DesktopCloudView.vue'),
      meta: { tab: 'library', depth: 0, title: 'Cloud' },
    },
    {
      path: '/desktop/local',
      name: 'desktop-local',
      component: () => import('@/desktop/views/DesktopLocalMusicView.vue'),
      meta: { tab: 'library', depth: 0, title: 'LocalMusic' },
    },
    {
      path: '/desktop/downloads',
      name: 'desktop-downloads',
      component: () => import('@/desktop/views/DesktopDownloadsView.vue'),
      meta: { tab: 'library', depth: 0, title: 'Downloads' },
    },
    {
      path: '/desktop/similar',
      name: 'desktop-similar',
      component: () => import('@/desktop/views/DesktopSimilarView.vue'),
      meta: { tab: 'home', depth: 1, title: 'Similar' },
    },
    {
      path: '/desktop/connect',
      name: 'desktop-connect',
      component: () => import('@/desktop/views/DesktopConnectView.vue'),
      meta: { tab: 'library', depth: 0, title: 'Connect' },
    },
    {
      path: '/connect',
      name: 'mobile-connect',
      component: () => import('@/views/MeluneConnectView.vue'),
      meta: { tab: 'library', depth: 1, title: 'Connect' },
    },
  ],
});

export default router;

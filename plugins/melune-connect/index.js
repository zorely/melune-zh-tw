'use strict';

module.exports = defineMelunePlugin({
  async setup(ctx) {
    let lastNotice = '';
    let busy = false;

    const getStatus = () => {
      try {
        return ctx.connect ? ctx.connect.getStatus() : null;
      } catch (_e) {
        return null;
      }
    };

    if (typeof ctx.registerDeviceConnect === 'function') {
      ctx.registerDeviceConnect({
        openWorkbench() {
          if (ctx.connect) ctx.connect.openWorkbench();
        },
        getBadge() {
          const st = getStatus();
          if (!st) return null;
          if (st.connectedCount > 0) {
            return { text: `${st.connectedCount} 台在线`, tone: 'success' };
          }
          if (st.activeRemoteName) {
            return { text: '已连接', tone: 'success' };
          }
          if (st.running) {
            return { text: '待机就绪', tone: 'accent' };
          }
          return null;
        },
      });
    }

    if (ctx.connect && typeof ctx.connect.activate === 'function') {
      await ctx.connect.activate().catch(() => {});
    }

    ctx.registerPanel({
      getBadge() {
        const st = getStatus();
        if (!st) return null;
        if (st.connectedCount > 0 || st.activeRemoteName) {
          return { text: '已互联', tone: 'success' };
        }
        return st.running ? { text: '就绪', tone: 'accent' } : null;
      },
      render() {
        const st = getStatus() || {
          running: false,
          hostIp: '127.0.0.1',
          port: 43828,
          pin: '',
          connectedCount: 0,
          discoveredCount: 0,
          activeRemoteName: '',
          webdavEnabled: false,
          lastSyncSummary: '',
        };
        const isDesktop = Boolean(ctx.env && ctx.env.isDesktop);
        const sections = [
          {
            blocks: [
              {
                type: 'hero-banner',
                title: '弥音接力 · MELUNE Connect',
                subtitle: isDesktop
                  ? `局域网主机 ${st.hostIp}:${st.port} · 配对码 ${st.pin || '------'}`
                  : st.activeRemoteName
                    ? `已连接「${st.activeRemoteName}」· 精准接力与电脑无损 NAS 曲库`
                    : '同 Wi-Fi 扫码秒连电脑，支持毫秒接力与无损 NAS 曲库直连',
                badge: st.connectedCount > 0 || st.activeRemoteName ? '在线互联' : '已启用',
                tone: 'indigo',
                primaryAction: {
                  label: '打开多端接力工作台',
                  action: 'open-workbench',
                },
                secondaryAction: !isDesktop
                  ? {
                      label: '扫一扫连接电脑',
                      action: 'scan-qr',
                      loading: busy,
                    }
                  : {
                      label: '立即 WebDAV 同步',
                      action: 'sync-webdav',
                      loading: busy,
                    },
              },
            ],
          },
          {
            title: '实时互联状态',
            blocks: [
              {
                type: 'kv-grid',
                columns: 2,
                items: [
                  {
                    label: isDesktop ? '已连移动设备' : '已连电脑',
                    value: isDesktop ? `${st.connectedCount} 台` : st.activeRemoteName || '未连接',
                    accent: Boolean(st.connectedCount > 0 || st.activeRemoteName),
                  },
                  {
                    label: 'WebDAV 跨网同步',
                    value: st.webdavEnabled ? '已开启' : '未开启',
                  },
                ],
              },
              ...(lastNotice
                ? [
                    {
                      type: 'notice',
                      tone: 'info',
                      text: lastNotice,
                    },
                  ]
                : []),
              {
                type: 'button-row',
                buttons: [
                  {
                    id: 'btn-webdav',
                    label: '双向同步全部档案',
                    action: 'sync-webdav',
                    variant: 'primary',
                    loading: busy,
                  },
                  ...(!isDesktop
                    ? [
                        {
                          id: 'btn-lan-stats',
                          label: '局域网推档案到电脑',
                          action: 'sync-lan-stats',
                          variant: 'secondary',
                          loading: busy,
                        },
                      ]
                    : []),
                ],
              },
            ],
          },
        ];

        return {
          displayMode: isDesktop ? 'page' : 'sheet',
          subtitle: '零后端局域网精准接力 · PC 无损音乐 NAS · WebDAV 云同步',
          sections,
        };
      },
      async onAction(action) {
        if (action === 'open-workbench') {
          ctx.connect && ctx.connect.openWorkbench();
          return;
        }
        if (action === 'scan-qr' && ctx.connect) {
          busy = true;
          ctx.ui.refreshPanel();
          try {
            const qr = await ctx.connect.scanQrCode();
            if (!qr.cancelled && qr.content) {
              lastNotice = '已获取二维码，正在前往接力工作台完成配对…';
              ctx.connect.openWorkbench();
            }
          } finally {
            busy = false;
            ctx.ui.refreshPanel();
          }
          return;
        }
        if (action === 'sync-webdav' && ctx.connect) {
          busy = true;
          ctx.ui.refreshPanel();
          try {
            const res = await ctx.connect.syncWebDavFullNow();
            lastNotice = res.message || (res.ok ? '同步完成' : '同步失败');
            ctx.ui.toast(lastNotice);
          } finally {
            busy = false;
            ctx.ui.refreshPanel();
          }
          return;
        }
        if (action === 'sync-lan-stats' && ctx.connect) {
          busy = true;
          ctx.ui.refreshPanel();
          try {
            const res = await ctx.connect.syncLanStatsNow();
            lastNotice = res.message || (res.ok ? '同步完成' : '同步失败');
            ctx.ui.toast(lastNotice);
          } finally {
            busy = false;
            ctx.ui.refreshPanel();
          }
        }
      },
    });
  },
  async teardown() {
    // Host pluginRuntime automatically calls deactivateConnect() when the last device.connect plugin unloads.
  },
});

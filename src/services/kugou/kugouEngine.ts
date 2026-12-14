import '@/polyfills/setupGlobals';
import { Buffer } from 'buffer';
import CryptoJS from 'crypto-js';
import { nativeHttpRequest } from '@/native/echoHttp';
import { echoSystem } from '@/native/echoSystem';
import { extractUrlsFromPayload } from '@/services/playback/trackUtils';
import type {
  AccountProfile,
  AlbumDetail,
  AlbumSummary,
  ArtistBioSection,
  ArtistDetail,
  ArtistSummary,
  CloudSongItem,
  CommentClassifyTag,
  CommentHotwordTag,
  HotSearchItem,
  HotSearchTab,
  MvStreamOption,
  MvVideoInfo,
  PlaylistImportTaskResult,
  PlaylistSummary,
  Song,
  SongArtistRef,
  SongClimaxRange,
  SongComment,
  SongCommentsPage,
  SongEnrichedMeta,
  SongQualitySpec,
} from '@/types/music';

// Static lazy registry of ONLY the ~38 KuGouMusicApi modules needed by EchoMusic Mobile
type KugouModuleFn = (params: Record<string, unknown>, useAxios: (cfg: Record<string, unknown>) => Promise<KugouApiResponse>) => Promise<KugouApiResponse>;

export interface KugouApiResponse {
  status: number;
  body: Record<string, any>;
  cookie?: string[];
  headers?: Record<string, string>;
}

export interface DeviceIdentity {
  guid: string;
  mid: string;
  dfid: string;
  webglHash: string;
  mac: string;
  dev: string;
}

export interface VerificationChallenge {
  eventId: string;
  ssaCode?: string;
}

type VerificationHandler = (challenge: VerificationChallenge) => Promise<boolean>;

const SONG_EFFECT_CACHE_TTL_MS = 5 * 60 * 1000;
const songEffectStreamCache = new Map<string, { url: string; cachedAt: number }>();

export interface SpatialEffectItem {
  id: string;
  name: string;
  creator: string;
  userCount: number;
  irsUrl: string;
  irsUrls: string[];
  iconUrl?: string;
  intro?: string;
  tags?: string[];
  source: 'artist' | 'headphone' | 'market';
}

export interface HeadphoneBrandItem {
  brandId: number;
  brand: string;
  modelCount: number;
  logo: string;
}

export interface HeadphoneModelItem {
  modelId: number;
  brandName: string;
  model: string;
  modelIcon: string;
  effect: SpatialEffectItem | null;
}

export interface AudioMatchResult {
  title: string;
  artist: string;
  album: string;
  albumId: string;
  hash: string;
  hash128: string;
  hash320: string;
  mixSongId: number;
  coverUrl: string;
  durationMs: number;
  dist: number;
}

export type PersonalFmMode = 'normal' | 'small' | 'peak' | 'radio';
export type PersonalFmPoolId = 0 | 1 | 2;

export interface FmStationItem {
  fmid: string;
  fmtype: number;
  name: string;
  category: string;
  coverUrl?: string;
}

export interface RankChartPreviewSong {
  title: string;
  artist: string;
  coverUrl?: string;
}

export interface CloudTrackMatchResult {
  albumAudioId: number;
  audioId: number;
  hashStd: string;
  authorName: string;
  audioName: string;
  suffixAudioName: string;
}

export interface CloudUploadProgressEvent {
  stage: 'auth' | 'matching' | 'initiating' | 'uploading' | 'completing' | 'committing' | 'instant';
  percent: number;
  uploadedBytes: number;
  totalBytes: number;
  part?: number;
  totalParts?: number;
  speedBytesPerSec?: number;
}

export interface CloudUploadTrackInput {
  fileMd5: string;
  fileSizeBytes: number;
  ext: string;
  fileName: string;
  title?: string;
  artist?: string;
  durationMs?: number;
  bitrateCode?: number;
  listVer?: number;
  autoMatch?: boolean;
  manualMatch?: {
    hashStd?: string;
    audioId?: number;
    albumAudioId?: number;
    authorName?: string;
    trackName?: string;
  };
  readSliceBase64: (offset: number, length: number) => Promise<{ base64: string; bytesRead: number }>;
}

export interface CloudUploadTrackResult {
  ok: boolean;
  instantUpload: boolean;
  matched: boolean;
  bssHash: string;
  hashStd: string;
  albumAudioId: number;
  audioId: number;
  message: string;
}

export interface RankChartSummary {
  rankId: number;
  name: string;
  intro: string;
  zone: string;
  updateFrequency: string;
  coverUrl: string;
  previewSongs: RankChartPreviewSong[];
}

const STANDARD_ANDROID_APPID = 1005;
const STANDARD_ANDROID_CLIENTVER = 11430;
const STANDARD_SIGN_KEY_SALT = '57ae12eb6890223e355ccfcb74edf70d';
const STANDARD_SIGNATURE_SALT = 'OIlwieks28dk2k092lksi2UIkp';

function signStandardKey(hash: unknown, mid: unknown, userid: unknown, appid: number): string {
  return CryptoJS.MD5(
    `${String(hash || '')}${STANDARD_SIGN_KEY_SALT}${appid}${String(mid || '')}${String(userid || 0)}`,
  ).toString();
}

function signStandardAndroidParams(params: Record<string, unknown>, data = ''): string {
  const joined = Object.keys(params)
    .sort()
    .map((key) => {
      const val = params[key];
      return `${key}=${typeof val === 'object' ? JSON.stringify(val) : String(val)}`;
    })
    .join('');
  return CryptoJS.MD5(`${STANDARD_SIGNATURE_SALT}${joined}${data}${STANDARD_SIGNATURE_SALT}`).toString();
}

const DEVICE_STORAGE_KEY = 'kugou.device.identity.v1';
const STANDARD_DEVICE_STORAGE_KEY = 'kugou.device.std.v1';

const moduleLoaders: Record<string, () => Promise<{ default?: KugouModuleFn } | KugouModuleFn>> = {
  '/register/dev': () => import('@kugou/module/register_dev.js'),
  '/register/dev/standard': async () => ({
    default: async (params, useAxios) => {
      const cryptoMod = (await import('@kugou/util/crypto.js')) as Record<string, any>;
      const cryptoUtil = cryptoMod.default || cryptoMod;
      const cookie = ((params?.cookie as Record<string, string>) || {}) as Record<string, string>;
      const guid = String(params?.guid || cookie.KUGOU_API_GUID || randomHex(32));
      const mid = String(params?.mid || cookie.KUGOU_API_MID || randomHex(32));
      const dataMap = {
        availableRamSize: 4983533568,
        availableRomSize: 48114719,
        availableSDSize: 48114717,
        basebandVer: '',
        batteryLevel: 100,
        batteryStatus: 3,
        brand: 'Redmi',
        buildSerial: 'unknown',
        device: 'marble',
        imei: guid,
        imsi: '',
        manufacturer: 'Xiaomi',
        uuid: guid,
        accelerometer: false,
        accelerometerValue: '',
        gravity: false,
        gravityValue: '',
        gyroscope: false,
        gyroscopeValue: '',
        light: false,
        lightValue: '',
        magnetic: false,
        magneticValue: '',
        orientation: false,
        orientationValue: '',
        pressure: false,
        pressureValue: '',
        step_counter: false,
        step_counterValue: '',
        temperature: false,
        temperatureValue: '',
      };
      const aesEncrypt = cryptoUtil.playlistAesEncrypt(dataMap);
      const forgeMod = await import('node-forge');
      const forge = forgeMod.default ?? forgeMod;
      const pPayloadBytes = Buffer.from(JSON.stringify({ aes: aesEncrypt.key, uid: 0, token: '' }), 'utf8');
      let pBinary = '';
      for (let i = 0; i < pPayloadBytes.length; i += 1) {
        pBinary += String.fromCharCode(pPayloadBytes[i]);
      }
      const stdRsaPubKey = forge.pki.publicKeyFromPem(String(cryptoUtil.publicRasKey || ''));
      const p = forge.util.bytesToHex(stdRsaPubKey.encrypt(pBinary, 'RSAES-PKCS1-V1_5'));
      const clienttime = Math.floor(Date.now() / 1000);
      const reqParams: Record<string, unknown> = {
        dfid: '-',
        mid,
        uuid: '-',
        appid: STANDARD_ANDROID_APPID,
        clientver: STANDARD_ANDROID_CLIENTVER,
        clienttime,
        part: 1,
        platid: 1,
        p,
      };
      reqParams.signature = signStandardAndroidParams(reqParams, aesEncrypt.str);

      const res = await useAxios({
        baseURL: 'https://userservice.kugou.com',
        url: '/risk/v3/r_register_dev',
        method: 'POST',
        data: aesEncrypt.str,
        params: reqParams,
        encryptType: 'android',
        notSign: true,
        notSignature: true,
        clearDefaultParams: true,
        cookie: { ...cookie, KUGOU_API_GUID: guid, KUGOU_API_MID: mid, dfid: '-' },
        responseType: 'arraybuffer',
      });
      const rawBuf = res.body as any;
      const b64 =
        typeof rawBuf === 'string'
          ? rawBuf
          : rawBuf instanceof ArrayBuffer
            ? Buffer.from(new Uint8Array(rawBuf)).toString('base64')
            : ArrayBuffer.isView(rawBuf)
              ? Buffer.from(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength).toString('base64')
              : rawBuf && typeof rawBuf.toString === 'function'
                ? String(rawBuf.toString('base64'))
                : '';
      if (b64) {
        res.body = cryptoUtil.playlistAesDecrypt({ str: b64, key: aesEncrypt.key });
      }
      return res;
    },
  }),
  '/captcha/sent': () => import('@kugou/module/captcha_sent.js'),
  '/login/cellphone': () => import('@kugou/module/login_cellphone.js'),
  '/login': () => import('@kugou/module/login.js'),
  '/login/token': () => import('@kugou/module/login_token.js'),
  '/login/qr/key': () => import('@kugou/module/login_qr_key.js'),
  '/login/qr/create': () => import('@kugou/module/login_qr_create.js'),
  '/login/qr/check': () => import('@kugou/module/login_qr_check.js'),
  '/login/wx/create': () => import('@kugou/module/login_wx_create.js'),
  '/login/wx/check': () => import('@kugou/module/login_wx_check.js'),
  '/login/openplat': () => import('@kugou/module/login_openplat.js'),
  '/login/device': async () => ({
    default: async (params, useAxios) => {
      const utilMod = (await import('@kugou/util/index.js')) as Record<string, any>;
      const util = utilMod.default || utilMod;
      const clienttime_ms = Date.now();
      const cookie = (params?.cookie as Record<string, unknown>) || {};
      const token = String(params?.token || cookie.token || '');
      const userid = Number(params?.userid || cookie.userid || 0) || 0;
      const encrypt = util.cryptoAesEncrypt({ token });
      const dataMap = {
        plat: 1,
        userid,
        clienttime_ms,
        pk: util.cryptoRSAEncrypt({ clienttime_ms, key: encrypt.key }).toUpperCase(),
        params: encrypt.str,
      };
      return useAxios({
        baseURL: 'https://userinfoservice.kugou.com',
        url: '/v2/get_dev',
        encryptType: 'android',
        method: 'POST',
        data: dataMap,
        cookie,
      });
    },
  }),
  '/login/device/kick': async () => ({
    default: async (params, useAxios) => {
      const utilMod = (await import('@kugou/util/index.js')) as Record<string, any>;
      const util = utilMod.default || utilMod;
      const cookie = (params?.cookie as Record<string, unknown>) || {};
      const rawToken = String(params?.token || cookie.token || '');
      const userid = Number(params?.userid || cookie.userid || 0) || 0;
      const mid = String(cookie.KUGOU_API_MID || params?.mid || '');
      const dfid = String(params?.dfid || cookie.dfid || '-');
      const uuid = String(params?.uuid || cookie.uuid || '-');

      // Pure-JS RSA_NO_PADDING via node-forge (safe on Android WebView & Desktop, zero Node crypto dep)
      const encrypted = util.cryptoRSAEncrypt(`moc.uoguk.59::${rawToken}`, util.publicLiteRasKey).toUpperCase();
      const token = `h5${encrypted}`;

      const effAppid = util.appid;
      const effClientver = util.clientver;
      const clienttime = Date.now();
      const dataMap = {
        appid: effAppid,
        clientver: effClientver,
        clienttime,
        mid,
        uuid,
        dfid,
        plat: 1,
        userid,
        token,
        srcappid: util.srcappid,
        t_mid: params?.t_mid || mid,
        t: params?.t ?? '',
        t_appid: params?.t_appid ?? effAppid,
        t_clientver: params?.t_clientver ?? effClientver,
      };

      const signature = util.signatureWebParams(dataMap);
      return useAxios({
        url: '/loginservice/v1/dev_logout',
        method: 'GET',
        params: { ...dataMap, signature },
        cookie,
        clearDefaultParams: true,
        notSignature: true,
        headers: { Host: 'gateway.kugou.com' },
      });
    },
  }),
  '/user/detail': () => import('@kugou/module/user_detail.js'),
  '/user/vip/detail': () => import('@kugou/module/user_vip_detail.js'),
  '/user/batch/union/vipinfo': () => import('@kugou/module/user_batch_union_vipinfo.js'),
  '/v2/batch_union_vipinfo': () => import('@kugou/module/user_batch_union_vipinfo.js'),
  '/user/verify': () => import('@kugou/module/user_verify.js'),
  '/youth/day/vip': () => import('@kugou/module/youth_day_vip.js'),
  '/youth/day/vip/upgrade': () => import('@kugou/module/youth_day_vip_upgrade.js'),
  '/youth/vip': () => import('@kugou/module/youth_vip.js'),
  '/user/listen/report': () => import('@kugou/module/user_listen_report.js'),
  '/playhistory/upload': () => import('@kugou/module/playhistory_upload.js'),
  '/user/listen': () => import('@kugou/module/user_listen.js'),
  '/user/grade/info': () => import('@kugou/module/user_grade_info.js'),
  '/youth/listen/song': () => import('@kugou/module/youth_listen_song.js'),
  '/youth/month/vip/record': async () => ({
    default: (params: Record<string, unknown>, useAxios: (cfg: Record<string, unknown>) => Promise<KugouApiResponse>) => {
      const reqParams: Record<string, unknown> = {
        latest_limit: Number(params?.latest_limit) || 100,
      };
      if (typeof params?.month === 'string' && /^\d{4}-\d{2}$/.test(params.month.trim())) {
        reqParams.month = params.month.trim();
      }
      return useAxios({
        url: '/youth/v1/activity/get_month_vip_record',
        encryptType: 'android',
        params: reqParams,
        method: 'get',
        cookie: (params?.cookie as Record<string, unknown>) || {},
      });
    },
  }),
  '/youth/union/vip': () => import('@kugou/module/youth_union_vip.js'),
  '/everyday/recommend': () => import('@kugou/module/everyday_recommend.js'),
  '/personal/fm': () => import('@kugou/module/personal_fm.js'),
  '/search': () => import('@kugou/module/search.js'),
  '/search/hot': () => import('@kugou/module/search_hot.js'),
  '/search/suggest': () => import('@kugou/module/search_suggest.js'),
  '/user/playlist': async () => ({
    default: (params, useAxios) => {
      const cookie = (params?.cookie as Record<string, unknown>) || {};
      const useridStr = String(cookie.userid || params?.userid || '0').trim() || '0';
      const useridNum = Number(useridStr) || 0;
      const token = String(cookie.token || params?.token || '');
      const dataMap = {
        userid: useridStr,
        token,
        total_ver: 979,
        type: Number(params?.type ?? 2) || 2,
        page: Math.max(1, Number(params?.page || 1) || 1),
        pagesize: Math.max(1, Number(params?.pagesize || 30) || 30),
      };
      return useAxios({
        url: '/v7/get_all_list',
        encryptType: 'android',
        method: 'post',
        data: dataMap,
        params: { plat: 1, userid: useridNum, token },
        cookie,
        headers: { 'x-router': 'cloudlist.service.kugou.com' },
      });
    },
  }),
  '/playlist/detail': () => import('@kugou/module/playlist_detail.js'),
  '/playlist/add': async () => ({
    default: (params, useAxios) => {
      const cookie = (params?.cookie as Record<string, unknown>) || {};
      const userid = Number(params?.userid || cookie.userid || 0) || 0;
      const token = String(params?.token || cookie.token || '');
      const clienttime = Math.floor(Date.now() / 1000);
      const ptype = Number(params?.type || 0) || 0;
      const dataMap = {
        userid,
        token,
        total_ver: 0,
        name: String(params?.name || ''),
        type: ptype,
        source: params?.source === 0 ? 0 : Number(params?.source || 1) || 1,
        is_pri: ptype === 0 ? Number(params?.is_pri || 0) || 0 : 0,
        list_create_userid: Number(params?.list_create_userid || 0) || 0,
        list_create_listid: Number(params?.list_create_listid || 0) || 0,
        list_create_gid: String(params?.list_create_gid || ''),
        from_shupinmv: 0,
      };
      return useAxios({
        url: '/cloudlist.service/v5/add_list',
        data: dataMap,
        params: ptype === 0 ? { last_time: clienttime, last_area: 'gztx', userid, token } : {},
        method: 'post',
        encryptType: 'android',
        cookie,
      });
    },
  }),
  '/playlist/del': async () => {
    const mod = (await import('@kugou/module/playlist_del.js')) as { default?: KugouModuleFn } | KugouModuleFn;
    const rawFn = (typeof mod === 'function' ? mod : mod.default) as KugouModuleFn;
    return {
      default: (params, useAxios) =>
        rawFn(params, async (cfg) => {
          const res = await useAxios(cfg);
          // axiosShim returns an ArrayBuffer for responseType:'arraybuffer', whereas playlist_del.js
          // expects a Node Buffer supporting .toString('base64') before AES decryption.
          if (res?.body instanceof ArrayBuffer) {
            res.body = Buffer.from(new Uint8Array(res.body)) as any;
          } else if (ArrayBuffer.isView(res?.body) && !Buffer.isBuffer(res?.body)) {
            const view = res.body as ArrayBufferView;
            res.body = Buffer.from(view.buffer, view.byteOffset, view.byteLength) as any;
          }
          return res;
        }),
    };
  },
  '/playlist/update': () => import('@kugou/module/playlist_update.js'),
  '/playlist/track/all/new': () => import('@kugou/module/playlist_track_all_new.js'),
  '/playlist/track/all': () => import('@kugou/module/playlist_track_all.js'),
  '/playlist/tracks/add': () => import('@kugou/module/playlist_tracks_add.js'),
  '/playlist/tracks/del': () => import('@kugou/module/playlist_tracks_del.js'),
  '/user/history': () => import('@kugou/module/user_history.js'),
  '/privilege/lite': () => import('@kugou/module/privilege_lite.js'),
  '/song/url': () => import('@kugou/module/song_url.js'),
  '/song/url/new': async () => ({
    default: async (params, useAxios) => {
      const utilMod = (await import('@kugou/util/index.js')) as Record<string, any>;
      const util = utilMod.default || utilMod;
      const cookie = (params?.cookie as Record<string, unknown>) || {};
      const effAppid = util.appid;
      const vip_token = String(params?.vip_token || cookie.vip_token || '');
      const token = String(params?.token || cookie.token || '');
      const clienttime_ms = Date.now();
      const userid = Number(params?.userid || cookie.userid || '0') || 0;
      const dfid = String(params?.dfid || cookie.dfid || util.randomString(24));
      const rawVipType = Number(cookie.vip_type || params?.vipType || 0) || 0;
      const vip_type = rawVipType > 0 ? rawVipType : vip_token ? 6 : 0;

      const dataMap = {
        area_code: '1',
        behavior: 'play',
        qualities: ['128', '320', 'flac', 'high', 'multitrack', 'viper_atmos', 'viper_tape', 'viper_clear', 'super'],
        resource: {
          album_audio_id: params.album_audio_id,
          collect_list_id: '3',
          collect_time: clienttime_ms,
          hash: params.hash,
          id: 0,
          page_id: 1,
          type: 'audio',
        },
        token,
        tracker_param: {
          all_m: 1,
          auth: '',
          is_free_part: params?.free_part ? 1 : 0,
          key: util.cryptoMd5(`${params.hash}185672dd44712f60bb1736df5a377e82${effAppid}${cookie.KUGOU_API_MID || ''}${userid}`),
          module_id: 0,
          need_climax: 1,
          need_xcdn: 1,
          open_time: '',
          pid: '411',
          pidversion: '3001',
          priv_vip_type: '6',
          viptoken: vip_token,
        },
        userid: `${userid}`,
        vip: vip_type,
      };

      return useAxios({
        baseURL: 'https://gateway.kugou.com',
        url: '/v6/priv_url',
        method: 'POST',
        data: dataMap,
        encryptType: 'android',
        headers: { 'x-router': 'tracker.kugou.com' },
        cookie: Object.assign({}, { dfid }, cookie),
      });
    },
  }),
  '/song/url/magic': async () => ({
    default: (params, useAxios) => {
      const magicSet = new Set(['piano', 'acappella', 'subwoofer', 'ancient', 'dj', 'surnay']);
      const rawQuality = String(params.quality || '');
      const quality = magicSet.has(rawQuality) ? `magic_${rawQuality}` : params.quality || 128;
      const cookie = ((params?.cookie as Record<string, string>) || {}) as Record<string, string>;
      const dfid = String(params._stdDfid || (cookie.dfid && cookie.dfid !== '-' ? cookie.dfid : randomHex(24)));
      const mid = String(params._stdMid || cookie.KUGOU_API_MID || cookie.mid || '');
      const clienttime = Math.floor(Date.now() / 1000);

      // Standard Android appid=1005 anonymous request (NEVER mix lite appid=3116 token/userid -> avoids SSA risk challenge)
      const dataMap: Record<string, unknown> = {
        dfid,
        mid,
        uuid: '-',
        appid: STANDARD_ANDROID_APPID,
        clientver: STANDARD_ANDROID_CLIENTVER,
        clienttime,
        album_id: Number(params.album_id ?? 0),
        area_code: 1,
        hash: String(params?.hash || '').toLowerCase(),
        ssa_flag: 'is_fromtrack',
        version: STANDARD_ANDROID_CLIENTVER,
        page_id: 151369488,
        quality,
        album_audio_id: Number(params.album_audio_id ?? 0),
        behavior: 'play',
        pid: 2,
        cmd: 26,
        pidversion: 3001,
        IsFreePart: params?.free_part ? 1 : 0,
        ppage_id: '463467626,350369493,788954147',
        cdnBackup: 1,
        module: '',
      };
      dataMap.key = signStandardKey(dataMap.hash, mid, 0, STANDARD_ANDROID_APPID);
      dataMap.signature = signStandardAndroidParams(dataMap);

      return useAxios({
        url: '/v5/url',
        method: 'GET',
        params: dataMap,
        encryptType: 'android',
        headers: { 'x-router': 'trackercdn.kugou.com' },
        encryptKey: false,
        notSign: true,
        notSignature: true,
        clearDefaultParams: true,
        cookie: { KUGOU_API_MID: mid, dfid },
      });
    },
  }),
  '/search/lyric': () => import('@kugou/module/search_lyric.js'),
  '/lyric': () => import('@kugou/module/lyric.js'),
  '/comment/music': () => import('@kugou/module/comment_music.js'),
  '/comment/music/hot': async () => ({
    default: (params, useAxios) =>
      useAxios({
        url: '/mcomment/r/v1/rank/topliked',
        encryptType: 'android',
        method: 'POST',
        params: {
          ver: 6,
          mixsongid: params.mixsongid,
          need_show_image: 1,
          p: params.page || 1,
          pagesize: params.pagesize || 25,
          extdata: '0',
          code: 'fc4be23b4e972707f36b8a828a93ba8a',
        },
        cookie: (params?.cookie as Record<string, unknown>) || {},
      }),
  }),
  '/comment/music/newest': async () => ({
    default: (params, useAxios) =>
      useAxios({
        url: '/mcomment/r/v1/rank/newest',
        encryptType: 'android',
        method: 'POST',
        params: {
          ver: 6,
          mixsongid: params.mixsongid,
          need_show_image: 1,
          p: params.page || 1,
          pagesize: params.pagesize || 25,
          extdata: '0',
          code: 'fc4be23b4e972707f36b8a828a93ba8a',
        },
        cookie: (params?.cookie as Record<string, unknown>) || {},
      }),
  }),
  '/comment/music/classify': () => import('@kugou/module/comment_music_classify.js'),
  '/comment/music/hotword': () => import('@kugou/module/comment_music_hotword.js'),
  '/comment/floor': () => import('@kugou/module/comment_floor.js'),
  '/comment/count': () => import('@kugou/module/comment_count.js'),
  '/comment/music/send': () => import('@kugou/module/comment_music_send.js'),
  '/comment/floor/send': () => import('@kugou/module/comment_floor_send.js'),
  '/artist/detail': () => import('@kugou/module/artist_detail.js'),
  '/artist/audios': () => import('@kugou/module/artist_audios.js'),
  '/artist/albums': () => import('@kugou/module/artist_albums.js'),
  '/artist/follow': () => import('@kugou/module/artist_follow.js'),
  '/artist/unfollow': () => import('@kugou/module/artist_unfollow.js'),
  '/album/detail': () => import('@kugou/module/album_detail.js'),
  '/album/songs': () => import('@kugou/module/album_songs.js'),
  '/audio/accompany/matching': () => import('@kugou/module/audio_accompany_matching.js'),
  '/audio/match': () => import('@kugou/module/audio_match.js'),
  '/effects/artist': () => import('@kugou/module/effects_artist.js'),
  '/effects/match': () => import('@kugou/module/effects_match.js'),
  '/effects/brand': () => import('@kugou/module/effects_brand.js'),
  '/effects/brand/detail': () => import('@kugou/module/effects_brand_detail.js'),
  '/effects/market': async () => ({
    default: (params, useAxios) =>
      useAxios({
        baseURL: 'http://mobilecdngz.kugou.com',
        url: '/api/v3/sound/list',
        method: 'GET',
        params: {
          plat: 2,
          version: 12460,
          apiver: 2,
          classify: Number(params?.classify ?? 3),
          sort: Number(params?.sort ?? 2),
          page: Number(params?.page ?? 1),
          pagesize: Number(params?.pagesize ?? 30),
        },
        encryptType: 'android',
        clearDefaultParams: true,
        cookie: (params?.cookie as Record<string, unknown>) || {},
      }),
  }),
  '/song/climax': () => import('@kugou/module/song_climax.js'),
  '/rank/list': () => import('@kugou/module/rank_list.js'),
  '/rank/audio': () => import('@kugou/module/rank_audio.js'),
  '/top/song': () => import('@kugou/module/top_song.js'),
  '/fm/recommend': () => import('@kugou/module/fm_recommend.js'),
  '/fm/songs': () => import('@kugou/module/fm_songs.js'),
  '/team/period/info': () => import('@kugou/module/team_period_info.js'),
  '/team/my/info': () => import('@kugou/module/team_my_info.js'),
  '/team/my': () => import('@kugou/module/team_my.js'),
  '/team/join': () => import('@kugou/module/team_join.js'),
  '/team/my/status': () => import('@kugou/module/team_my_status.js'),
  '/team/history': () => import('@kugou/module/team_history.js'),
  '/user/cloud': async () => {
    const mod = (await import('@kugou/module/user_cloud.js')) as { default?: KugouModuleFn } | KugouModuleFn;
    const rawFn = (typeof mod === 'function' ? mod : mod.default) as KugouModuleFn;
    return {
      default: (params, useAxios) =>
        rawFn(params, async (cfg) => {
          const res = await useAxios(cfg);
          if (res?.body instanceof ArrayBuffer) {
            res.body = Buffer.from(new Uint8Array(res.body)) as any;
          } else if (ArrayBuffer.isView(res?.body) && !Buffer.isBuffer(res?.body)) {
            const view = res.body as ArrayBufferView;
            res.body = Buffer.from(view.buffer, view.byteOffset, view.byteLength) as any;
          }
          return res;
        }),
    };
  },
  '/user/cloud/url': () => import('@kugou/module/user_cloud_url.js'),
  '/user/cloud/del': async () => {
    const mod = (await import('@kugou/module/user_cloud_del.js')) as { default?: KugouModuleFn } | KugouModuleFn;
    const rawFn = (typeof mod === 'function' ? mod : mod.default) as KugouModuleFn;
    return {
      default: (params, useAxios) =>
        rawFn(params, async (cfg) => {
          const res = await useAxios(cfg);
          if (res?.body instanceof ArrayBuffer) {
            res.body = Buffer.from(new Uint8Array(res.body)) as any;
          } else if (ArrayBuffer.isView(res?.body) && !Buffer.isBuffer(res?.body)) {
            const view = res.body as ArrayBufferView;
            res.body = Buffer.from(view.buffer, view.byteOffset, view.byteLength) as any;
          }
          return res;
        }),
    };
  },
  '/playlist/import': () => import('@kugou/module/import_playlist.js'),
  '/audio/related': () => import('@kugou/module/audio_related.js'),
  '/top/playlist': () => import('@kugou/module/top_playlist.js'),
  '/artist/follow/newsongs': () => import('@kugou/module/artist_follow_newsongs.js'),
  '/audio/mv': () => import('@kugou/module/kmr_audio_mv.js'),
  '/video/url': () => import('@kugou/module/video_url.js'),
  '/album/dycover': () => import('@kugou/module/album_dycover.js'),
};

const moduleCache = new Map<string, KugouModuleFn>();

let createRequestFn: ((cfg: Record<string, unknown>) => Promise<KugouApiResponse>) | null = null;
let deviceIdentity: DeviceIdentity | null = null;
let initPromise: Promise<DeviceIdentity> | null = null;
let standardDeviceIdentity: DeviceIdentity | null = null;
let standardInitPromise: Promise<DeviceIdentity> | null = null;
let activeAuth: { token: string; userid: string; t1?: string; vipType?: number; vipToken?: string } | null = null;
let verificationHandler: VerificationHandler | null = null;

function randomHex(len: number): string {
  const chars = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += chars[Math.floor(Math.random() * 16)];
  }
  return out;
}

function generateMac(): string {
  const bytes = [0x02, ...Array.from({ length: 5 }, () => Math.floor(Math.random() * 256))];
  return bytes.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
}

export function setActiveKugouAuth(
  auth: { token: string; userid: string; t1?: string; vipType?: number; vipToken?: string } | null,
): void {
  activeAuth =
    auth && auth.token
      ? {
          token: auth.token,
          userid: String(auth.userid || ''),
          t1: auth.t1,
          vipType: typeof auth.vipType === 'number' && auth.vipType > 0 ? auth.vipType : undefined,
          vipToken: auth.vipToken ? String(auth.vipToken).trim() : undefined,
        }
      : null;
}

export function getActiveKugouSessionSnapshot(): {
  dfid: string;
  mid: string;
  userid: string;
  token: string;
  vipToken: string;
} {
  return {
    dfid: deviceIdentity?.dfid || '-',
    mid: deviceIdentity?.mid || '',
    userid: activeAuth?.userid || '',
    token: activeAuth?.token || '',
    vipToken: activeAuth?.vipToken || '',
  };
}

export function setKugouVerificationHandler(handler: VerificationHandler | null): void {
  verificationHandler = handler;
}

export function extractKugouErrorInfo(resOrErr: any): { code: number; message: string; body: Record<string, any> } {
  const body =
    resOrErr?.body && typeof resOrErr.body === 'object'
      ? resOrErr.body
      : resOrErr?.response?.body && typeof resOrErr.response.body === 'object'
        ? resOrErr.response.body
        : resOrErr?.response?.data && typeof resOrErr.response.data === 'object'
          ? resOrErr.response.data
          : {};
  const code = Number(body.error_code ?? body.errcode ?? body.err_code ?? 0) || 0;
  const rawMsg = String(body.error ?? body.errmsg ?? body.msg ?? resOrErr?.message ?? '').trim();
  const message =
    rawMsg && !/^Request failed with status code/i.test(rawMsg)
      ? code > 0 && !rawMsg.includes(String(code))
        ? `${rawMsg} (${code})`
        : rawMsg
      : code > 0
        ? `酷狗介面返回錯誤 (${code})`
        : rawMsg;
  return { code, message, body };
}

export function isKugouAuthExpiredResponse(res: { status?: number; body?: any; response?: any } | null | undefined): boolean {
  if (!res) return false;
  if (res.status === 401) return true;
  const b = res.body ?? res.response?.body ?? res.response?.data;
  if (!b || typeof b !== 'object') return false;
  const status = Number(b.status ?? 1);
  const code = Number(b.error_code ?? b.errcode ?? b.err_code ?? 0);
  // 20017 = cloudlist auth/token invalid (verified against md3Music/playlist.rs)
  if (code === 20017 || code === 20018 || code === 20019 || code === 10002 || code === 20001 || code === 20003) {
    return true;
  }
  if (status === 0) {
    const msg = String(b.error ?? b.errmsg ?? b.msg ?? '').toLowerCase();
    if (/(未登录|登录已过期|登录失效|请重新登录|token.*(invalid|expired|失效|过期)|not\s*login)/i.test(msg)) {
      return true;
    }
  }
  return false;
}

let authExpiredHandler: ((reason?: string) => void) | null = null;
export function setKugouAuthExpiredHandler(handler: ((reason?: string) => void) | null): void {
  authExpiredHandler = handler;
}

function notifyIfAuthExpired(res: { status?: number; body?: any } | null | undefined): boolean {
  if (activeAuth?.token && isKugouAuthExpiredResponse(res)) {
    const msg = String(res?.body?.error ?? res?.body?.errmsg ?? res?.body?.msg ?? '').trim() || undefined;
    authExpiredHandler?.(msg);
    return true;
  }
  return false;
}

async function getCreateRequest(): Promise<(cfg: Record<string, unknown>) => Promise<KugouApiResponse>> {
  if (createRequestFn) return createRequestFn;
  const mod = (await import('@kugou/util/request.js')) as {
    createRequest?: (cfg: Record<string, unknown>) => Promise<KugouApiResponse>;
    default?: { createRequest?: (cfg: Record<string, unknown>) => Promise<KugouApiResponse> };
  };
  const fn = mod.createRequest || mod.default?.createRequest;
  if (!fn) throw new Error('Failed to load KuGouMusicApi createRequest');
  createRequestFn = fn;
  return fn;
}

export async function initKugouEngine(): Promise<DeviceIdentity> {
  if (deviceIdentity && deviceIdentity.dfid && deviceIdentity.dfid !== '-') {
    return deviceIdentity;
  }
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const utilMod = (await import('@kugou/util/util.js')) as Record<string, any>;
    const util = utilMod.default || utilMod;

    let saved = await echoSystem.kvGetJson<Partial<DeviceIdentity> | null>(DEVICE_STORAGE_KEY, null);
    const guid = saved?.guid || (typeof util.generateGuid === 'function' ? util.generateGuid() : randomHex(32));
    const mid = saved?.mid || (typeof util.calculateMid === 'function' ? String(util.calculateMid(guid)) : randomHex(32));
    const webglHash = saved?.webglHash || randomHex(32);
    const mac = saved?.mac || generateMac();
    const dev = saved?.dev || 'PureTone';
    let dfid = saved?.dfid || '';

    deviceIdentity = { guid, mid, dfid: dfid || '-', webglHash, mac, dev };

    if (!dfid || dfid === '-') {
      try {
        const regRes = await Promise.race([
          callKugouRoute('/register/dev', {}, { skipInit: true, skipAuth: true }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 4500)),
        ]);
        const returnedDfid = String(regRes?.body?.data?.dfid || '').trim();
        if (returnedDfid) {
          dfid = returnedDfid;
          deviceIdentity.dfid = dfid;
        }
      } catch {
        // non-fatal, retry lazily on next launch or network recovery
      }
    }

    await echoSystem.kvSetJson(DEVICE_STORAGE_KEY, deviceIdentity);
    return deviceIdentity;
  })();

  try {
    return await initPromise;
  } finally {
    initPromise = null;
  }
}

export function getDeviceIdentity(): DeviceIdentity | null {
  return deviceIdentity;
}

/**
 * Forces a fresh `/register/dev` handshake when `dfid` is missing (`'-'`) or rejected by
 * KuGou `cloudlist.service.kugou.com`, preserving stable `guid`/`mid` while recovering a real `dfid`.
 */
export async function forceRefreshDeviceIdentity(): Promise<DeviceIdentity> {
  if (!deviceIdentity) {
    await initKugouEngine();
  }
  if (!deviceIdentity) {
    return initKugouEngine();
  }
  try {
    const regRes = await Promise.race([
      callKugouRoute('/register/dev', {}, { skipInit: true, skipAuth: true }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
    ]);
    const returnedDfid = String(regRes?.body?.data?.dfid || '').trim();
    if (returnedDfid && returnedDfid !== '-') {
      deviceIdentity = { ...deviceIdentity, dfid: returnedDfid };
      await echoSystem.kvSetJson(DEVICE_STORAGE_KEY, deviceIdentity);
    }
  } catch {
    // non-fatal
  }
  return deviceIdentity;
}

async function callCloudlistWithSelfHeal(
  route: string,
  params: Record<string, unknown>,
): Promise<KugouApiResponse> {
  await initKugouEngine();
  if (!deviceIdentity?.dfid || deviceIdentity.dfid === '-') {
    await forceRefreshDeviceIdentity();
  }
  try {
    const res = await callKugouRoute(route, params);
    notifyIfAuthExpired(res);
    return res;
  } catch (firstErr: any) {
    const info = extractKugouErrorInfo(firstErr);
    // Attempt 1-shot device dfid self-heal (plus /login/token renewal if 20017/auth mismatch) before failing
    const authExpired = isKugouAuthExpiredResponse(firstErr);
    let retried = false;
    try {
      if (!deviceIdentity?.dfid || deviceIdentity.dfid === '-' || info.code === 20028 || info.code === 20017 || info.code === 20018) {
        await forceRefreshDeviceIdentity();
        if (authExpired && activeAuth?.token && activeAuth?.userid) {
          const refreshRes = await callKugouRoute(
            '/login/token',
            { token: activeAuth.token, userid: activeAuth.userid },
            { authOverride: activeAuth, skipVerification: true },
          ).catch(() => null);
          const refreshedToken = String(refreshRes?.body?.data?.token || '').trim();
          if (refreshedToken) {
            activeAuth = { ...activeAuth, token: refreshedToken };
          }
        }
        retried = true;
        const retryRes = await callKugouRoute(route, params);
        notifyIfAuthExpired(retryRes);
        return retryRes;
      }
    } catch (retryErr: any) {
      notifyIfAuthExpired(retryErr);
      throw retryErr;
    }
    if (!retried) {
      notifyIfAuthExpired(firstErr);
    }
    throw firstErr;
  }
}

export async function initStandardDeviceIdentity(): Promise<DeviceIdentity> {
  if (standardDeviceIdentity && standardDeviceIdentity.dfid && standardDeviceIdentity.dfid !== '-') {
    return standardDeviceIdentity;
  }
  if (standardInitPromise) return standardInitPromise;

  standardInitPromise = (async () => {
    const utilMod = (await import('@kugou/util/util.js')) as Record<string, any>;
    const util = utilMod.default || utilMod;

    const saved = await echoSystem.kvGetJson<Partial<DeviceIdentity> | null>(STANDARD_DEVICE_STORAGE_KEY, null);
    const guid = saved?.guid || (typeof util.generateGuid === 'function' ? util.generateGuid() : randomHex(32));
    const mid = saved?.mid || (typeof util.calculateMid === 'function' ? String(util.calculateMid(guid)) : randomHex(32));
    const webglHash = saved?.webglHash || randomHex(32);
    const mac = saved?.mac || generateMac();
    const dev = saved?.dev || 'PureToneStd';
    let dfid = saved?.dfid || '';

    standardDeviceIdentity = { guid, mid, dfid: dfid || '-', webglHash, mac, dev };

    if (!dfid || dfid === '-') {
      try {
        const regRes = await Promise.race([
          callKugouRoute(
            '/register/dev/standard',
            { guid, mid },
            { skipInit: true, skipAuth: true, skipVerification: true },
          ),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 4500)),
        ]);
        const returnedDfid = String(regRes?.body?.data?.dfid || '').trim();
        if (returnedDfid && returnedDfid !== '-') {
          dfid = returnedDfid;
          standardDeviceIdentity.dfid = dfid;
        }
      } catch {
        // non-fatal, fallback gracefully
      }
    }

    await echoSystem.kvSetJson(STANDARD_DEVICE_STORAGE_KEY, standardDeviceIdentity);
    return standardDeviceIdentity;
  })();

  try {
    return await standardInitPromise;
  } finally {
    standardInitPromise = null;
  }
}

export interface KugouCallOptions {
  authOverride?: { token: string; userid: string; t1?: string; vipType?: number; vipToken?: string } | null;
  skipAuth?: boolean;
  skipInit?: boolean;
  skipVerification?: boolean;
}

function extractChallenge(resOrErr: any): VerificationChallenge | null {
  const body = resOrErr?.body ?? resOrErr?.response?.body ?? resOrErr;
  const headers = resOrErr?.headers ?? resOrErr?.response?.headers ?? {};
  const ssa =
    body?.ssaCode ??
    body?.ssa_code ??
    body?.data?.ssaCode ??
    headers?.['ssa-code'] ??
    headers?.['SSA-CODE'] ??
    '';
  const eventId = body?.data?.event_id ?? body?.event_id ?? ssa ?? '';
  const norm = String(eventId || '').trim();
  if (!norm) return null;
  return { eventId: norm, ssaCode: String(ssa || norm).trim() };
}

export async function callKugouRoute(
  route: string,
  params: Record<string, unknown> = {},
  options: KugouCallOptions = {},
): Promise<KugouApiResponse> {
  if (!options.skipInit) {
    await initKugouEngine();
  }
  const normalizedRoute = route.startsWith('/') ? route : `/${route}`;
  let modFn = moduleCache.get(normalizedRoute);
  if (!modFn) {
    const loader = moduleLoaders[normalizedRoute];
    if (!loader) {
      throw new Error(`Unsupported KuGou route: ${normalizedRoute}`);
    }
    const loaded = await loader();
    modFn = (typeof loaded === 'function' ? loaded : loaded.default) as KugouModuleFn;
    if (typeof modFn !== 'function') {
      throw new Error(`Invalid KuGou module export for ${normalizedRoute}`);
    }
    moduleCache.set(normalizedRoute, modFn);
  }

  const useAxios = await getCreateRequest();
  const auth = options.skipAuth ? null : options.authOverride !== undefined ? options.authOverride : activeAuth;
  const dev = deviceIdentity || {
    guid: randomHex(32),
    mid: randomHex(32),
    dfid: '-',
    webglHash: randomHex(32),
    mac: generateMac(),
    dev: 'PureTone',
  };

  const cookie: Record<string, string> = {
    KUGOU_API_GUID: dev.guid,
    KUGOU_API_MID: dev.mid,
    KUGOU_API_MAC: dev.mac,
    KUGOU_API_DEV: dev.dev,
    KUGOU_API_WEBGL: dev.webglHash,
    dfid: dev.dfid || '-',
    mid: dev.mid,
    uuid: dev.guid,
  };
  if (auth?.token) cookie.token = auth.token;
  if (auth?.userid) cookie.userid = String(auth.userid);
  if (auth?.t1) cookie.t1 = auth.t1;
  if (auth?.vipType && auth.vipType > 0) cookie.vip_type = String(auth.vipType);
  if (auth?.vipToken) cookie.vip_token = auth.vipToken;

  const queryParams: Record<string, unknown> = {
    ...params,
    cookie: { ...cookie, ...((params.cookie as Record<string, string>) || {}) },
  };
  if (auth?.token && queryParams.token === undefined) queryParams.token = auth.token;
  if (auth?.userid && queryParams.userid === undefined) queryParams.userid = auth.userid;

  const execute = async (): Promise<KugouApiResponse> => {
    const res = await modFn!(queryParams, useAxios);
    // Capture updated dfid if returned in cookie
    if (Array.isArray(res?.cookie)) {
      for (const c of res.cookie) {
        const m = /^dfid=([^;]+)/i.exec(c);
        if (m && m[1] && m[1] !== '-' && deviceIdentity && deviceIdentity.dfid !== m[1]) {
          deviceIdentity.dfid = m[1];
          void echoSystem.kvSetJson(DEVICE_STORAGE_KEY, deviceIdentity);
        }
      }
    }
    return res;
  };

  try {
    const res = await execute();
    if (!options.skipVerification && verificationHandler) {
      const challenge = extractChallenge(res);
      const errCode = Number(res?.body?.error_code ?? res?.body?.errcode ?? 0);
      if (challenge && (errCode === 20028 || res.status !== 200)) {
        const passed = await verificationHandler(challenge);
        if (passed) return execute();
      }
    }
    return res;
  } catch (err: any) {
    if (!options.skipVerification && verificationHandler) {
      const challenge = extractChallenge(err);
      if (challenge) {
        const passed = await verificationHandler(challenge);
        if (passed) return execute();
      }
    }
    throw err;
  }
}

// ---- Data Normalization Helpers ----

export function fixCoverUrl(raw?: string, size = 480): string {
  const url = String(raw || '').trim();
  if (!url) return '';
  return url
    .replace(/\{size\}/gi, String(size))
    .replace(/^http:\/\//i, 'https://');
}

const AUDIO_EXT_RE = /\.(mp3|flac|m4a|wav|ape|ogg|aac|wma)$/i;

export function stripAudioExtension(raw?: string): string {
  return String(raw || '').trim().replace(AUDIO_EXT_RE, '').trim();
}

function normalizeSpatialUrl(raw: string): string {
  return raw.trim().replace(/([^:])\/\/+/g, '$1/');
}

function isBrokenKugouImageHost(url: string): boolean {
  return /mobileservice\.bssdl\.kugou\.com/i.test(url);
}

function pickSafeSpatialIcon(...candidates: unknown[]): string | undefined {
  for (const cand of candidates) {
    const raw = String(cand || '').trim();
    if (!raw || isBrokenKugouImageHost(raw)) continue;
    const fixed = fixCoverUrl(raw, 240);
    if (fixed && !isBrokenKugouImageHost(fixed)) return fixed;
  }
  return undefined;
}

function collectSoundUrls(soundBk?: unknown, primary?: unknown): string[] {
  const candidates: string[] = [];
  if (typeof primary === 'string' && primary.trim()) candidates.push(normalizeSpatialUrl(primary));
  if (Array.isArray(soundBk)) {
    for (const u of soundBk) {
      if (typeof u === 'string' && u.trim()) candidates.push(normalizeSpatialUrl(u));
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of candidates) {
    if (!/^https?:\/\//i.test(raw) || seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
  }
  return out;
}

/**
 * Formats tracks for KuGou `/playlist/tracks/add` (`name|hash|album_id|mixsongid` comma-separated).
 * `playlist_tracks_add.js` forwards `name` verbatim without URL-decoding, so we must strip
 * delimiter characters (`,` / `|`) instead of calling `encodeURIComponent`.
 */
export function formatPlaylistTrackAddPayload(
  songs: Array<Pick<Song, 'title' | 'hash' | 'albumId' | 'mixSongId'>>,
): string {
  return songs
    .filter((s) => Boolean(s?.hash))
    .map((s) => {
      const safeName =
        String(s.title || '')
          .replace(/[,|\r\n]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim() || '未知歌曲';
      const albumId = Number(s.albumId || 0) || 0;
      const mixSongId = Number(s.mixSongId || 0) || 0;
      return `${safeName}|${s.hash.trim()}|${albumId}|${mixSongId}`;
    })
    .join(',');
}

/**
 * Classifies ownership & privacy of a KuGou `/user/playlist` entry so self-created playlists
 * (editable, accepts track additions/removals) are accurately distinguished from collected
 * playlists created by other users.
 */
export function classifyUserPlaylistOwnership(
  item: Record<string, any>,
  activeUserId?: string | number | null,
): { isFavorite: boolean; isOwner: boolean; isPrivate: boolean } {
  const isFavorite = String(item?.name || '') === '我喜欢' || Number(item?.listid) === 2;
  const isPrivate = Number(item?.is_pri ?? 0) === 1;
  if (isFavorite) {
    return { isFavorite: true, isOwner: true, isPrivate };
  }
  const activeUidNum = Number(activeUserId || 0);
  const creatorUidNum = Number(item?.list_create_userid ?? 0);
  const listType = Number(item?.type ?? -1);
  // Explicit creator mismatch -> collected from another user
  if (activeUidNum > 0 && creatorUidNum > 0 && creatorUidNum !== activeUidNum) {
    return { isFavorite: false, isOwner: false, isPrivate };
  }
  // KuGou `type === 1` marks collected playlists; `type === 0` or `source === 1` marks self-created
  if (listType === 1) {
    return { isFavorite: false, isOwner: false, isPrivate };
  }
  const isOwner =
    (activeUidNum > 0 && creatorUidNum === activeUidNum) ||
    listType === 0 ||
    Number(item?.source ?? 0) === 1 ||
    creatorUidNum === 0;
  return { isFavorite: false, isOwner, isPrivate };
}

function normArtistCompare(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s/\\、,，&·・]+/g, '')
    .trim();
}

/**
 * Strips audio extensions (.mp3/.flac/...) AND redundant "Artist - " prefixes that KuGou
 * cloud playlists often bake into song filenames even when `artist` is already provided.
 */
export function cleanSongTitleAndArtist(
  rawTitle?: string,
  rawArtist?: string,
): { title: string; artist: string } {
  let title = stripAudioExtension(rawTitle);
  let artist = stripAudioExtension(rawArtist);

  const sepMatch = /\s+[-–—]\s+/.exec(title);
  if (sepMatch && sepMatch.index > 0) {
    const left = stripAudioExtension(title.slice(0, sepMatch.index));
    const right = stripAudioExtension(title.slice(sepMatch.index + sepMatch[0].length));
    if (left && right) {
      if (!artist || artist === '未知歌手') {
        artist = left;
        title = right;
      } else {
        const normLeft = normArtistCompare(left);
        const normArt = normArtistCompare(artist);
        const primaryArt = normArtistCompare(artist.split(/[/、&,，]/)[0] || '');
        const primaryLeft = normArtistCompare(left.split(/[/、&,，]/)[0] || '');
        if (
          normLeft &&
          normArt &&
          (normLeft === normArt ||
            normLeft.includes(normArt) ||
            normArt.includes(normLeft) ||
            (primaryArt.length >= 2 && primaryArt === primaryLeft))
        ) {
          title = right;
        }
      }
    }
  }

  return {
    title: title || '未知歌曲',
    artist: artist || '未知歌手',
  };
}

export function extractSongArtistRefs(raw: Record<string, any>, fallbackArtistText = ''): SongArtistRef[] {
  const out: SongArtistRef[] = [];
  const seen = new Set<string>();
  const pushRef = (idRaw: unknown, nameRaw: unknown) => {
    const name = stripAudioExtension(String(nameRaw || '')).trim();
    const idStr = String(idRaw ?? '').trim();
    const id = idStr && idStr !== '0' && idStr !== 'null' && idStr !== 'undefined' ? idStr : '';
    if (!name) return;
    const key = `${id || 'n'}:${name.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ id, name });
  };

  const lists = [raw.singerinfo, raw.Singers, raw.authors, raw.base?.authors];
  for (const arr of lists) {
    if (Array.isArray(arr) && arr.length > 0) {
      for (const item of arr) {
        if (!item || typeof item !== 'object') continue;
        pushRef(item.id ?? item.author_id ?? item.singerid ?? item.SingerID, item.name ?? item.author_name ?? item.singername);
      }
      if (out.length > 0) return out;
    }
  }

  const singleId = raw.author_id ?? raw.singerid ?? raw.SingerId ?? raw.base?.author_id;
  const names = fallbackArtistText
    .split(/\s*(?:\/|、|&|,|，|\bfeat\.?\b|\bft\.?\b)\s*/i)
    .map((s) => s.trim())
    .filter((s) => s && s !== '未知歌手');

  if (names.length === 1) {
    pushRef(singleId, names[0]);
  } else if (names.length > 1) {
    const idList = String(singleId ?? '')
      .split(/[,，/]/)
      .map((s) => s.trim());
    names.forEach((n, idx) => pushRef(idList[idx] ?? '', n));
  }
  return out;
}

export function normalizeSong(raw: Record<string, any>): Song {
  const hash128 = String(
    raw.hash ?? raw.FileHash ?? raw.filehash ?? raw.audio_info?.hash ?? raw.audio_info?.hash_128 ?? '',
  ).trim();
  const hash320 = String(
    raw.hash_320 ?? raw.HQFileHash ?? raw['320hash'] ?? raw.HQ?.Hash ?? raw.audio_info?.hash_320 ?? '',
  ).trim();
  const hashFlac = String(
    raw.hash_flac ?? raw.hashflac ?? raw.SQFileHash ?? raw.sqhash ?? raw.SQ?.Hash ?? raw.audio_info?.hash_flac ?? '',
  ).trim();
  const hashHigh = String(
    raw.hash_high ?? raw.HiResFileHash ?? raw.high_hash ?? raw.audio_info?.hash_high ?? '',
  ).trim();

  const hash = hash128 || hash320 || hashFlac || hashHigh;
  const rawName = String(
    raw.songname ??
      raw.SongName ??
      raw.song_name ??
      raw.base?.songname ??
      raw.base?.song_name ??
      raw.ori_audio_name ??
      raw.audio_name ??
      raw.base?.audio_name ??
      raw.audio_info?.songname ??
      raw.name ??
      raw.filename ??
      '',
  );
  const rawArtist = String(
    raw.author_name ??
      raw.base?.author_name ??
      raw.singername ??
      raw.SingerName ??
      (Array.isArray(raw.singerinfo)
        ? raw.singerinfo.map((s: any) => s?.name).filter(Boolean).join(' / ')
        : '') ??
      (Array.isArray(raw.Singers)
        ? raw.Singers.map((s: any) => s?.name).filter(Boolean).join(' / ')
        : '') ??
      (Array.isArray(raw.authors)
        ? raw.authors.map((s: any) => s?.author_name ?? s?.name).filter(Boolean).join(' / ')
        : ''),
  );
  const { title, artist } = cleanSongTitleAndArtist(rawName, rawArtist);
  const artists = extractSongArtistRefs(raw, artist);

  const rawDur = Number(
    raw.timelen ??
      raw.time_len ??
      raw.time_length ??
      raw.timelength ??
      raw.timelength_128 ??
      raw.timelength_320 ??
      raw.time ??
      raw['320time'] ??
      raw.duration ??
      raw.Duration ??
      raw.audio_info?.timelen ??
      raw.audio_info?.duration ??
      raw.audio_info?.duration_128 ??
      raw.audio_info?.duration_320 ??
      raw.audio_info?.duration_flac ??
      raw.audio_info?.timelength ??
      0,
  );
  const duration = rawDur > 10000 ? Math.round(rawDur / 1000) : Math.round(rawDur || 0);

  const coverRaw =
    raw.sizable_cover ??
    raw.trans_param?.union_cover ??
    raw.album_sizable_cover ??
    raw.album_info?.sizable_cover ??
    raw.album_info?.cover ??
    raw.cover ??
    raw.img ??
    raw.Image ??
    '';

  const mixSongId =
    Number(raw.mixsongid ?? raw.mixSongId ?? raw.album_audio_id ?? raw.MixSongID ?? raw.base?.album_audio_id ?? 0) ||
    undefined;
  const fileId = Number(raw.fileid ?? raw.fileId ?? 0) || undefined;
  const addedAt = Number(raw.addtime ?? raw.add_time ?? raw.create_time ?? 0) || undefined;
  const privilege = Number(raw.privilege ?? raw.Privilege ?? raw.pay_type ?? raw.copyright?.privilege ?? 0);
  const isVip = privilege === 10 || privilege === 8 || Number(raw.pay_type_320 ?? 0) === 3;
  const isGray = privilege === 5 || Number(raw.fail_process ?? 0) === 12;

  const albumIdRaw =
    raw.album_id ??
    raw.AlbumID ??
    raw.albuminfo?.id ??
    raw.albuminfo?.album_id ??
    raw.album_info?.album_id ??
    raw.album_info?.id ??
    raw.album?.id ??
    raw.base?.album_id;
  const albumId = albumIdRaw && String(albumIdRaw) !== '0' ? String(albumIdRaw) : undefined;

  const discNumber =
    Number(raw.disc_number ?? raw.discNumber ?? raw.disc_no ?? raw.disc ?? raw.cd_number ?? raw.volume_number ?? 0) ||
    undefined;
  const trackNumber =
    Number(raw.track_number ?? raw.trackNumber ?? raw.track_no ?? raw.track ?? 0) || undefined;

  return {
    id: String(mixSongId || hash || `${artist}-${title}`),
    hash,
    hash320: hash320 || undefined,
    hashFlac: hashFlac || undefined,
    hashHigh: hashHigh || undefined,
    mixSongId,
    fileId,
    addedAt,
    albumId,
    discNumber,
    trackNumber,
    title: title || '未知歌曲',
    artist: artist || '未知歌手',
    artists: artists.length ? artists : undefined,
    album: String(
      raw.album_name ??
        raw.AlbumName ??
        raw.albumname ??
        raw.albuminfo?.name ??
        raw.albuminfo?.album_name ??
        raw.album_info?.name ??
        raw.album_info?.album_name ??
        raw.album?.name ??
        raw.album?.album_name ??
        raw.Album?.Name ??
        raw.base?.album_name ??
        raw.base?.albumname ??
        raw.trans_param?.album_name ??
        raw.remark ??
        '',
    ).trim(),
    duration,
    coverUrl: fixCoverUrl(coverRaw, 480),
    isVip,
    isGray,
    privilege,
  };
}

export function parseStructuredIntro(raw: unknown): { plainText: string; sections: ArtistBioSection[] } {
  if (!raw) return { plainText: '', sections: [] };
  if (typeof raw === 'string') {
    const clean = raw.replace(/\r\n/g, '\n').trim();
    return {
      plainText: clean,
      sections: clean ? [{ title: '簡介', content: clean }] : [],
    };
  }
  const list = Array.isArray(raw) ? raw : typeof raw === 'object' ? [raw] : [];
  const sections: ArtistBioSection[] = [];
  for (const item of list) {
    if (typeof item === 'string') {
      const clean = item.replace(/\r\n/g, '\n').trim();
      if (clean) sections.push({ title: '簡介', content: clean });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, any>;
    const title = String(obj.title ?? obj.name ?? obj.label ?? '').trim() || '簡介';
    const content = String(obj.content ?? obj.text ?? obj.desc ?? obj.intro ?? '')
      .replace(/\r\n/g, '\n')
      .trim();
    if (!content) continue;
    sections.push({ title, content });
  }
  const plainText = sections
    .map((s) => (sections.length > 1 && s.title ? `【${s.title}】\n${s.content}` : s.content))
    .join('\n\n')
    .trim();
  return { plainText, sections };
}

export function formatCompactCount(count: number, locale: 'zh-CN' | 'zh-TW' | 'en' = 'zh-CN'): string {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (locale === 'en') {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
    return String(n);
  }
  const unitW = locale === 'zh-TW' ? '萬' : '萬';
  const unitY = locale === 'zh-TW' ? '億' : '億';
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1).replace(/\.0$/, '')}${unitY}`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1).replace(/\.0$/, '')}${unitW}`;
  return String(n);
}

export function parseHotSearchTabs(body: Record<string, any> | null | undefined, fallbackTitle = '熱搜榜'): HotSearchTab[] {
  const data = body?.data ?? body ?? {};
  const rawList = data.list ?? data.info ?? [];
  if (!Array.isArray(rawList) || !rawList.length) return [];

  const tabs: HotSearchTab[] = [];
  const flatItems: HotSearchItem[] = [];

  for (const group of rawList) {
    if (!group || typeof group !== 'object') continue;
    if (Array.isArray(group.keywords) && group.keywords.length > 0) {
      const seen = new Set<string>();
      const items: HotSearchItem[] = [];
      for (const k of group.keywords) {
        const kw = String(k?.keyword ?? k?.title ?? '').trim();
        if (!kw || seen.has(kw)) continue;
        seen.add(kw);
        const reason = String(k?.reason ?? k?.desc ?? k?.subtitle ?? '').trim() || undefined;
        const rawIcon = Number(k?.icon ?? 0);
        const tag =
          String(k?.tag ?? '').trim() ||
          (rawIcon === 1 ? 'NEW' : rawIcon === 2 || rawIcon === 3 ? 'HOT' : undefined);
        items.push({ keyword: kw, reason, tag, rank: items.length + 1 });
        if (items.length >= 20) break;
      }
      if (items.length) {
        tabs.push({
          title: String(group.name ?? group.title ?? group.tab_name ?? fallbackTitle).trim() || fallbackTitle,
          items,
        });
      }
    } else if (typeof group.keyword === 'string' && group.keyword.trim()) {
      flatItems.push({
        keyword: group.keyword.trim(),
        reason: String(group.reason ?? '').trim() || undefined,
        rank: flatItems.length + 1,
      });
    }
  }

  if (!tabs.length && flatItems.length) {
    tabs.push({ title: fallbackTitle, items: flatItems.slice(0, 20) });
  }
  return tabs;
}

export const KUGOU_COMMENT_SONG_CODE = 'fc4be23b4e972707f36b8a828a93ba8a';
const KUGOU_COMMENT_LIKE_ASSIGN_SALT = '949ad1dac503e48ad6e86bb841383485';
const KUGOU_COMMENT_LIKE_HOST = 'https://mlike.kugou.com';

export function buildCommentLikeAssign(moduleCode: string, timestampSec: string): string {
  return CryptoJS.MD5(`${moduleCode}${timestampSec}${KUGOU_COMMENT_LIKE_ASSIGN_SALT}`).toString();
}

export function resolveCommentPoolId(
  body: Record<string, any> | null | undefined,
  sampleItem?: Record<string, any> | null,
): string | undefined {
  const b = body || {};
  const firstFromList =
    sampleItem ||
    (Array.isArray(b.list) && b.list[0]) ||
    (Array.isArray(b.weightList) && b.weightList[0]) ||
    {};
  // KuGou returns the actual comment pool ID in `body.childrenid` and `item.special_child_id`.
  // Note: `item.special_id` is an internal shard/category number (e.g. 2364), NOT the comment pool ID!
  const cand =
    b.childrenid ??
    firstFromList.special_child_id ??
    firstFromList.childrenid ??
    b.special_child_id ??
    b.special_id;
  const clean = cand == null ? '' : String(cand).trim();
  return clean && clean !== '0' ? clean : undefined;
}

export function normalizeCommentItem(raw: Record<string, any>, fallbackSpecialId = ''): SongComment {
  const likeObj = raw.like && typeof raw.like === 'object' ? raw.like : null;
  const likeCount = Number(likeObj?.likenum ?? likeObj?.count ?? raw.like_num ?? raw.likenum ?? raw.praise_num ?? 0) || 0;
  const liked = Boolean(likeObj?.haslike ?? likeObj?.islike ?? likeObj?.is_like ?? raw.haslike ?? raw.is_like);
  const replyCount = Number(raw.reply_num ?? raw.replynum ?? raw.reply_count ?? 0) || 0;
  const userName = String(raw.user_name ?? raw.username ?? raw.nickname ?? '匿名樂迷').trim() || '匿名樂迷';
  const rawAvatar = String(raw.user_pic ?? raw.userpic ?? raw.avatar ?? '').trim();
  const vipRaw = raw.vip_type ?? raw.vipType ?? raw.vip?.vip_type ?? 0;
  const isVip = Number(vipRaw) > 0 || Boolean(raw.is_vip);
  const addTime = String(raw.addtime ?? raw.add_time ?? raw.create_time ?? '').trim();
  const location = String(raw.location ?? raw.ip_location ?? '').trim() || undefined;
  const content = String(raw.content ?? '').trim();
  const id = String(raw.id ?? raw.cid ?? raw.comment_id ?? `${userName}-${addTime}`);
  const tid = String(raw.tid ?? raw.id ?? id);
  const pid = raw.pid != null ? String(raw.pid).trim() : undefined;
  // IMPORTANT: KuGou comment items carry `special_child_id` (real comment pool ID, e.g. "351563")
  // alongside an unrelated internal shard `special_id` (e.g. 2364). Always prioritize `special_child_id` /
  // `childrenid` / response-level `fallbackSpecialId` over `raw.special_id`!
  const specialId =
    String(raw.special_child_id ?? raw.childrenid ?? (fallbackSpecialId || undefined) ?? raw.special_id ?? '').trim() ||
    undefined;
  const replyToUser = String(raw.puser ?? raw.reply_user_name ?? '').trim() || undefined;

  return {
    id,
    tid,
    pid,
    specialId,
    userId: raw.user_id ? String(raw.user_id) : undefined,
    userName,
    userAvatar: fixCoverUrl(rawAvatar, 120),
    isVip,
    content,
    addTime,
    location,
    likeCount,
    liked,
    replyCount,
    replyToUser,
  };
}

export function normalizeClimaxRange(body: Record<string, any> | null | undefined, durationMs = 0): SongClimaxRange | null {
  const rawList = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : body?.data ? [body.data] : [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rawStart = Number(item.start_time ?? item.startTime ?? item.climax_start ?? 0);
    const rawLen = Number(item.timelength ?? item.time_length ?? item.duration ?? 0);
    if (!Number.isFinite(rawStart) || rawStart <= 0) continue;
    // KuGou climax endpoint typically returns ms (e.g. 54200, 32000), fallback if seconds
    const startMs = rawStart < 1000 && durationMs > 10000 ? rawStart * 1000 : rawStart;
    const lenMs = rawLen > 0 ? (rawLen < 600 && durationMs > 10000 ? rawLen * 1000 : rawLen) : 28000;
    const clampedStart = durationMs > 0 ? Math.min(startMs, Math.max(0, durationMs - 5000)) : startMs;
    const clampedEnd = durationMs > 0 ? Math.min(durationMs, clampedStart + lenMs) : clampedStart + lenMs;
    if (clampedEnd > clampedStart + 1000) {
      return { startMs: Math.round(clampedStart), endMs: Math.round(clampedEnd) };
    }
  }
  return null;
}

// ---- High-level Typed KuGou API ----

export const kugouApi = {
  async sendSmsCode(mobile: string) {
    return callKugouRoute('/captcha/sent', { mobile }, { skipAuth: true });
  },

  async loginBySms(mobile: string, code: string) {
    return callKugouRoute('/login/cellphone', { mobile, code }, { skipAuth: true });
  },

  async loginByPassword(username: string, password: string) {
    return callKugouRoute('/login', { username, password }, { skipAuth: true });
  },

  async refreshToken(auth: { token: string; userid: string; t1?: string }) {
    return callKugouRoute('/login/token', { token: auth.token, userid: auth.userid }, { authOverride: auth });
  },

  async createLoginQr() {
    const keyRes = await callKugouRoute('/login/qr/key', {}, { skipAuth: true });
    const data = keyRes?.body?.data;
    const qrcode = data?.qrcode;
    if (!qrcode) throw new Error('獲取酷狗登入二維碼失敗');
    let qrImg = String(data?.qrcode_img || '').trim();
    if (!qrImg) {
      const imgRes = await callKugouRoute('/login/qr/create', { key: qrcode, qrimg: true }, { skipAuth: true });
      qrImg = String(imgRes?.body?.data?.base64 || '').trim();
    }
    if (qrImg && !qrImg.startsWith('data:')) {
      qrImg = `data:image/png;base64,${qrImg}`;
    }
    const rawBase64 = qrImg.replace(/^data:image\/[^;]+;base64,/, '');
    return {
      key: String(qrcode),
      qrImg,
      rawBase64,
      url: `https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode=${qrcode}`,
    };
  },

  async checkLoginQr(key: string) {
    return callKugouRoute('/login/qr/check', { key }, { skipAuth: true });
  },

  async createWxLogin() {
    const res = await callKugouRoute('/login/wx/create', {}, { skipAuth: true });
    const body = res?.body || {};
    const uuid = String(body?.uuid || '').trim();
    const rawBase64 = String(body?.qrcode?.qrcodebase64 || '').trim();
    if (!uuid || !rawBase64) {
      throw new Error('獲取微信登入憑證失敗，請檢查網路後重試');
    }
    const qrImg = rawBase64.startsWith('data:') ? rawBase64 : `data:image/jpeg;base64,${rawBase64}`;
    return {
      uuid,
      rawBase64: rawBase64.replace(/^data:image\/[^;]+;base64,/, ''),
      qrImg,
      url: String(body?.qrcode?.qrcodeurl || `https://open.weixin.qq.com/connect/confirm?uuid=${uuid}`),
    };
  },

  async checkWxLogin(uuid: string) {
    return callKugouRoute('/login/wx/check', { uuid, timestamp: Date.now() }, { skipAuth: true });
  },

  async loginByOpenPlat(code: string) {
    return callKugouRoute('/login/openplat', { code, plat: 2 }, { skipAuth: true });
  },

  async getUserDetail(authOverride?: { token: string; userid: string }) {
    const res = await callKugouRoute('/user/detail', {}, { authOverride });
    if (!authOverride) notifyIfAuthExpired(res);
    return res;
  },

  async getUserVipDetail(authOverride?: { token: string; userid: string }) {
    return callKugouRoute('/user/vip/detail', {}, { authOverride });
  },

  async getBatchUnionVipInfo(userid: string, authOverride?: { token: string; userid: string }) {
    return callKugouRoute(
      '/v2/batch_union_vipinfo',
      { useridlist: [Number(userid)], busi_type: 'concept', get_type: '2' },
      { authOverride },
    );
  },

  async getEverydayRecommend(): Promise<Song[]> {
    const res = await callKugouRoute('/everyday/recommend');
    const list = res?.body?.data?.song_list ?? res?.body?.data?.list ?? [];
    return Array.isArray(list) ? list.map(normalizeSong) : [];
  },

  async getPersonalFm(options?: {
    mode?: 'normal' | 'small' | 'peak';
    songPoolId?: PersonalFmPoolId;
    action?: 'play' | 'garbage';
    hash?: string;
    songid?: string;
  }): Promise<Song[]> {
    const mode = options?.mode || 'normal';
    const songPoolId = Number(options?.songPoolId ?? 0);
    const params: Record<string, unknown> = {
      action: options?.action || 'play',
      mode,
      song_pool_id: songPoolId,
    };
    if (options?.hash) params.hash = options.hash;
    if (options?.songid) params.songid = options.songid;
    const res = await callKugouRoute('/personal/fm', params);
    const list = res?.body?.data?.song_list ?? res?.body?.data?.list ?? res?.body?.data ?? [];
    return Array.isArray(list) ? list.map(normalizeSong).filter((s) => Boolean(s.hash)) : [];
  },

  async getFmStations(): Promise<FmStationItem[]> {
    const res = await callKugouRoute('/fm/recommend', {}, { skipAuth: true });
    const raw = Array.isArray(res?.body?.data)
      ? res.body.data
      : Array.isArray(res?.body?.data?.info)
        ? res.body.data.info
        : [];
    const seen = new Set<string>();
    const out: FmStationItem[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const fmid = String(item.fmid || '').trim();
      const name = String(item.fmname || '').trim();
      if (!fmid || !name || seen.has(fmid)) continue;
      seen.add(fmid);
      out.push({
        fmid,
        fmtype: Number(item.fmtype || 2) || 2,
        name,
        category: String(item.classname || '精選').trim() || '精選',
        coverUrl: fixCoverUrl(String(item.imgurl || item.imgUrl || item.banner || ''), 240) || undefined,
      });
    }
    return out;
  },

  async getFmStationSongs(fmid: string, fmtype = 2, size = 20): Promise<Song[]> {
    if (!fmid) return [];
    const res = await callKugouRoute(
      '/fm/songs',
      { fmid: String(fmid), fmtype: String(fmtype || 2), size },
      { skipAuth: true },
    );
    const groups = Array.isArray(res?.body?.data) ? res.body.data : [];
    const rawSongs = Array.isArray(groups[0]?.songs) ? groups[0].songs : [];
    return rawSongs.map(normalizeSong).filter((s: Song) => Boolean(s.hash));
  },

  async getRankList(): Promise<RankChartSummary[]> {
    const res = await callKugouRoute('/rank/list', { withsong: 1 }, { skipAuth: true });
    const rows = Array.isArray(res?.body?.data?.info) ? res.body.data.info : [];
    const out: RankChartSummary[] = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const rankId = Number(row.rankid || row.id || 0);
      const name = String(row.rankname || '').trim();
      if (!rankId || !name) continue;
      const rawSongs = Array.isArray(row.songinfo) ? row.songinfo : [];
      const previewSongs: RankChartPreviewSong[] = rawSongs.slice(0, 3).map((s: any) => {
        const cleaned = cleanSongTitleAndArtist(
          String(s?.name || s?.songname || ''),
          String(s?.author || ''),
        );
        return {
          title: cleaned.title,
          artist: cleaned.artist,
          coverUrl: fixCoverUrl(String(s?.trans_param?.union_cover || ''), 240) || undefined,
        };
      });
      const coverRaw =
        row.album_img_9 ||
        row.img_9 ||
        row.imgurl ||
        row.banner_9 ||
        row.banner7url ||
        previewSongs[0]?.coverUrl ||
        '';
      const classifyNum = Number(row.classify || 0);
      const zoneLabel =
        classifyNum === 1
          ? '熱門榜'
          : classifyNum === 2
            ? '地區榜'
            : classifyNum === 3
              ? '特色榜'
              : classifyNum === 4
                ? '全球榜'
                : classifyNum === 5
                  ? '曲風榜'
                  : '其他';
      out.push({
        rankId,
        name,
        intro: String(row.intro || '').trim(),
        zone: zoneLabel,
        updateFrequency: String(row.update_frequency || '').trim(),
        coverUrl: fixCoverUrl(String(coverRaw), 400),
        previewSongs,
      });
    }
    return out;
  },

  async getRankSongs(rankId: number | string, page = 1, pagesize = 30): Promise<{ songs: Song[]; total: number }> {
    const res = await callKugouRoute(
      '/rank/audio',
      { rankid: Number(rankId), page, pagesize },
      { skipAuth: true },
    );
    const data = res?.body?.data || {};
    const list = Array.isArray(data.songlist) ? data.songlist : Array.isArray(data.info) ? data.info : [];
    const songs = list.map(normalizeSong).filter((s: Song) => Boolean(s.hash));
    const total = Number(data.total || songs.length || 0);
    return { songs, total };
  },

  async fetchTopRankSongs(
    rankId: number | string,
    options?: {
      targetCount?: number;
      pageSize?: number;
      maxPages?: number;
      signal?: { aborted: boolean };
      onProgress?: (accumulated: Song[], total: number, done: boolean) => void;
    },
  ): Promise<{ songs: Song[]; total: number }> {
    const targetCount = Math.max(1, options?.targetCount ?? 100);
    const pageSize = Math.max(20, Math.min(100, options?.pageSize ?? targetCount));
    const maxPages = Math.max(1, options?.maxPages ?? 4);
    const accumulated: Song[] = [];
    const seen = new Set<string>();
    let total = 0;

    for (let page = 1; page <= maxPages; page += 1) {
      if (options?.signal?.aborted) break;
      const res = await this.getRankSongs(rankId, page, pageSize);
      if (options?.signal?.aborted) break;

      if (res.total > total) total = res.total;
      let addedInPage = 0;
      for (const s of res.songs) {
        const key = s.hash ? `h:${s.hash.toLowerCase()}` : `i:${s.id}:${s.title}`;
        if (seen.has(key)) continue;
        seen.add(key);
        accumulated.push(s);
        addedInPage += 1;
        if (accumulated.length >= targetCount) break;
      }

      const reachedTarget = accumulated.length >= targetCount || (total > 0 && accumulated.length >= total);
      const isDone = res.songs.length === 0 || addedInPage === 0 || reachedTarget || page === maxPages;
      const effectiveTotal = total > 0 ? Math.min(total, Math.max(targetCount, accumulated.length)) : accumulated.length;
      options?.onProgress?.([...accumulated], effectiveTotal, isDone);
      if (isDone) break;
    }

    return {
      songs: accumulated,
      total: Math.max(total, accumulated.length),
    };
  },

  async getNewSongs(page = 1, pagesize = 30, type = 21608): Promise<Song[]> {
    const res = await callKugouRoute('/top/song', { type, page, pagesize }, { skipAuth: true });
    const raw = Array.isArray(res?.body?.data)
      ? res.body.data
      : Array.isArray(res?.body?.data?.list)
        ? res.body.data.list
        : Array.isArray(res?.body?.data?.info)
          ? res.body.data.info
          : [];
    return raw.map(normalizeSong).filter((s: Song) => Boolean(s.hash));
  },

  async searchSongs(keywords: string, page = 1, pagesize = 30): Promise<{ songs: Song[]; total: number }> {
    const res = await callKugouRoute('/search', { keywords, page, pagesize, type: 'song' });
    const data = res?.body?.data ?? {};
    const list = data.lists ?? data.info ?? [];
    return {
      songs: Array.isArray(list) ? list.map(normalizeSong) : [],
      total: Number(data.total ?? list.length ?? 0),
    };
  },

  async searchByLyrics(keywords: string, page = 1, pagesize = 30): Promise<{ songs: Song[]; total: number }> {
    const res = await callKugouRoute('/search', { keywords, page, pagesize, type: 'lyric' });
    const data = res?.body?.data ?? {};
    const list = data.lists ?? data.info ?? [];
    return {
      songs: Array.isArray(list) ? list.map(normalizeSong) : [],
      total: Number(data.total ?? list.length ?? 0),
    };
  },

  async searchPlaylists(keywords: string, page = 1, pagesize = 20): Promise<PlaylistSummary[]> {
    const res = await callKugouRoute('/search', { keywords, page, pagesize, type: 'special' });
    const list = res?.body?.data?.lists ?? [];
    if (!Array.isArray(list)) return [];
    return list.map((item: any) => ({
      id: String(item.gid ?? item.specialid ?? ''),
      globalCollectionId: String(item.gid ?? item.global_collection_id ?? ''),
      name: String(item.specialname ?? item.name ?? '未命名播放清單'),
      coverUrl: fixCoverUrl(item.img ?? item.pic, 400),
      trackCount: Number(item.song_count ?? item.songcount ?? 0),
      creator: String(item.nickname ?? ''),
      description: String(item.intro ?? ''),
      isOwner: false,
      createUserId: item.suid ? String(item.suid) : item.list_create_userid ? String(item.list_create_userid) : undefined,
      createListId: item.specialid ? String(item.specialid) : item.list_create_listid ? String(item.list_create_listid) : undefined,
    }));
  },

  async getHotSearchTabs(): Promise<HotSearchTab[]> {
    const res = await callKugouRoute('/search/hot');
    return parseHotSearchTabs(res?.body);
  },

  async getHotSearch(): Promise<string[]> {
    const tabs = await this.getHotSearchTabs();
    const keywords = tabs.flatMap((t) => t.items.map((i) => i.keyword));
    return Array.from(new Set(keywords)).slice(0, 16);
  },

  async searchArtists(keywords: string, page = 1, pagesize = 20): Promise<ArtistSummary[]> {
    const res = await callKugouRoute('/search', { keywords, page, pagesize, type: 'author' });
    const list = res?.body?.data?.lists ?? res?.body?.data?.info ?? [];
    if (!Array.isArray(list)) return [];
    return list
      .map((item: any) => ({
        id: String(item.AuthorId ?? item.author_id ?? item.singerid ?? item.id ?? '').trim(),
        name: String(item.AuthorName ?? item.author_name ?? item.singername ?? item.name ?? '').trim(),
        avatar: fixCoverUrl(item.Avatar ?? item.sizable_avatar ?? item.imgurl ?? item.pic ?? '', 300),
        songCount: Number(item.AudioCount ?? item.song_count ?? item.songcount ?? 0) || 0,
        albumCount: Number(item.AlbumCount ?? item.album_count ?? item.albumcount ?? 0) || 0,
        fansCount: Number(item.FansNum ?? item.fansnums ?? item.fans_count ?? 0) || 0,
        isFollow: Number(item.IsFollow ?? item.is_follow ?? 0) === 1,
      }))
      .filter((a: ArtistSummary) => Boolean(a.id && a.name));
  },

  async searchAlbums(keywords: string, page = 1, pagesize = 20): Promise<AlbumSummary[]> {
    const res = await callKugouRoute('/search', { keywords, page, pagesize, type: 'album' });
    const list = res?.body?.data?.lists ?? res?.body?.data?.info ?? [];
    if (!Array.isArray(list)) return [];
    return list
      .map((item: any) => {
        const rawArtistId = String(item.singerid ?? item.author_id ?? '').trim();
        return {
          id: String(item.albumid ?? item.album_id ?? item.id ?? '').trim(),
          name: String(item.albumname ?? item.album_name ?? item.name ?? '').trim(),
          artist: String(item.singer ?? item.author_name ?? item.singername ?? '').trim(),
          artistId: rawArtistId && rawArtistId !== '0' ? rawArtistId : undefined,
          coverUrl: fixCoverUrl(item.img ?? item.sizable_cover ?? item.pic ?? '', 400),
          publishDate: String(item.publish_time ?? item.publish_date ?? '').slice(0, 10) || undefined,
          songCount: Number(item.songcount ?? item.song_count ?? 0) || undefined,
          language: String(item.language ?? '').trim() || undefined,
          intro: parseStructuredIntro(item.intro).plainText || undefined,
        };
      })
      .filter((a: AlbumSummary) => Boolean(a.id && a.name));
  },

  async resolveArtistByName(name: string): Promise<ArtistSummary | null> {
    const clean = name.trim();
    if (!clean || clean === '未知歌手') return null;
    const list = await this.searchArtists(clean, 1, 8).catch(() => []);
    if (!list.length) return null;
    const exact = list.find((a) => a.name.toLowerCase() === clean.toLowerCase());
    return exact || list[0];
  },

  async getArtistDetail(authorId: string): Promise<ArtistDetail | null> {
    const res = await callKugouRoute('/artist/detail', { id: authorId });
    const rawData = res?.body?.data;
    const d = Array.isArray(rawData) ? rawData[0] : rawData;
    if (!d || typeof d !== 'object') return null;
    const shortParsed = parseStructuredIntro(d.intro ?? d.short_intro);
    const longParsed = parseStructuredIntro(d.long_intro);
    const sections = longParsed.sections.length ? longParsed.sections : shortParsed.sections;
    const shortPreview =
      shortParsed.plainText ||
      (sections[0]?.content ?? longParsed.plainText);
    const fullText = longParsed.plainText || shortParsed.plainText;
    return {
      id: String(d.author_id ?? authorId),
      name: String(d.author_name ?? d.singername ?? '').trim() || '未知歌手',
      avatar: fixCoverUrl(d.sizable_avatar ?? d.avatar ?? d.imgurl ?? '', 480),
      songCount: Number(d.song_count ?? d.audio_count ?? 0) || 0,
      albumCount: Number(d.album_count ?? 0) || 0,
      mvCount: Number(d.mv_count ?? d.video_count ?? 0) || 0,
      fansCount: Number(d.fansnums ?? d.fans_count ?? 0) || 0,
      birthday: String(d.birthday ?? '').trim() || undefined,
      intro: shortPreview,
      longIntro: fullText,
      bioSections: sections,
      isFollow: Number(d.is_follow ?? d.follow_status ?? 0) === 1,
    };
  },

  async getArtistSongs(
    authorId: string,
    sort: 'hot' | 'new' = 'hot',
    page = 1,
    pagesize = 30,
  ): Promise<{ songs: Song[]; total: number; hasMore: boolean }> {
    const res = await callKugouRoute('/artist/audios', { id: authorId, sort, page, pagesize });
    const data = res?.body?.data;
    const list = Array.isArray(data) ? data : data?.songs ?? data?.list ?? data?.info ?? [];
    const total = Number(res?.body?.total ?? data?.total ?? 0) || 0;
    const songs = Array.isArray(list) ? list.map(normalizeSong) : [];
    const hasMore = total > 0 ? page * pagesize < total && songs.length > 0 : songs.length >= pagesize;
    return { songs, total, hasMore };
  },

  async getArtistAlbums(
    authorId: string,
    page = 1,
    pagesize = 24,
  ): Promise<{ albums: AlbumSummary[]; total: number; hasMore: boolean }> {
    const res = await callKugouRoute('/artist/albums', { id: authorId, sort: 'new', page, pagesize });
    const data = res?.body?.data;
    const list = Array.isArray(data) ? data : data?.albums ?? data?.list ?? [];
    const total = Number(res?.body?.total ?? data?.total ?? 0) || 0;
    const albums: AlbumSummary[] = Array.isArray(list)
      ? list
          .map((item: any) => ({
            id: String(item.album_id ?? item.albumid ?? item.id ?? '').trim(),
            name: String(item.album_name ?? item.albumname ?? item.name ?? '').trim(),
            artist: String(item.author_name ?? item.singername ?? '').trim(),
            artistId: authorId,
            coverUrl: fixCoverUrl(item.sizable_cover ?? item.img ?? item.pic ?? '', 400),
            publishDate: String(item.publish_date ?? item.publish_time ?? '').slice(0, 10) || undefined,
            songCount: Number(item.song_count ?? item.audio_count ?? 0) || undefined,
            language: String(item.language ?? '').trim() || undefined,
            intro: String(item.intro ?? '').trim() || undefined,
          }))
          .filter((a: AlbumSummary) => Boolean(a.id && a.name))
      : [];
    const hasMore = total > 0 ? page * pagesize < total && albums.length > 0 : albums.length >= pagesize;
    return { albums, total, hasMore };
  },

  async setArtistFollow(authorId: string, follow: boolean): Promise<boolean> {
    const res = await callKugouRoute(follow ? '/artist/follow' : '/artist/unfollow', { id: authorId });
    const status = Number(res?.body?.status ?? 0);
    const err = Number(res?.body?.error_code ?? res?.body?.errcode ?? 0);
    return status === 1 || err === 0;
  },

  async getAlbumDetail(albumId: string): Promise<AlbumDetail | null> {
    // KuGou /v1/album_audio/lite strictly rejects pagesize > 50 with HTTP 502 / error_code 20010.
    const PAGE_SIZE = 50;
    const [metaRes, firstPageRes] = await Promise.all([
      callKugouRoute('/album/detail', { id: albumId }).catch(() => null),
      callKugouRoute('/album/songs', { id: albumId, page: 1, pagesize: PAGE_SIZE }).catch(() => null),
    ]);
    const rawMeta = metaRes?.body?.data;
    const meta = Array.isArray(rawMeta) ? rawMeta[0] : rawMeta;
    const firstData = firstPageRes?.body?.data;
    const firstRaw = Array.isArray(firstData) ? firstData : firstData?.songs ?? firstData?.list ?? [];
    const totalExpected = Number(firstData?.total ?? firstRaw.length ?? 0) || 0;

    const songs: Song[] = Array.isArray(firstRaw) ? firstRaw.map(normalizeSong) : [];
    const seen = new Set(songs.map((s) => s.hash || s.id));

    // Fetch additional pages cleanly for large box-sets / OST albums (up to 4 pages = 200 tracks)
    if (songs.length >= PAGE_SIZE && totalExpected > songs.length) {
      const maxPages = Math.min(4, Math.ceil(totalExpected / PAGE_SIZE));
      for (let p = 2; p <= maxPages; p += 1) {
        const nextRes = await callKugouRoute('/album/songs', { id: albumId, page: p, pagesize: PAGE_SIZE }).catch(() => null);
        const nd = nextRes?.body?.data;
        const nr = Array.isArray(nd) ? nd : nd?.songs ?? nd?.list ?? [];
        if (!Array.isArray(nr) || !nr.length) break;
        for (const item of nr.map(normalizeSong)) {
          const key = item.hash || item.id;
          if (!seen.has(key)) {
            seen.add(key);
            songs.push(item);
          }
        }
        if (nr.length < PAGE_SIZE) break;
      }
    }

    if (!meta && !songs.length) return null;

    const firstAuthor = Array.isArray(meta?.authors) ? meta.authors[0] : null;
    const rawAuthorId = String(firstAuthor?.author_id ?? '').trim();
    return {
      id: String(meta?.album_id ?? albumId),
      name: String(meta?.album_name ?? songs[0]?.album ?? '未知專輯').trim(),
      artist: String(meta?.author_name ?? firstAuthor?.author_name ?? songs[0]?.artist ?? '未知歌手').trim(),
      artistId: rawAuthorId && rawAuthorId !== '0' ? rawAuthorId : undefined,
      coverUrl: fixCoverUrl(meta?.sizable_cover ?? songs[0]?.coverUrl ?? '', 480),
      publishDate: String(meta?.publish_date ?? '').slice(0, 10) || undefined,
      songCount: songs.length,
      language: String(meta?.language ?? '').trim() || undefined,
      intro: parseStructuredIntro(meta?.intro).plainText || undefined,
      songs,
    };
  },

  async getSongEnrichedMeta(song: Pick<Song, 'hash' | 'albumId' | 'mixSongId'>): Promise<SongEnrichedMeta | null> {
    if (!song.hash) return null;
    try {
      const res = await callKugouRoute('/privilege/lite', {
        hash: song.hash,
        album_id: song.albumId && song.albumId !== '0' ? song.albumId : '',
        qualities: '128,320,flac,high,viper_atmos',
      });
      const item = Array.isArray(res?.body?.data) ? res.body.data[0] : null;
      const qv = Array.isArray(res?.body?.quality_vip) ? res.body.quality_vip[0] : null;
      if (!item && !qv) return null;

      const rawAlbumId = String(
        (item?.album_id && String(item.album_id) !== '0' ? item.album_id : '') ||
          item?.recommend_album_id ||
          (qv?.album_id && String(qv.album_id) !== '0' ? qv.album_id : '') ||
          '',
      ).trim();
      const albumName = String(item?.albumname ?? qv?.albumname ?? '').trim() || undefined;
      const durMs = Number(item?.info?.duration ?? 0);
      const durationSec = durMs > 1000 ? Math.round(durMs / 1000) : durMs > 0 ? Math.round(durMs) : undefined;
      const coverUrl = fixCoverUrl(item?.info?.image ?? item?.trans_param?.union_cover ?? '', 480) || undefined;

      const labelMap: Record<string, string> = {
        '128': '128K',
        '320': '320K HQ',
        flac: 'FLAC 無損',
        high: 'Hi-Res',
        viper_atmos: '全景聲',
      };
      const qualities: SongQualitySpec[] = Array.isArray(qv?.qualities)
        ? qv.qualities
            .filter((q: any) => Boolean(q?.exists))
            .map((q: any) => ({
              quality: String(q.quality || ''),
              label: labelMap[String(q.quality || '')] || String(q.quality || '').toUpperCase(),
              bitrate: Number(q.bitrate || 0),
              sizeText: String(q.size_text || '').trim(),
              extname: String(q.extname || '').toUpperCase(),
              needVip: Boolean(q.need_vip),
              obtainable: Boolean(q.obtainable),
            }))
        : [];

      return {
        albumId: rawAlbumId && rawAlbumId !== '0' ? rawAlbumId : undefined,
        albumName,
        durationSec,
        coverUrl,
        qualities,
      };
    } catch {
      return null;
    }
  },

  async getSongCommentCount(song: { hash?: string; mixSongId?: number }): Promise<number> {
    if (song.hash) {
      try {
        const res = await callKugouRoute('/comment/count', { hash: song.hash });
        const body = res?.body ?? {};
        const direct = Number(body[song.hash] ?? body[song.hash.toLowerCase()] ?? body[song.hash.toUpperCase()] ?? body?.data?.[song.hash] ?? body?.count ?? 0);
        if (direct > 0) return direct;
      } catch {
        // fallback below
      }
    }
    if (song.mixSongId) {
      try {
        const res = await callKugouRoute('/comment/music', { mixsongid: song.mixSongId, page: 1, pagesize: 1 });
        return Number(res?.body?.count ?? res?.body?.data?.count ?? 0) || 0;
      } catch {
        return 0;
      }
    }
    return 0;
  },

  async getSongComments(mixSongId: number, page = 1, pagesize = 25): Promise<SongCommentsPage> {
    const res = await callKugouRoute('/comment/music', {
      mixsongid: mixSongId,
      page,
      pagesize,
      show_classify: 1,
      show_hotword_list: 1,
    });
    const b = res?.body?.data && Array.isArray(res?.body?.data?.list) ? res.body.data : res?.body ?? {};
    const specialId = resolveCommentPoolId(b);
    const hotList: any[] = page === 1 && Array.isArray(b.weightList) ? b.weightList : [];
    const mainList: any[] = Array.isArray(b.list) ? b.list : [];
    const seen = new Set<string>();
    const comments: SongComment[] = [];
    for (const raw of [...hotList, ...mainList]) {
      if (!raw || typeof raw !== 'object') continue;
      const item = normalizeCommentItem(raw, specialId || '');
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      comments.push(item);
    }
    const classifies: CommentClassifyTag[] = Array.isArray(b.classify_list)
      ? b.classify_list
          .map((c: any) => ({
            id: String(c.type_id ?? c.id ?? '').trim(),
            name: String(c.type_name ?? c.name ?? '').trim(),
            count: Number(c.count ?? c.num ?? 0) || undefined,
          }))
          .filter((c: CommentClassifyTag) => Boolean(c.id && c.name))
      : [];
    const hotwords: CommentHotwordTag[] = Array.isArray(b.hot_word_list)
      ? b.hot_word_list
          .map((w: any) => ({
            word: String(typeof w === 'string' ? w : w?.content ?? w?.word ?? w?.hot_word ?? w?.name ?? '').trim(),
            count: Number(w?.count ?? w?.num ?? 0) || undefined,
          }))
          .filter((w: CommentHotwordTag) => Boolean(w.word))
      : [];
    const total = Number(b.count ?? comments.length) || 0;
    return {
      comments,
      total,
      hasMore: mainList.length >= pagesize && page * pagesize < Math.max(total, page * pagesize + 1),
      specialId,
      classifies,
      hotwords,
    };
  },

  async getSongCommentsRanked(
    mixSongId: number,
    rank: 'hot' | 'newest',
    page = 1,
    pagesize = 25,
  ): Promise<SongCommentsPage> {
    const route = rank === 'hot' ? '/comment/music/hot' : '/comment/music/newest';
    const res = await callKugouRoute(route, { mixsongid: mixSongId, page, pagesize });
    const b = res?.body?.data && Array.isArray(res?.body?.data?.list) ? res.body.data : res?.body ?? {};
    const specialId = resolveCommentPoolId(b);
    const mainList: any[] = Array.isArray(b.list) ? b.list : [];
    const comments = mainList.map((raw) => normalizeCommentItem(raw, specialId || ''));
    const total = Number(b.count ?? comments.length) || 0;
    return {
      comments,
      total,
      hasMore: mainList.length >= pagesize && page * pagesize < Math.max(total, page * pagesize + 1),
      specialId,
      classifies: [],
      hotwords: [],
    };
  },

  async getSongCommentsByClassify(
    mixSongId: number,
    typeId: string,
    sort: 1 | 2 = 1,
    page = 1,
    pagesize = 25,
  ): Promise<SongCommentsPage> {
    const res = await callKugouRoute('/comment/music/classify', {
      mixsongid: mixSongId,
      type_id: typeId,
      sort,
      page,
      pagesize,
    });
    const b = res?.body?.data && Array.isArray(res?.body?.data?.list) ? res.body.data : res?.body ?? {};
    const specialId = resolveCommentPoolId(b);
    const mainList: any[] = Array.isArray(b.list) ? b.list : [];
    const comments = mainList.map((raw) => normalizeCommentItem(raw, specialId || ''));
    const total = Number(b.count ?? comments.length) || 0;
    return {
      comments,
      total,
      hasMore: mainList.length >= pagesize,
      specialId,
      classifies: [],
      hotwords: [],
    };
  },

  async getSongCommentsByHotword(
    mixSongId: number,
    hotWord: string,
    page = 1,
    pagesize = 25,
  ): Promise<SongCommentsPage> {
    const res = await callKugouRoute('/comment/music/hotword', {
      mixsongid: mixSongId,
      hot_word: hotWord,
      page,
      pagesize,
    });
    const b = res?.body?.data && Array.isArray(res?.body?.data?.list) ? res.body.data : res?.body ?? {};
    const specialId = resolveCommentPoolId(b);
    const mainList: any[] = Array.isArray(b.list) ? b.list : [];
    const comments = mainList.map((raw) => normalizeCommentItem(raw, specialId || ''));
    const total = Number(b.count ?? comments.length) || 0;
    return {
      comments,
      total,
      hasMore: mainList.length >= pagesize,
      specialId,
      classifies: [],
      hotwords: [],
    };
  },

  async getCommentFloorReplies(
    options: { specialId: string; tid: string; mixSongId?: number; page?: number; pagesize?: number },
  ): Promise<{ replies: SongComment[]; hasMore: boolean }> {
    const page = options.page || 1;
    const pagesize = options.pagesize || 20;
    const res = await callKugouRoute('/comment/floor', {
      special_id: options.specialId,
      tid: options.tid,
      mixsongid: options.mixSongId,
      page,
      pagesize,
    });
    const b = res?.body?.data && Array.isArray(res?.body?.data?.list) ? res.body.data : res?.body ?? {};
    const list: any[] = Array.isArray(b.list) ? b.list : [];
    const replies = list.map((raw) => normalizeCommentItem(raw, options.specialId));
    return { replies, hasMore: list.length >= pagesize };
  },

  async sendSongComment(options: {
    mixSongId?: number;
    specialId?: string;
    songName?: string;
    content: string;
  }): Promise<{ ok: boolean; message?: string }> {
    const res = await callKugouRoute('/comment/music/send', {
      mixsongid: options.mixSongId,
      special_id: options.specialId,
      name: options.songName,
      content: options.content.trim(),
    });
    const b = res?.body ?? {};
    const ok = Number(b.status ?? 0) === 1 || Number(b.err_code ?? b.error_code ?? -1) === 0;
    return {
      ok,
      message: String(b.msg ?? b.error ?? b.errmsg ?? '').trim() || undefined,
    };
  },

  async sendFloorReply(options: {
    specialId: string;
    tid: string;
    songName?: string;
    content: string;
    replyUserName?: string;
    replyContent?: string;
  }): Promise<{ ok: boolean; message?: string }> {
    const res = await callKugouRoute('/comment/floor/send', {
      special_id: options.specialId,
      tid: options.tid,
      name: options.songName,
      content: options.content.trim(),
      reply_user_name: options.replyUserName,
      reply_content: options.replyContent,
    });
    const b = res?.body ?? {};
    const ok = Number(b.status ?? 0) === 1 || Number(b.err_code ?? b.error_code ?? -1) === 0;
    return {
      ok,
      message: String(b.msg ?? b.error ?? b.errmsg ?? '').trim() || undefined,
    };
  },

  async toggleCommentLike(options: {
    specialId: string;
    commentId: string;
    liked?: boolean;
  }): Promise<{ ok: boolean; isLiked?: boolean; message?: string }> {
    const auth = activeAuth;
    if (!auth?.token || !auth?.userid) {
      return { ok: false, message: '請先登入酷狗帳號' };
    }
    const specialId = String(options.specialId || '').trim();
    const commentId = String(options.commentId || '').trim();
    if (!specialId || !commentId) {
      return { ok: false, message: '評論引數缺失' };
    }
    const dev = await initKugouEngine();
    const callOnce = async (): Promise<Record<string, any> | null> => {
      const ts = String(Math.floor(Date.now() / 1000));
      const assign = buildCommentLikeAssign(KUGOU_COMMENT_SONG_CODE, ts);
      const q = new URLSearchParams({
        childrenid: specialId,
        object: commentId,
        assign,
        kugouid: String(auth.userid),
        appid: '3116',
        clienttoken: String(auth.token),
        mid: dev.mid || '',
        timestamp: ts,
        modulecode: KUGOU_COMMENT_SONG_CODE,
        format: 'jsonp',
        from: 'phone',
      });
      const res = await nativeHttpRequest({
        method: 'GET',
        url: `${KUGOU_COMMENT_LIKE_HOST}/like/handlelike?${q.toString()}`,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Referer: 'https://www.kugou.com/',
          Cookie: `kg_mid=${dev.mid || ''}; kg_dfid=${dev.dfid || '-'}`,
        },
        readTimeoutMs: 12000,
      });
      const raw = (res.body || '').trim();
      if (!raw) return null;
      const jsonText = raw.startsWith('{') ? raw : raw.replace(/^[^(]*\(/, '').replace(/\);?\s*$/, '');
      try {
        return JSON.parse(jsonText) as Record<string, any>;
      } catch {
        return null;
      }
    };

    try {
      let json = await callOnce();
      if (!json || Number(json.status) !== 1 || Number(json.err_code ?? 0) !== 0) {
        return {
          ok: false,
          message: String(json?.msg ?? json?.message ?? '').trim() || '點贊失敗',
        };
      }
      let isLiked = Number(json.islike) === 1;
      if (typeof options.liked === 'boolean' && isLiked !== options.liked) {
        json = await callOnce();
        if (json && Number(json.status) === 1 && Number(json.err_code ?? 0) === 0) {
          isLiked = Number(json.islike) === 1;
        }
      }
      return { ok: true, isLiked, message: String(json?.msg ?? '').trim() || undefined };
    } catch (e: any) {
      return { ok: false, message: e?.message || '點贊失敗' };
    }
  },

  async getSongClimax(hash: string, durationMs = 0): Promise<SongClimaxRange | null> {
    if (!hash) return null;
    try {
      const res = await callKugouRoute('/song/climax', { hash });
      return normalizeClimaxRange(res?.body, durationMs);
    } catch {
      return null;
    }
  },

  async getSearchSuggest(keywords: string): Promise<string[]> {
    if (!keywords.trim()) return [];
    const res = await callKugouRoute('/search/suggest', { keywords });
    const groups = res?.body?.data ?? [];
    if (!Array.isArray(groups)) return [];
    const out: string[] = [];
    for (const g of groups) {
      const records = g?.RecordDatas ?? [];
      for (const r of records) {
        if (r?.HintInfo) out.push(String(r.HintInfo));
      }
    }
    return Array.from(new Set(out)).slice(0, 10);
  },

  async getUserPlaylists(): Promise<PlaylistSummary[]> {
    const parseRows = (res: KugouApiResponse): PlaylistSummary[] => {
      const totalVer = Number(res?.body?.data?.total_ver ?? 0) || 0;
      const list = res?.body?.data?.info ?? [];
      if (!Array.isArray(list)) return [];
      const activeUid = activeAuth?.userid || '';
      return list
        .filter((item: any) => item && !item.is_drop && item.name)
        .map((item: any) => {
          const { isFavorite, isOwner, isPrivate } = classifyUserPlaylistOwnership(item, activeUid);
          return {
            id: String(item.listid ?? item.global_collection_id ?? ''),
            listId: item.listid ? String(item.listid) : undefined,
            globalCollectionId: String(item.global_collection_id ?? ''),
            name: String(item.name || '未命名播放清單'),
            coverUrl: fixCoverUrl(item.pic || item.img, 400),
            trackCount: Number(item.count ?? 0),
            creator: String(item.list_create_username ?? ''),
            description: String(item.intro ?? ''),
            isFavorite,
            isOwner,
            isPrivate,
            totalVer,
            createUserId: item.list_create_userid ? String(item.list_create_userid) : undefined,
            createListId: item.list_create_listid ? String(item.list_create_listid) : undefined,
          };
        });
    };

    try {
      const res = await callCloudlistWithSelfHeal('/user/playlist', { page: 1, pagesize: 100 });
      const parsed = parseRows(res);
      if (parsed.length > 0) return parsed;
      // Fallback: some KuGou accounts reject large pagesize=100; retry with official pagesize=30
      const fallbackRes = await callCloudlistWithSelfHeal('/user/playlist', { page: 1, pagesize: 30 });
      return parseRows(fallbackRes);
    } catch (err: any) {
      const info = extractKugouErrorInfo(err);
      throw new Error(info.message || '同步雲端播放清單失敗');
    }
  },

  async createPlaylist(
    name: string,
    isPrivate = false,
  ): Promise<{ ok: boolean; listId?: string; globalCollectionId?: string; message?: string }> {
    const cleanName = name.trim();
    if (!cleanName) return { ok: false, message: '播放清單名稱不能為空' };
    try {
      const res = await callCloudlistWithSelfHeal('/playlist/add', {
        name: cleanName,
        type: 0,
        source: 1,
        is_pri: isPrivate ? 1 : 0,
      });
      const b = res?.body ?? {};
      const ok = Number(b.status ?? 0) === 1 || Number(b.error_code ?? b.errcode ?? -1) === 0;
      const info = b.data?.info ?? b.data ?? {};
      return {
        ok,
        listId: info?.listid ? String(info.listid) : undefined,
        globalCollectionId: info?.global_collection_id ? String(info.global_collection_id) : undefined,
        message: String(b.error ?? b.errmsg ?? b.msg ?? '').trim() || undefined,
      };
    } catch (err: any) {
      const info = extractKugouErrorInfo(err);
      return {
        ok: false,
        message: info.message || '建立播放清單失敗，請重新登入後重試',
      };
    }
  },

  async collectPlaylist(options: {
    name: string;
    globalCollectionId: string;
    createUserId?: string;
    createListId?: string;
  }): Promise<{ ok: boolean; listId?: string; message?: string }> {
    let createUserId = options.createUserId || '';
    let createListId = options.createListId || '';
    let name = options.name.trim() || '收藏播放清單';

    // Fallback to /playlist/detail when creator metadata wasn't supplied in route query
    if ((!createUserId || !createListId) && options.globalCollectionId) {
      try {
        const detailRes = await callKugouRoute('/playlist/detail', { ids: options.globalCollectionId });
        const raw = detailRes?.body?.data;
        const info = Array.isArray(raw) ? raw[0] : raw;
        if (info && typeof info === 'object') {
          if (!createUserId && info.list_create_userid) createUserId = String(info.list_create_userid);
          if (!createListId && info.list_create_listid) createListId = String(info.list_create_listid);
          if ((!options.name || options.name === '歌单' || options.name === '播放清單') && info.name) name = String(info.name);
        }
      } catch {
        // continue with available params
      }
    }

    const res = await callKugouRoute('/playlist/add', {
      name,
      type: 1,
      source: 1,
      list_create_userid: createUserId ? Number(createUserId) : undefined,
      list_create_listid: createListId ? Number(createListId) : undefined,
      list_create_gid: options.globalCollectionId || '',
    });
    const b = res?.body ?? {};
    const ok = Number(b.status ?? 0) === 1 || Number(b.error_code ?? b.errcode ?? -1) === 0;
    const info = b.data?.info ?? b.data ?? {};
    return {
      ok,
      listId: info?.listid ? String(info.listid) : undefined,
      message: String(b.error ?? b.errmsg ?? b.msg ?? '').trim() || undefined,
    };
  },

  async updatePlaylist(options: {
    listId: string;
    name?: string;
    intro?: string;
    totalVer?: number;
  }): Promise<{ ok: boolean; message?: string }> {
    const res = await callKugouRoute('/playlist/update', {
      listid: Number(options.listId),
      total_ver: Number(options.totalVer || 0),
      type: 0,
      name: options.name?.trim() || undefined,
      intro: options.intro ?? '',
    });
    const b = res?.body ?? {};
    const ok = Number(b.status ?? 0) === 1 || Number(b.error_code ?? b.errcode ?? -1) === 0;
    return {
      ok,
      message: String(b.error ?? b.errmsg ?? b.msg ?? '').trim() || undefined,
    };
  },

  async deletePlaylist(listId: string): Promise<{ ok: boolean; message?: string }> {
    const res = await callKugouRoute('/playlist/del', { listid: Number(listId) });
    const b = res?.body ?? {};
    const ok =
      res?.status === 200 &&
      (Number(b.status ?? 0) === 1 || Number(b.error_code ?? b.errcode ?? -1) === 0);
    return {
      ok,
      message: String(b.error ?? b.errmsg ?? b.msg ?? '').trim() || undefined,
    };
  },

  async getPlaylistTracksPaged(options: {
    globalCollectionId?: string;
    listId?: string;
    page?: number;
    pagesize?: number;
  }): Promise<{ songs: Song[]; total: number; hasMore: boolean; pageSizeReturned: number }> {
    const page = Math.max(1, Number(options.page || 1));
    const pagesize = Math.max(10, Math.min(300, Number(options.pagesize || 300)));

    // 1. Personal cloud playlist v3 API (supports `listid`, returns `fileid`, cover & up to 300/page!)
    if (options.listId) {
      try {
        const res = await callKugouRoute('/playlist/track/all/new', {
          listid: options.listId,
          page,
          pagesize,
        });
        const data = res?.body?.data ?? {};
        const list = data.songs ?? data.info ?? [];
        const total = Number(data.count ?? data.total ?? 0);
        if (Array.isArray(list) && (list.length > 0 || page > 1)) {
          const songs = list.map(normalizeSong);
          // Layer 2: KuGou personal cloud endpoint (/v4/get_list_all_file_v3) sometimes omits albuminfo.name.
          // If >80% of this page lacks album names and we have globalCollectionId, merge album metadata from /playlist/track/all.
          const missingAlbumCount = songs.filter((s) => !s.album).length;
          if (options.globalCollectionId && songs.length > 0 && missingAlbumCount / songs.length > 0.8) {
            try {
              const pubRes = await callKugouRoute('/playlist/track/all', {
                id: options.globalCollectionId,
                page,
                pagesize,
              });
              const pubData = pubRes?.body?.data ?? {};
              const pubList = pubData.songs ?? pubData.info ?? [];
              if (Array.isArray(pubList) && pubList.length > 0) {
                const byHash = new Map<string, { album: string; albumId?: string }>();
                const byMix = new Map<number, { album: string; albumId?: string }>();
                for (const rawItem of pubList) {
                  const norm = normalizeSong(rawItem);
                  if (!norm.album && !norm.albumId) continue;
                  const meta = { album: norm.album, albumId: norm.albumId };
                  if (norm.hash) byHash.set(norm.hash.toLowerCase(), meta);
                  if (norm.mixSongId) byMix.set(norm.mixSongId, meta);
                }
                for (const s of songs) {
                  if (s.album) continue;
                  const hit =
                    (s.hash && byHash.get(s.hash.toLowerCase())) ||
                    (s.mixSongId ? byMix.get(s.mixSongId) : undefined);
                  if (hit) {
                    if (hit.album) s.album = hit.album;
                    if (!s.albumId && hit.albumId) s.albumId = hit.albumId;
                  }
                }
              }
            } catch {
              // ignore enrichment errors; Layer 3 batch privilege/lite will fill any remaining gaps
            }
          }
          const hasMore = total > 0 ? page * pagesize < total && songs.length > 0 : songs.length >= Math.min(pagesize, 50);
          return { songs, total, hasMore, pageSizeReturned: songs.length };
        }
      } catch {
        // fallback to public collection endpoint
      }
    }

    // 2. Public / collected playlist endpoint using `global_collection_id`
    const targetId = options.globalCollectionId || options.listId || '';
    if (!targetId) {
      return { songs: [], total: 0, hasMore: false, pageSizeReturned: 0 };
    }
    const res = await callKugouRoute('/playlist/track/all', { id: targetId, page, pagesize });
    const data = res?.body?.data ?? {};
    const list = data.songs ?? data.info ?? [];
    const total = Number(data.count ?? data.total ?? 0);
    const songs = Array.isArray(list) ? list.map(normalizeSong) : [];
    const hasMore = total > 0 ? page * pagesize < total && songs.length > 0 : songs.length >= Math.min(pagesize, 50);
    return { songs, total, hasMore, pageSizeReturned: songs.length };
  },

  async getPlaylistTracks(globalCollectionId: string, page = 1, pagesize = 100, listId?: string): Promise<Song[]> {
    const res = await this.getPlaylistTracksPaged({ globalCollectionId, listId, page, pagesize });
    return res.songs;
  },

  async fetchAllPlaylistTracks(
    options: {
      globalCollectionId?: string;
      listId?: string;
      expectedCount?: number;
      maxPages?: number;
      signal?: { aborted: boolean };
      onProgress?: (accumulated: Song[], total: number, done: boolean) => void;
    },
  ): Promise<{ songs: Song[]; total: number }> {
    const pageSize = 200;
    const maxPages = options.maxPages ?? 40; // up to 5,000+ tracks safely even if server caps 100/page
    const accumulated: Song[] = [];
    const seenKeys = new Set<string>();
    let total = Math.max(0, options.expectedCount ?? 0);

    for (let page = 1; page <= maxPages; page += 1) {
      if (options.signal?.aborted) break;
      const res = await this.getPlaylistTracksPaged({
        globalCollectionId: options.globalCollectionId,
        listId: options.listId,
        page,
        pagesize: pageSize,
      });
      if (options.signal?.aborted) break;

      if (res.total > total) total = res.total;
      let addedInPage = 0;
      for (const s of res.songs) {
        const key = s.fileId ? `f:${s.fileId}` : s.hash ? `h:${s.hash.toLowerCase()}` : `i:${s.id}:${s.title}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        accumulated.push(s);
        addedInPage += 1;
      }

      const reachedTotal = total > 0 && accumulated.length >= total;
      const isDone =
        res.songs.length === 0 ||
        addedInPage === 0 ||
        reachedTotal ||
        (!res.hasMore && (total === 0 || accumulated.length >= total)) ||
        page === maxPages;

      options.onProgress?.([...accumulated], Math.max(total, accumulated.length), isDone);
      if (isDone) break;
    }

    return { songs: accumulated, total: Math.max(total, accumulated.length) };
  },

  async addTracksToPlaylist(listid: string, songs: Song[]) {
    const data = formatPlaylistTrackAddPayload(songs);
    if (!data) return null;
    const res = await callKugouRoute('/playlist/tracks/add', { listid, data });
    notifyIfAuthExpired(res);
    return res;
  },

  async removeTracksFromPlaylist(listid: string, fileids: number[]) {
    const clean = fileids.filter((id) => Number.isFinite(id) && id > 0);
    if (!clean.length) return null;
    const res = await callKugouRoute('/playlist/tracks/del', { listid, fileids: clean.join(',') });
    notifyIfAuthExpired(res);
    return res;
  },

  async enrichSongsAlbumMetadata(
    songs: Song[],
    options?: {
      signal?: { aborted: boolean };
      batchSize?: number;
      maxTracks?: number;
      onBatch?: (updates: Map<string, { album: string; albumId?: string }>) => void;
    },
  ): Promise<number> {
    const batchSize = Math.max(10, Math.min(50, Number(options?.batchSize || 45)));
    const maxTracks = Math.max(batchSize, Number(options?.maxTracks || 600));
    const missing = songs
      .filter((s) => !s.album && Boolean(s.hash))
      .slice(0, maxTracks);
    if (!missing.length) return 0;

    let enrichedTotal = 0;
    for (let i = 0; i < missing.length; i += batchSize) {
      if (options?.signal?.aborted) break;
      const chunk = missing.slice(i, i + batchSize);
      const hashes = chunk.map((s) => String(s.hash || '').trim()).filter(Boolean);
      if (!hashes.length) continue;
      const albumIds = chunk.map((s) => (s.albumId && s.albumId !== '0' ? s.albumId : '0'));
      try {
        const res = await callKugouRoute('/privilege/lite', {
          hash: hashes.join(','),
          album_id: albumIds.join(','),
          qualities: '128',
        });
        if (options?.signal?.aborted) break;
        const updates = new Map<string, { album: string; albumId?: string }>();
        const qvList = Array.isArray(res?.body?.quality_vip) ? res.body.quality_vip : [];
        const dataList = Array.isArray(res?.body?.data) ? res.body.data : [];

        for (const item of qvList) {
          const h = String(item?.hash || '').trim().toLowerCase();
          const albumName = String(item?.albumname ?? item?.album_name ?? '').trim();
          const aid = item?.album_id && String(item.album_id) !== '0' ? String(item.album_id) : undefined;
          if (h && (albumName || aid)) {
            updates.set(h, { album: albumName, albumId: aid });
          }
        }
        for (const item of dataList) {
          const h = String(item?.hash || '').trim().toLowerCase();
          if (!h) continue;
          const prev = updates.get(h);
          const albumName = String(
            prev?.album || item?.albumname || item?.album_name || item?.albuminfo?.name || '',
          ).trim();
          const rawAid = prev?.albumId || item?.album_id || item?.recommend_album_id || '';
          const aid = rawAid && String(rawAid) !== '0' ? String(rawAid) : undefined;
          if (albumName || aid) {
            updates.set(h, { album: albumName, albumId: aid });
          }
        }

        if (updates.size > 0) {
          enrichedTotal += updates.size;
          options?.onBatch?.(updates);
        }
      } catch {
        // continue gracefully to next chunk
      }
    }
    return enrichedTotal;
  },

  async getSongPrivilegeLite(hash: string, albumId?: string) {
    const params: Record<string, unknown> = { hash };
    if (albumId) params.album_id = albumId;
    return callKugouRoute('/privilege/lite', params);
  },

  async getSongUrl(
    hash: string,
    quality = '',
    options?: boolean | { freePart?: boolean; albumId?: string | number; albumAudioId?: number; ppageId?: string },
  ) {
    const params: Record<string, unknown> = { hash };
    if (quality) params.quality = quality;
    if (typeof options === 'boolean') {
      if (options) params.free_part = 1;
    } else if (options) {
      if (options.freePart) params.free_part = 1;
      if (options.albumId) params.album_id = options.albumId;
      if (options.albumAudioId) params.album_audio_id = options.albumAudioId;
      if (options.ppageId) params.ppage_id = options.ppageId;
    }
    return callKugouRoute('/song/url', params);
  },

  async getSongUrlNew(hash: string, quality = '', options?: { albumAudioId?: number }) {
    const params: Record<string, unknown> = { hash, quality };
    if (options?.albumAudioId) params.album_audio_id = options.albumAudioId;
    return callKugouRoute('/song/url/new', params);
  },

  async matchAccompanyTrack(song: {
    hash?: string;
    title?: string;
    artist?: string;
    mixSongId?: number;
  }): Promise<{ hash: string; songId?: string; durationMs?: number; remark?: string } | null> {
    const cleanHash = String(song?.hash || '').trim();
    if (!cleanHash) return null;
    const fileName = song.artist && song.title ? `${song.artist} - ${song.title}` : song.title || '';
    try {
      const res = await callKugouRoute('/audio/accompany/matching', {
        hash: cleanHash,
        fileName,
        mixId: song.mixSongId || 0,
      });
      const data = res?.body?.data;
      const accompHash = String(data?.hash || '').trim();
      if (!accompHash || accompHash.length < 16) return null;
      return {
        hash: accompHash,
        songId: data?.songid ? String(data.songid) : undefined,
        durationMs: Number(data?.duration || 0) || undefined,
        remark: String(data?.remark || '').trim() || undefined,
      };
    } catch {
      return null;
    }
  },

  async getMagicSongUrl(
    hash: string,
    quality = '',
    options?: { freePart?: boolean; albumId?: string | number; albumAudioId?: number },
  ) {
    const stdDev = await initStandardDeviceIdentity();
    const params: Record<string, unknown> = {
      hash,
      _stdDfid: stdDev.dfid,
      _stdMid: stdDev.mid,
    };
    if (quality) params.quality = quality;
    if (options?.freePart) params.free_part = 1;
    if (options?.albumId) params.album_id = options.albumId;
    if (options?.albumAudioId) params.album_audio_id = options.albumAudioId;
    return callKugouRoute('/song/url/magic', params, { skipAuth: true, skipVerification: true });
  },

  async resolveSongEffectUrl(
    song: {
      hash?: string;
      title?: string;
      artist?: string;
      albumId?: string;
      mixSongId?: number;
    },
    effectId: 'accompany' | 'vocal' | 'piano' | 'subwoofer' | 'ancient' | 'surnay' | 'dj',
  ): Promise<{
    url: string;
    kind: 'magic_mkv' | 'magic_stream';
    audioTrackIndex: number;
    label: string;
  } | null> {
    const cleanHash = String(song?.hash || '').trim();
    if (!cleanHash) return null;

    const EFFECT_SPEC: Record<
      'accompany' | 'vocal' | 'piano' | 'subwoofer' | 'ancient' | 'surnay' | 'dj',
      {
        apiEffect: 'acappella' | 'piano' | 'subwoofer' | 'ancient' | 'surnay' | 'dj';
        kind: 'magic_mkv' | 'magic_stream';
        audioTrackIndex: number;
        label: string;
      }
    > = {
      accompany: { apiEffect: 'acappella', kind: 'magic_mkv', audioTrackIndex: 0, label: '伴奏' },
      vocal: { apiEffect: 'acappella', kind: 'magic_mkv', audioTrackIndex: 1, label: '人聲' },
      piano: { apiEffect: 'piano', kind: 'magic_stream', audioTrackIndex: -1, label: '鋼琴' },
      subwoofer: { apiEffect: 'subwoofer', kind: 'magic_stream', audioTrackIndex: -1, label: '骨笛' },
      ancient: { apiEffect: 'ancient', kind: 'magic_stream', audioTrackIndex: -1, label: '尤克里裡' },
      surnay: { apiEffect: 'surnay', kind: 'magic_stream', audioTrackIndex: -1, label: '嗩吶' },
      dj: { apiEffect: 'dj', kind: 'magic_stream', audioTrackIndex: -1, label: 'DJ' },
    };

    const spec = EFFECT_SPEC[effectId];
    if (!spec) return null;

    const cacheKey = `${cleanHash.toLowerCase()}:${spec.apiEffect}`;
    const cached = songEffectStreamCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < SONG_EFFECT_CACHE_TTL_MS) {
      return {
        url: cached.url,
        kind: spec.kind,
        audioTrackIndex: spec.audioTrackIndex,
        label: spec.label,
      };
    }

    const urlOpts = {
      albumId: song.albumId && song.albumId !== '0' ? song.albumId : undefined,
      albumAudioId: song.mixSongId || undefined,
    };

    // EchoMusic strategy: avoid KTV scoring remake matching; use pure cloud magic_* stem tracks.
    // Check relate_goods for a dedicated effect hash first, then fall back to main hash on magic_*.
    const candidateHashes: string[] = [];
    let privTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      const privRes = await Promise.race([
        this.getSongPrivilegeLite(cleanHash, song.albumId),
        new Promise<null>((resolve) => {
          privTimer = setTimeout(() => resolve(null), 2500);
        }),
      ]);
      const firstData = Array.isArray(privRes?.body?.data) ? privRes.body.data[0] : privRes?.body?.data;
      const goods = Array.isArray(firstData?.relate_goods) ? firstData.relate_goods : [];
      const targetKey = `magic_${spec.apiEffect}`;
      for (const g of goods) {
        const q = String(g?.quality || '').trim().toLowerCase();
        const h = String(g?.hash || '').trim();
        const size = Number(g?.info?.filesize ?? g?.filesize ?? 1);
        if (h.length >= 16 && size !== 0 && (q === targetKey || q === spec.apiEffect)) {
          candidateHashes.push(h);
          break;
        }
      }
    } catch {
      // privilege lookup is best-effort; still query main hash directly
    } finally {
      if (privTimer) clearTimeout(privTimer);
    }
    if (!candidateHashes.some((h) => h.toLowerCase() === cleanHash.toLowerCase())) {
      candidateHashes.push(cleanHash);
    }

    for (const targetHash of candidateHashes) {
      try {
        const res = await this.getMagicSongUrl(targetHash, spec.apiEffect, urlOpts);
        const status = Number(res?.body?.status ?? 1);
        const url = extractUrlsFromPayload(res?.body)[0];
        if (url && status === 1) {
          songEffectStreamCache.set(cacheKey, { url, cachedAt: Date.now() });
          if (songEffectStreamCache.size > 80) {
            const oldestKey = songEffectStreamCache.keys().next().value;
            if (oldestKey) songEffectStreamCache.delete(oldestKey);
          }
          return {
            url,
            kind: spec.kind,
            audioTrackIndex: spec.audioTrackIndex,
            label: spec.label,
          };
        }
      } catch {
        // try next candidate hash
      }
    }
    return null;
  },

  async matchAudioPcm(pcmBytes: Uint8Array): Promise<AudioMatchResult[]> {
    if (!pcmBytes || pcmBytes.byteLength < 1024) return [];
    const buf = Buffer.from(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength);
    const res = await callKugouRoute('/audio/match', { data: buf });
    const rawList = Array.isArray(res?.body?.data) ? res.body.data : [];
    const out: AudioMatchResult[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const hash = String(item.hash || item.hash_128 || item.hash_320 || '').trim();
      const title = String(item.songname || '').trim();
      if (!hash || !title) continue;
      const suffix = String(item.songNameSuffix || '').trim();
      const albumArr = Array.isArray(item.album) ? item.album : [];
      const firstAlbum = albumArr[0] || {};
      out.push({
        title: suffix ? `${title}${suffix}` : title,
        artist: String(item.singername || '').trim() || '未知歌手',
        album: String(firstAlbum.albumname || '').trim(),
        albumId: String(firstAlbum.album_id || '0'),
        hash,
        hash128: String(item.hash_128 || '').trim(),
        hash320: String(item.hash_320 || '').trim(),
        mixSongId: Number(item.mixsongid || 0),
        coverUrl: fixCoverUrl(String(item.union_cover || ''), 480),
        durationMs: Number(item.timelength_128 || 0),
        dist: Number(item.dist || 0),
      });
    }
    return out;
  },

  async getArtistSpatialEffects(page = 1, pagesize = 40): Promise<SpatialEffectItem[]> {
    const res = await callKugouRoute('/effects/artist', { page, pagesize });
    const rows = Array.isArray(res?.body?.data) ? res.body.data : [];
    const out: SpatialEffectItem[] = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const urls = collectSoundUrls(row.sound_bk, row.sound);
      if (!urls.length || !row.id) continue;
      out.push({
        id: `artist_${String(row.id)}`,
        name: String(row.name || '歌手音效').trim(),
        creator: String(row.singername || row.author || '官方調音').trim() || '官方調音',
        userCount: Number(row.user_count || 0),
        irsUrl: urls[0],
        irsUrls: urls,
        iconUrl: pickSafeSpatialIcon(row.icon_url, row.author_header, row.playlist_v20_icon),
        intro: String(row.intro || '').trim() || undefined,
        source: 'artist',
      });
    }
    return out;
  },

  async getMarketplaceSpatialEffects(options?: {
    sort?: 1 | 2 | 3;
    page?: number;
    pagesize?: number;
  }): Promise<{ items: SpatialEffectItem[]; total: number }> {
    const sort = options?.sort ?? 2; // 2=推荐, 3=最热, 1=最新
    const page = options?.page ?? 1;
    const pagesize = options?.pagesize ?? 30;
    const res = await callKugouRoute('/effects/market', { classify: 3, sort, page, pagesize });
    const rows = Array.isArray(res?.body?.data) ? res.body.data : [];
    const total = Number(res?.body?.total || rows.length || 0);
    const items: SpatialEffectItem[] = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const urls = collectSoundUrls(row.sound_bk, row.sound);
      if (!urls.length || !row.id) continue;
      const tags = Array.isArray(row.label)
        ? row.label.map((t: unknown) => String(t || '').trim()).filter(Boolean).slice(0, 3)
        : [];
      items.push({
        id: `market_${String(row.id)}`,
        name: String(row.name || '空間音效').trim(),
        creator: String(row.author || '調音創作者').trim() || '調音創作者',
        userCount: Number(row.user_count || 0),
        irsUrl: urls[0],
        irsUrls: urls,
        iconUrl: pickSafeSpatialIcon(row.author_header, row.icon_url),
        intro: String(row.intro || '').trim() || undefined,
        tags,
        source: 'market',
      });
    }
    return { items, total };
  },

  async getCommonHeadphoneEffect(): Promise<SpatialEffectItem | null> {
    const res = await callKugouRoute('/effects/match', {});
    const sound = res?.body?.data?.common?.sound;
    if (!sound || !sound.id) return null;
    const urls = collectSoundUrls(sound.sound_bk, sound.sound);
    if (!urls.length) return null;
    return {
      id: `hp_common_${String(sound.id)}`,
      name: String(sound.name || '通用耳機增強').trim(),
      creator: '通用適配',
      userCount: Number(sound.vpf || 0),
      irsUrl: urls[0],
      irsUrls: urls,
      iconUrl: pickSafeSpatialIcon(sound.icon_url, sound.playlist_on_icon),
      source: 'headphone',
    };
  },

  async getHeadphoneBrands(page = 1, pagesize = 100): Promise<HeadphoneBrandItem[]> {
    const res = await callKugouRoute('/effects/brand', { page, pagesize });
    const rows = Array.isArray(res?.body?.data?.list) ? res.body.data.list : [];
    return rows
      .filter((r: any) => r && Number(r.brand_id) > 0)
      .map((r: any) => ({
        brandId: Number(r.brand_id),
        brand: String(r.brand || '').trim(),
        modelCount: Number(r.model_count || 0),
        logo: pickSafeSpatialIcon(r.logo) || '',
      }));
  },

  async getHeadphoneModels(brandId: number, page = 1, pagesize = 30): Promise<HeadphoneModelItem[]> {
    const res = await callKugouRoute('/effects/brand/detail', { brand_id: brandId, page, pagesize });
    const rows = Array.isArray(res?.body?.data?.list) ? res.body.data.list : [];
    return rows
      .filter((r: any) => r && Number(r.model_id) > 0)
      .map((r: any) => {
        const sound = r.sound;
        const urls = sound ? collectSoundUrls(sound.sound_bk, sound.sound) : [];
        return {
          modelId: Number(r.model_id),
          brandName: String(r.brand_name || '').trim(),
          model: String(r.model || '').trim(),
          modelIcon: fixCoverUrl(String(r.model_icon || ''), 240),
          effect:
            sound && urls.length
              ? {
                  id: `hp_${String(r.model_id)}_${String(sound.id || '0')}`,
                  name: String(sound.name || `${r.brand_name || ''} ${r.model || ''}`).trim(),
                  creator: String(r.brand_name || '耳機定製').trim(),
                  userCount: Number(sound.vpf || 0),
                  irsUrl: urls[0],
                  irsUrls: urls,
                  source: 'headphone' as const,
                }
              : null,
        };
      });
  },

  async searchLyric(keyword: string, hash: string, durationMs?: number) {
    return callKugouRoute('/search/lyric', {
      keywords: keyword,
      hash,
      timelength: durationMs || undefined,
    });
  },

  async downloadLyric(id: string, accesskey: string, fmt: 'krc' | 'lrc' = 'krc') {
    return callKugouRoute('/lyric', { id, accesskey, fmt, decode: false });
  },

  async getUserHistory(): Promise<Song[]> {
    const res = await callKugouRoute('/user/history');
    const list = res?.body?.data?.songs ?? res?.body?.data?.info ?? [];
    return Array.isArray(list) ? list.map(normalizeSong) : [];
  },

  // ---- VIP Claim Endpoints ----
  async claimDayVip(receiveDay: string, authOverride?: { token: string; userid: string }) {
    return callKugouRoute('/youth/day/vip', { receive_day: receiveDay }, { authOverride });
  },

  async upgradeDayVip(authOverride?: { token: string; userid: string }) {
    return callKugouRoute('/youth/day/vip/upgrade', {}, { authOverride });
  },

  async claimConceptAd(authOverride?: { token: string; userid: string }) {
    return callKugouRoute('/youth/vip', {}, { authOverride });
  },

  async reportListeningEvent(
    payload: { event: 'start' | 'end'; mixsongid: number; duration: number },
    authOverride?: { token: string; userid: string },
  ) {
    return callKugouRoute(
      '/user/listen/report',
      {
        event: payload.event,
        mixsongid: payload.mixsongid,
        duration: payload.duration,
        state: '完整播放',
      },
      { authOverride },
    );
  },

  async uploadPlayHistory(mxid: number, authOverride?: { token: string; userid: string }) {
    return callKugouRoute('/playhistory/upload', { mxid }, { authOverride });
  },

  async reportListenTime(
    payload: { d_sec: number; diff_sec: number },
    authOverride?: { token: string; userid: string },
  ) {
    return callKugouRoute('/user/grade/info', payload, { authOverride });
  },

  async reportYouthListenSong(mixsongid: number, authOverride?: { token: string; userid: string }) {
    return callKugouRoute('/youth/listen/song', { mixsongid }, { authOverride });
  },

  async getMonthVipRecord(authOverride?: { token: string; userid: string }) {
    return callKugouRoute('/youth/month/vip/record', {}, { authOverride });
  },

  // ---- EchoMusic × KuGou Ecosystem Extensions ----
  async getCloudSongs(
    page = 1,
    pagesize = 50,
  ): Promise<{
    songs: CloudSongItem[];
    total: number;
    hasMore: boolean;
    listVer: number;
    maxSizeBytes?: number;
    usedSizeBytes?: number;
  }> {
    const res = await callKugouRoute('/user/cloud', { page, pagesize });
    let rawBody: any = res?.body;
    if (typeof rawBody === 'string') {
      try {
        rawBody = JSON.parse(rawBody);
      } catch {
        rawBody = {};
      }
    }
    const data = rawBody?.data && typeof rawBody.data === 'object' ? rawBody.data : rawBody ?? {};
    const list = Array.isArray(data.list)
      ? data.list
      : Array.isArray(data.info)
        ? data.info
        : Array.isArray(rawBody?.list)
          ? rawBody.list
          : Array.isArray(rawBody?.info)
            ? rawBody.info
            : [];
    const songs: CloudSongItem[] = list.map((item: any) => {
      const base = normalizeSong({
        ...item,
        songname:
          item.name ||
          item.songname ||
          item.base?.songname ||
          item.filename ||
          '未知雲端硬碟音軌',
        singername:
          item.singer ||
          item.singername ||
          item.author_name ||
          item.base?.author_name ||
          '我的雲端硬碟',
        hash: item.hash || item.file_hash || item.audio_info?.hash || '',
        timelen: item.timelength ?? item.timelen ?? item.duration ?? item.audio_info?.timelength ?? 0,
        album_audio_id:
          item.album_audio_id ||
          item.mixsongid ||
          item.audio_id ||
          item.base?.album_audio_id ||
          0,
      });
      const kvId = String(item.kv_id ?? item.id ?? item.fileid ?? '');
      const cloudFileId = String(item.id ?? item.kv_id ?? item.fileid ?? '');
      return {
        ...base,
        isCloudTrack: true,
        sourceTag: '音樂雲端硬碟',
        cloudKvId: kvId || undefined,
        cloudFileId: cloudFileId || undefined,
        cloudHash: base.hash || undefined,
        kvId,
        fileId: Number(item.id ?? item.kv_id ?? item.fileid ?? 0) || base.fileId,
        fileSizeBytes: Number(item.size ?? item.filesize ?? item.audio_info?.filesize ?? 0) || undefined,
        uploadTime: String(item.addtime ?? item.upload_time ?? item.create_time ?? '').trim() || undefined,
      };
    });
    const total = Number(data.total ?? data.list_count ?? data.count ?? songs.length) || songs.length;
    const listVer = Number(data.list_ver ?? rawBody?.list_ver ?? 0) || 0;
    const explicitMore = data.has_next ?? data.has_more;
    const hasMore =
      typeof explicitMore === 'boolean'
        ? explicitMore && songs.length > 0
        : total > 0
          ? page * pagesize < total && songs.length > 0
          : songs.length >= pagesize;
    return {
      songs,
      total,
      hasMore,
      listVer,
      maxSizeBytes: Number(data.max_size ?? rawBody?.max_size ?? 0) || undefined,
      usedSizeBytes: Number(data.used_size ?? data.size ?? rawBody?.used_size ?? 0) || undefined,
    };
  },

  async fetchAllCloudSongs(options?: {
    pageSize?: number;
    maxPages?: number;
    signal?: { aborted: boolean };
    onProgress?: (accumulated: CloudSongItem[], total: number, done: boolean) => void;
  }): Promise<{
    songs: CloudSongItem[];
    total: number;
    listVer: number;
    maxSizeBytes?: number;
    usedSizeBytes?: number;
  }> {
    const pageSize = Math.max(20, Math.min(100, options?.pageSize ?? 100));
    const maxPages = Math.max(1, options?.maxPages ?? 25);
    const accumulated: CloudSongItem[] = [];
    const seen = new Set<string>();
    let total = 0;
    let listVer = 0;
    let maxSizeBytes: number | undefined;
    let usedSizeBytes: number | undefined;

    for (let page = 1; page <= maxPages; page += 1) {
      if (options?.signal?.aborted) break;
      const res = await this.getCloudSongs(page, pageSize);
      if (options?.signal?.aborted) break;

      if (res.total > total) total = res.total;
      if (res.listVer > 0) listVer = res.listVer;
      if (res.maxSizeBytes) maxSizeBytes = res.maxSizeBytes;
      if (res.usedSizeBytes) usedSizeBytes = res.usedSizeBytes;

      let addedInPage = 0;
      for (const s of res.songs) {
        const key = s.kvId
          ? `kv:${s.kvId}`
          : s.cloudFileId
            ? `cf:${s.cloudFileId}`
            : s.hash
              ? `h:${s.hash.toLowerCase()}`
              : `id:${s.id}:${s.title}`;
        if (seen.has(key)) continue;
        seen.add(key);
        accumulated.push(s);
        addedInPage += 1;
      }

      const reachedTotal = total > 0 && accumulated.length >= total;
      const isDone =
        res.songs.length === 0 ||
        addedInPage === 0 ||
        reachedTotal ||
        (!res.hasMore && (total === 0 || accumulated.length >= total)) ||
        page === maxPages;

      options?.onProgress?.([...accumulated], Math.max(total, accumulated.length), isDone);
      if (isDone) break;
    }

    return {
      songs: accumulated,
      total: Math.max(total, accumulated.length),
      listVer,
      maxSizeBytes,
      usedSizeBytes,
    };
  },

  async matchCloudTrackByHash(
    hash: string,
    albumAudioId?: number | string,
  ): Promise<CloudTrackMatchResult | null> {
    const cleanHash = String(hash || '').trim().toLowerCase();
    if (!cleanHash) return null;
    try {
      const dev = await initKugouEngine();
      const utilMod = (await import('@kugou/util/index.js')) as Record<string, any>;
      const util = utilMod.default || utilMod;
      const reqAppid = Number(util.appid || 3116);
      const reqClientver = Number(util.clientver || 10518);
      const clienttime = Math.floor(Date.now() / 1000);
      const entry: Record<string, string> = { hash: cleanHash };
      if (Number(albumAudioId) > 0) entry.album_audio_id = String(albumAudioId);

      const dataMap = {
        appid: reqAppid,
        clienttime,
        clientver: reqClientver,
        data: [entry],
        dfid: dev.dfid || '-',
        key: util.signParamsKey(String(clienttime), reqAppid, reqClientver),
        mid: dev.mid || '',
        show_privilege: 0,
        show_author_alias: 0,
        show_rel_album_audio_info: 0,
        show_remarks: 0,
      };
      const req = await getCreateRequest();
      const res = await req({
        baseURL: 'https://kmr.service.kugou.com',
        url: '/v2/album_audio/audio',
        method: 'POST',
        data: dataMap,
        encryptType: 'android',
        cookie: {
          KUGOU_API_MID: dev.mid || '',
          dfid: dev.dfid || '-',
          ...(activeAuth?.token ? { token: activeAuth.token, userid: activeAuth.userid } : {}),
        },
        clearDefaultParams: true,
        notSignature: true,
        headers: { 'x-router': 'kmr.service.kugou.com', 'Content-Type': 'application/json' },
      });
      const firstRow = Array.isArray(res?.body?.data) ? res.body.data[0] : null;
      const cand = Array.isArray(firstRow) ? firstRow[0] : firstRow;
      if (!cand || typeof cand !== 'object') return null;
      const audioInfo = cand.audio_info || {};
      const matchedAlbumAudioId = Number(cand.album_audio_id) || 0;
      const matchedAudioId = Number(audioInfo.audio_id || cand.audio_id) || 0;
      const hashStd = String(audioInfo.hash || cand.hash || '').trim();
      if (!matchedAlbumAudioId && !matchedAudioId && !hashStd) return null;
      return {
        albumAudioId: matchedAlbumAudioId,
        audioId: matchedAudioId,
        hashStd,
        authorName: String(cand.author_name || '').trim(),
        audioName: String(cand.ori_audio_name || cand.audio_name || cand.songname || '').trim(),
        suffixAudioName: String(cand.suffix_audio_name || '').trim(),
      };
    } catch {
      return null;
    }
  },

  async uploadCloudTrackStepByStep(
    input: CloudUploadTrackInput,
    onProgress?: (ev: CloudUploadProgressEvent) => void,
    signal?: AbortSignal,
  ): Promise<CloudUploadTrackResult> {
    const auth = activeAuth;
    if (!auth?.token || !auth?.userid) {
      throw new Error('請先登入酷狗帳號後再上傳到音樂雲端硬碟');
    }
    const assertNotAborted = () => {
      if (signal?.aborted) {
        const err = new Error('上傳已取消');
        err.name = 'AbortError';
        throw err;
      }
    };

    const dev = await initKugouEngine();
    const utilMod = (await import('@kugou/util/index.js')) as Record<string, any>;
    const util = utilMod.default || utilMod;
    const reqAppid = Number(util.appid || 3116);
    const reqClientver = Number(util.clientver || 10518);
    const userid = String(auth.userid);
    const token = String(auth.token);
    const mid = dev.mid || '';
    const dfid = dev.dfid || '-';
    const uuid = dev.guid || '-';
    const bucket = 'musicclound'; // KuGou server literal spelling
    const filename = String(input.fileMd5 || '').trim().toLowerCase();
    const extendname = String(input.ext || 'mp3').replace(/^\./, '').toLowerCase() || 'mp3';
    const totalBytes = Math.max(1, Number(input.fileSizeBytes) || 0);

    if (!filename || filename.length !== 32) {
      throw new Error('檔案 MD5 校驗失敗');
    }
    if (totalBytes > 100 * 1024 * 1024) {
      throw new Error('單檔案不能超過 100MB');
    }

    assertNotAborted();

    // Optional Step 0: Auto-match catalog metadata by MD5 hash unless manual match provided
    let matchInfo: CloudTrackMatchResult | null = null;
    const hasCompleteManual = Boolean(
      input.manualMatch?.hashStd && (input.manualMatch?.albumAudioId || input.manualMatch?.audioId),
    );
    if (input.autoMatch !== false && !hasCompleteManual) {
      onProgress?.({ stage: 'matching', percent: 4, uploadedBytes: 0, totalBytes });
      matchInfo = await this.matchCloudTrackByHash(filename, input.manualMatch?.albumAudioId).catch(() => null);
    }

    assertNotAborted();

    const hashStd = String(input.manualMatch?.hashStd || matchInfo?.hashStd || filename).toLowerCase();
    const audioId = Number(input.manualMatch?.audioId || matchInfo?.audioId) || 0;
    const albumAudioId = Number(input.manualMatch?.albumAudioId || matchInfo?.albumAudioId) || 0;
    const authorName = String(input.manualMatch?.authorName || matchInfo?.authorName || input.artist || '').trim();
    const trackName = String(
      input.manualMatch?.trackName || matchInfo?.audioName || input.title || input.fileName.replace(/\.[^.]+$/, '') || filename,
    ).trim();
    const displayFileName = `${authorName ? `${authorName} - ` : ''}${trackName}.${extendname}`;

    const signBss = (paramsMap: Record<string, string | number>) => {
      const signed: Record<string, string | number> = { ...paramsMap };
      signed.signature = util.signatureAndroidParams(signed, '');
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(signed)) {
        qs.set(k, String(v));
      }
      return qs.toString();
    };

    const bssHeaders = (extra?: Record<string, string>): Record<string, string> => ({
      'User-Agent': `Android15-1070-${reqClientver}-201-0-wifi`,
      'KG-RC': '1',
      'KG-Rec': '1',
      'KG-THash': Math.floor(Math.random() * 0xfffffff).toString(16).padStart(7, '0'),
      ...(extra || {}),
    });

    const parseJsonSafe = (raw: string): Record<string, any> => {
      try {
        return JSON.parse(raw || '{}');
      } catch {
        return {};
      }
    };

    const resolveSafeBssUrl = (rawHost: string, preferHttps = true): string => {
      const trimmed = String(rawHost || '').trim().replace(/\/+$/, '');
      if (!trimmed) return '';
      if (/^https?:\/\//i.test(trimmed)) return trimmed;
      return `${preferHttps ? 'https' : 'http'}://${trimmed}`;
    };

    const isAllowedKugouCleartextHost = (urlStr: string): boolean => {
      try {
        const host = new URL(urlStr).hostname.toLowerCase();
        return host === 'kugou.com' || host.endsWith('.kugou.com') || host.endsWith('.kugou.net');
      } catch {
        return false;
      }
    };

    const bssRequest = async (
      url: string,
      opts: {
        method: 'GET' | 'POST';
        headers?: Record<string, string>;
        body?: string;
        bodyEncoding?: 'utf8' | 'base64';
        readTimeoutMs?: number;
      },
    ) => {
      try {
        return await nativeHttpRequest({
          method: opts.method,
          url,
          headers: bssHeaders(opts.headers),
          body: opts.body,
          bodyEncoding: opts.bodyEncoding,
          readTimeoutMs: opts.readTimeoutMs ?? 30000,
          callTimeoutMs: Math.max(35000, (opts.readTimeoutMs ?? 30000) + 5000),
        });
      } catch (err) {
        if (url.startsWith('https://') && isAllowedKugouCleartextHost(url)) {
          const httpFallback = `http://${url.slice('https://'.length)}`;
          return await nativeHttpRequest({
            method: opts.method,
            url: httpFallback,
            headers: bssHeaders(opts.headers),
            body: opts.body,
            bodyEncoding: opts.bodyEncoding,
            readTimeoutMs: opts.readTimeoutMs ?? 30000,
            callTimeoutMs: Math.max(35000, (opts.readTimeoutMs ?? 30000) + 5000),
          });
        }
        throw err;
      }
    };

    // ========== Step 1: Acquire BSS Upload Auth ==========
    onProgress?.({ stage: 'auth', percent: 8, uploadedBytes: 0, totalBytes });
    const buVerifyCode = util.cryptoMd5(`${reqAppid}${bucket}8ae10344e9738dcb`);
    const authQs = signBss({
      bucket,
      filename,
      method: 'POST',
      loginType: 1,
      buVerifyCode,
      extranet: 1,
      userid,
      token,
      version: reqClientver,
      dfid,
      mid,
      uuid,
      appid: reqAppid,
      clientver: reqClientver,
      clienttime: Math.floor(Date.now() / 1000),
    });
    const authRes = await bssRequest(
      `https://gateway.kugou.com/bsstrackercdngz/v1/upload/auth?${authQs}`,
      { method: 'GET' },
    );
    const authJson = parseJsonSafe(authRes.body);
    const authorization = String(authJson?.data?.authorization || '').trim();
    if (!authorization) {
      throw new Error(String(authJson?.msg || authJson?.error || '獲取酷狗雲端硬碟上傳授權失敗'));
    }

    assertNotAborted();

    // ========== Step 2: Initiate Multipart Upload (with Instant-Upload / 秒传 detection) ==========
    onProgress?.({ stage: 'initiating', percent: 12, uploadedBytes: 0, totalBytes });
    const initQs = signBss({
      bucket,
      filename,
      ssl: 1,
      extendname,
      version: reqClientver,
      userid,
      token,
      authorization,
      dfid,
      mid,
      uuid,
      appid: reqAppid,
      clientver: reqClientver,
      clienttime: Math.floor(Date.now() / 1000),
    });
    const initRes = await bssRequest(
      `https://bssulbig.kugou.com/v2/multipart/initiate/music?${initQs}`,
      {
        method: 'POST',
        headers: { Authorization: authorization },
      },
    );
    const initJson = parseJsonSafe(initRes.body);
    const initData = initJson?.data || {};
    const externalHost = resolveSafeBssUrl(String(initData.external_host || ''), true);
    const uploadId = String(initData.upload_id || '').trim();
    let bssFileHash = String(initData['x-bss-filename'] || filename).trim();
    const instantUpload = !uploadId;

    if (uploadId) {
      if (!externalHost) {
        throw new Error(String(initJson?.msg || '雲端硬碟分片初始化失敗，未返回上傳節點'));
      }
      // ========== Step 3: Stream 1MB Parts directly from native filesystem (Zero-OOM!) ==========
      const PART_SIZE = 1024 * 1024;
      const totalParts = Math.max(1, Math.ceil(totalBytes / PART_SIZE));
      let uploadedBytes = 0;
      const uploadStartedAt = Date.now();

      for (let i = 0; i < totalParts; i += 1) {
        assertNotAborted();
        const offset = i * PART_SIZE;
        const want = Math.min(PART_SIZE, totalBytes - offset);
        const slice = await input.readSliceBase64(offset, want);
        if (!slice.base64 || slice.bytesRead <= 0) {
          throw new Error(`讀取檔案第 ${i + 1} 分片失敗`);
        }

        let partOk = false;
        let lastErr = '';
        for (let attempt = 0; attempt < 3; attempt += 1) {
          assertNotAborted();
          try {
            const uploadQs = signBss({
              bucket,
              authorization,
              filename,
              partnumber: i + 1,
              upload_id: uploadId,
              body_empty: 1,
              version: reqClientver,
              userid,
              token,
              dfid,
              mid,
              uuid,
              appid: reqAppid,
              clientver: reqClientver,
              clienttime: Math.floor(Date.now() / 1000),
            });
            const partRes = await bssRequest(`${externalHost}/v3/multipart/upload?${uploadQs}`, {
              method: 'POST',
              headers: {
                Authorization: authorization,
                'Content-Type': 'application/octet-stream',
              },
              body: slice.base64,
              bodyEncoding: 'base64',
              readTimeoutMs: 45000,
            });
            const partJson = parseJsonSafe(partRes.body);
            if (Number(partJson?.status) === 1 || (partRes.status >= 200 && partRes.status < 300 && partJson?.status !== 0)) {
              partOk = true;
              break;
            }
            lastErr = String(partJson?.msg || partJson?.error || `HTTP ${partRes.status}`);
          } catch (e: any) {
            lastErr = e?.message || '分片上傳網路異常';
          }
        }
        if (!partOk) {
          throw new Error(`分片 ${i + 1}/${totalParts} 上傳失敗：${lastErr}`);
        }

        uploadedBytes = Math.min(totalBytes, uploadedBytes + slice.bytesRead);
        const elapsedSec = Math.max(0.2, (Date.now() - uploadStartedAt) / 1000);
        const speedBytesPerSec = Math.round(uploadedBytes / elapsedSec);
        const percent = Math.min(88, 12 + Math.round((uploadedBytes / totalBytes) * 76));
        onProgress?.({
          stage: 'uploading',
          percent,
          uploadedBytes,
          totalBytes,
          part: i + 1,
          totalParts,
          speedBytesPerSec,
        });
      }

      assertNotAborted();

      // ========== Step 4: Complete Multipart Upload ==========
      onProgress?.({ stage: 'completing', percent: 91, uploadedBytes: totalBytes, totalBytes });
      const completeQs = signBss({
        bucket,
        authorization,
        filename,
        partnumber: totalParts,
        upload_id: uploadId,
        md5: filename,
        version: reqClientver,
        userid,
        token,
        if_id3: 1,
        dfid,
        mid,
        uuid,
        appid: reqAppid,
        clientver: reqClientver,
        clienttime: Math.floor(Date.now() / 1000),
      });
      const completeRes = await bssRequest(`${externalHost}/v3/multipart/complete?${completeQs}`, {
        method: 'POST',
        headers: { Authorization: authorization },
      });
      const completeJson = parseJsonSafe(completeRes.body);
      if (Number(completeJson?.status) !== 1) {
        throw new Error(String(completeJson?.msg || completeJson?.error || '雲端硬碟檔案合併校驗失敗'));
      }
      bssFileHash = String(completeJson?.data?.['x-bss-filename'] || bssFileHash).trim();
    } else {
      onProgress?.({ stage: 'instant', percent: 90, uploadedBytes: totalBytes, totalBytes });
    }

    assertNotAborted();

    // ========== Step 5: Register Uploaded Track to Cloud Disk (/v1/add_files, AES + RSA) ==========
    onProgress?.({ stage: 'committing', percent: 95, uploadedBytes: totalBytes, totalBytes });
    const clienttime = Math.floor(Date.now() / 1000);
    const aesEncrypt = util.playlistAesEncrypt({
      data: [
        {
          name: displayFileName,
          ext: extendname,
          author_name: authorName,
          hash: bssFileHash,
          hash_std: hashStd,
          audio_id: audioId,
          bitrate: Number(input.bitrateCode) || 4,
          album_audio_id: albumAudioId,
          size: totalBytes,
          timelen: Math.max(0, Math.round(Number(input.durationMs) || 0)),
        },
      ],
      list_ver: Number(input.listVer) || 0,
    });
    const p = String(util.rsaEncrypt2({ aes: aesEncrypt.key, uid: userid, token }) || '').toUpperCase();
    const addQs = new URLSearchParams({
      clienttime: String(clienttime),
      mid,
      key: String(util.signParamsKey(String(clienttime), reqAppid, reqClientver)),
      clientver: String(reqClientver),
      appid: String(reqAppid),
      p,
    }).toString();

    const addRes = await nativeHttpRequest({
      method: 'POST',
      url: `https://mcloudservice.kugou.com/v1/add_files?${addQs}`,
      headers: {
        'Content-Type': 'application/octet-stream',
        'User-Agent': `Android15-1070-${reqClientver}-201-0-wifi`,
        Cookie: `KUGOU_API_MID=${mid}; dfid=${dfid}; userid=${userid}; token=${token}`,
      },
      body: aesEncrypt.str,
      bodyEncoding: 'base64',
      responseType: 'base64',
      readTimeoutMs: 25000,
    });

    let addBody: Record<string, any> = {};
    try {
      const decrypted = util.playlistAesDecrypt({ str: addRes.body, key: aesEncrypt.key });
      addBody = typeof decrypted === 'string' ? parseJsonSafe(decrypted) : (decrypted as Record<string, any>) || {};
    } catch {
      try {
        const plain = Buffer.from(addRes.body || '', 'base64').toString('utf8');
        addBody = parseJsonSafe(plain);
      } catch {
        addBody = {};
      }
    }

    const statusOk =
      Number(addBody?.status) === 1 ||
      Number(addBody?.errcode ?? addBody?.error_code ?? -1) === 0 ||
      (addRes.status >= 200 && addRes.status < 300 && addBody?.status !== 0 && !addBody?.errcode);

    if (!statusOk) {
      throw new Error(String(addBody?.msg || addBody?.errmsg || addBody?.error || '寫入雲端硬碟目錄失敗'));
    }

    return {
      ok: true,
      instantUpload,
      matched: Boolean(matchInfo || hasCompleteManual),
      bssHash: bssFileHash,
      hashStd,
      albumAudioId,
      audioId,
      message: instantUpload ? '雲端秒傳成功' : '上傳併入庫成功',
    };
  },

  async batchFetchAudioCovers(
    items: Array<{ hash?: string; albumAudioId?: string | number; filename?: string }>,
  ): Promise<Record<string, string>> {
    const valid = items
      .map((item) => ({
        hash: String(item.hash || '').trim(),
        albumAudioId: String(item.albumAudioId || 0),
        filename: String(item.filename || ''),
      }))
      .filter((item) => item.hash.length > 0);
    if (!valid.length) return {};

    const out: Record<string, string> = {};
    const CHUNK_SIZE = 20;
    for (let offset = 0; offset < valid.length; offset += CHUNK_SIZE) {
      const slice = valid.slice(offset, offset + CHUNK_SIZE);
      try {
        const res = await callKugouRoute('/images/audio', {
          hash: slice.map((x) => x.hash).join(','),
          album_audio_id: slice.map((x) => x.albumAudioId).join(','),
          filename: slice.map((x) => x.filename).join(','),
          count: 1,
        });
        const rawList = Array.isArray(res?.body?.data) ? res.body.data : [];
        rawList.forEach((entry: any, idx: number) => {
          const hashKey = slice[idx]?.hash.toLowerCase();
          if (!hashKey || !entry) return;
          const group = Array.isArray(entry) ? entry : [entry];
          for (const candidate of group) {
            if (!candidate || typeof candidate !== 'object') continue;
            const rawUrl =
              candidate.sizable_cover ||
              candidate.album_sizable_cover ||
              candidate.album_img ||
              candidate.img ||
              candidate.cover ||
              candidate.sizable_avatar ||
              candidate.avatar ||
              candidate.author?.[0]?.sizable_avatar ||
              candidate.author?.[0]?.avatar ||
              '';
            const fixed = fixCoverUrl(rawUrl, 400);
            if (fixed && !isBrokenKugouImageHost(fixed)) {
              out[hashKey] = fixed;
              break;
            }
          }
        });
      } catch {
        // continue next chunk silently
      }
    }
    return out;
  },

  async getCloudSongUrl(
    hash: string,
    options?: { albumAudioId?: number | string; audioId?: number | string; name?: string },
  ): Promise<string | null> {
    const clean = (hash || '').trim();
    if (!clean) return null;
    const res = await callKugouRoute('/user/cloud/url', {
      hash: clean,
      album_audio_id: options?.albumAudioId ?? 0,
      audio_id: options?.audioId ?? 0,
      name: options?.name ?? '',
    });
    const urls = extractUrlsFromPayload(res?.body);
    return urls[0] || null;
  },

  async deleteCloudSongs(
    fileIds: Array<string | number>,
    albumAudioIds?: Array<string | number>,
  ): Promise<boolean> {
    if (!fileIds.length) return false;
    const res = await callKugouRoute('/user/cloud/del', {
      fileids: fileIds.join(','),
      album_audio_ids: (albumAudioIds || []).join(','),
    });
    return Number(res?.body?.status ?? 0) === 1 || Number(res?.body?.errcode ?? res?.body?.error_code ?? -1) === 0;
  },

  async importExternalPlaylist(payload: {
    url: string;
    source?: number;
  }): Promise<PlaylistImportTaskResult> {
    const cleanUrl = (payload.url || '').trim();
    if (!cleanUrl) {
      return { ok: false, message: '請輸入外部播放清單分享連結' };
    }
    const res = await callKugouRoute('/playlist/import', {
      operation: 'add_task',
      task_type: 0,
      source: payload.source ?? 3,
      url: cleanUrl,
    });
    const body = res?.body ?? {};
    const statusOk = Number(body.status ?? 0) === 1 && Number(body.error_code ?? 0) === 0;
    const data = body.data ?? {};
    return {
      ok: statusOk,
      taskId: data.task_id || data.id ? String(data.task_id ?? data.id) : undefined,
      listId: data.listid ? String(data.listid) : undefined,
      status: Number(data.status ?? body.status ?? 0),
      message: String(body.error_msg || body.msg || (statusOk ? '已提交播放清單匯入任務' : '匯入任務提交失敗')),
    };
  },

  async queryPlaylistImportStatus(ids: Array<string | number>) {
    return callKugouRoute('/playlist/import', {
      operation: 'query_task_status',
      ids: ids.join(','),
    });
  },

  async getTopPlaylists(page = 1, pagesize = 20, categoryId = 0): Promise<PlaylistSummary[]> {
    const res = await callKugouRoute('/top/playlist', {
      page,
      pagesize,
      category_id: categoryId,
    });
    const list =
      res?.body?.data?.special_list ??
      res?.body?.data?.list ??
      res?.body?.special_db?.info ??
      [];
    if (!Array.isArray(list)) return [];
    return list
      .map((item: any) => ({
        id: String(item.global_collection_id ?? item.specialid ?? item.id ?? ''),
        globalCollectionId: String(item.global_collection_id ?? item.gid ?? item.specialid ?? ''),
        name: String(item.specialname ?? item.name ?? '精選播放清單'),
        coverUrl: fixCoverUrl(item.imgurl ?? item.flexible_cover ?? item.pic ?? '', 400),
        trackCount: Number(item.songcount ?? item.song_count ?? 0),
        creator: String(item.nickname ?? item.username ?? ''),
        description: String(item.intro ?? ''),
        isOwner: false,
      }))
      .filter((p: PlaylistSummary) => Boolean(p.id && p.name));
  },

  async getFollowArtistsNewSongs(pagesize = 24, lastAlbumId = 0): Promise<Song[]> {
    const res = await callKugouRoute('/artist/follow/newsongs', {
      pagesize,
      last_album_id: lastAlbumId,
    });
    const groups = res?.body?.data?.lists ?? res?.body?.data?.info ?? [];
    if (!Array.isArray(groups)) return [];
    const collected: Song[] = [];
    for (const entry of groups) {
      if (Array.isArray(entry?.songs)) {
        for (const s of entry.songs) collected.push(normalizeSong(s));
      } else if (entry?.hash || entry?.songname || entry?.audio_name) {
        collected.push(normalizeSong(entry));
      }
    }
    return collected.slice(0, pagesize);
  },

  async getRelatedSongs(albumAudioId: string | number, page = 1, pagesize = 20): Promise<Song[]> {
    const cleanId = Number(albumAudioId || 0);
    if (!cleanId) return [];
    const res = await callKugouRoute('/audio/related', {
      album_audio_id: cleanId,
      page,
      pagesize,
    });
    const list = res?.body?.data ?? res?.body?.info ?? [];
    return Array.isArray(list) ? list.map(normalizeSong) : [];
  },

  async getAudioMv(albumAudioId: string | number) {
    return callKugouRoute('/audio/mv', { album_audio_id: String(albumAudioId || '') });
  },

  async getVideoUrl(hash: string) {
    return callKugouRoute('/video/url', { hash });
  },

  async resolveSongMvVideo(song: Song): Promise<MvVideoInfo | null> {
    const albumAudioId = song.mixSongId || '';
    let mvHash = '';
    let mvTitle = song.title;
    let mvCover = song.coverUrl;
    let mvId = '';
    let mvDuration = song.duration;

    if (albumAudioId) {
      const mvRes = await this.getAudioMv(albumAudioId).catch(() => null);
      const list = Array.isArray(mvRes?.body?.data) ? mvRes.body.data : [];
      const first = list[0];
      const videoEntry = first?.video_info || first?.mv || first;
      mvHash = String(
        videoEntry?.mkv_hash ||
          videoEntry?.mv_hash ||
          videoEntry?.hash ||
          first?.mvhash ||
          first?.hash ||
          '',
      ).trim();
      mvTitle = String(videoEntry?.title || videoEntry?.name || mvTitle || '').trim();
      mvId = String(videoEntry?.mv_id || videoEntry?.id || first?.video_id || '').trim();
      mvDuration = Number(videoEntry?.duration ?? mvDuration ?? 0) || mvDuration;
      if (videoEntry?.img || videoEntry?.cover) {
        mvCover = fixCoverUrl(videoEntry.img || videoEntry.cover, 720);
      }
    }

    if (!mvHash) return null;
    const urlRes = await this.getVideoUrl(mvHash).catch(() => null);
    const data = urlRes?.body?.data ?? urlRes?.body ?? {};
    const mvData = data?.mvdata ?? {};
    const streamUrls: MvStreamOption[] = [];
    const pushUrl = (label: string, url?: string, bitrate?: number) => {
      const clean = String(url || '').trim();
      if (clean && !streamUrls.some((s) => s.url === clean)) {
        streamUrls.push({ label, url: clean, bitrate });
      }
    };
    pushUrl('超清 1080P', mvData?.sq?.downurl || mvData?.hd?.downurl, 1080);
    pushUrl('高畫質 720P', mvData?.rq?.downurl || mvData?.sd?.downurl, 720);
    pushUrl('標清', mvData?.le?.downurl || mvData?.ld?.downurl, 480);
    for (const u of extractUrlsFromPayload(data)) {
      pushUrl('標準 MP4', u);
    }
    if (!streamUrls.length) return null;
    return {
      mvId: mvId || undefined,
      hash: mvHash,
      title: mvTitle,
      artist: song.artist,
      coverUrl: mvCover,
      duration: mvDuration,
      streamUrls,
    };
  },

  async getAlbumDynamicCover(
    albumAudioId: string | number,
    albumId?: string | number,
  ): Promise<{ videoUrl?: string; coverUrl?: string } | null> {
    const cleanAudioId = String(albumAudioId || '').trim();
    if (!cleanAudioId || cleanAudioId === '0') return null;
    const res = await callKugouRoute('/album/dycover', {
      album_audio_id: cleanAudioId,
      album_id: String(albumId || ''),
    });
    const list = Array.isArray(res?.body?.data) ? res.body.data : [];
    const first = list[0];
    if (!first || typeof first !== 'object') return null;
    const videoUrl = String(first.dy_cover || first.video_url || first.mp4_url || '').trim();
    const coverUrl = first.cover || first.img ? fixCoverUrl(first.cover || first.img, 720) : undefined;
    if (!videoUrl && !coverUrl) return null;
    return {
      videoUrl: videoUrl || undefined,
      coverUrl,
    };
  },

  async getLoginDevices(): Promise<{
    ok: boolean;
    errorMessage?: string;
    devices: KugouLoginDeviceItem[];
    currentMid: string;
    currentDfid: string;
  }> {
    await initKugouEngine();
    const currentMid = String(deviceIdentity?.mid || '').trim();
    const currentDfid = String(deviceIdentity?.dfid || '').trim();
    const res = await callKugouRoute('/login/device', {});
    notifyIfAuthExpired(res);
    const parsed = parseKugouLoginDevicesResponse(res?.body, currentMid, currentDfid);
    return { ...parsed, currentMid, currentDfid };
  },

  async kickLoginDevice(target: {
    mid: string;
    tokenTag?: string;
    appId?: string;
    clientVer?: string;
  }): Promise<{ ok: boolean; message?: string }> {
    try {
      const res = await callKugouRoute('/login/device/kick', {
        t_mid: target.mid,
        t: target.tokenTag || '',
        t_appid: target.appId || undefined,
        t_clientver: target.clientVer || undefined,
      });
      const b = res?.body ?? {};
      const ok = Number(b.status ?? 0) === 1 || Number(b.error_code ?? b.errcode ?? -1) === 0;
      return {
        ok,
        message: String(b.error ?? b.errmsg ?? b.msg ?? '').trim() || undefined,
      };
    } catch (err: any) {
      const info = extractKugouErrorInfo(err);
      return { ok: false, message: info.message || '下線裝置失敗' };
    }
  },
};

export interface KugouLoginDeviceItem {
  id: string;
  mid: string;
  dfid: string;
  deviceName: string;
  platform: string;
  loginTypeLabel: string;
  appId: string;
  clientVer: string;
  tokenTag: string;
  loginTime: string;
  activeTimeMs: number;
  ip: string;
  isCurrent: boolean;
  canKick: boolean;
}

const KUGOU_LOGIN_TYPE_LABELS: Record<string, string> = {
  '0': '帳號密碼',
  '1': '手機',
  '2': '微信',
  '3': 'QQ',
  '4': '蘋果',
  '5': '微博',
  '6': '掃碼',
};

function formatKugouDeviceTime(raw: unknown): { text: string; ms: number } {
  const s = String(raw ?? '').trim();
  if (!s) return { text: '', ms: 0 };
  const num = Number(s);
  if (Number.isFinite(num) && num > 10_000_000) {
    const ms = s.length <= 10 ? num * 1000 : num;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) {
      const text = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      return { text, ms };
    }
  }
  const parsed = Date.parse(s);
  return { text: s, ms: Number.isFinite(parsed) ? parsed : 0 };
}

/**
 * Pure parser for KuGou `/v2/get_dev` (`/login/device`) response aligned with `md3Music`'s
 * `KugouLoginDeviceSnapshot`: reads `data.li` first (with `data.list`/`data.devices` fallback),
 * matches local device by `mid` or `mt` (dfid), formats `app` / `loc` / `login_type` / `t`,
 * and sorts current device first followed by most-recent activity.
 */
export function parseKugouLoginDevicesResponse(
  body: Record<string, any> | null | undefined,
  currentMid = '',
  currentDfid = '',
): { ok: boolean; errorMessage?: string; devices: KugouLoginDeviceItem[] } {
  const b = body && typeof body === 'object' ? body : {};
  const errCode = b.error_code ?? b.errcode;
  const status = b.status;
  const ok =
    (errCode === undefined || errCode === null || Number(errCode) === 0) &&
    (status === undefined || status === null || Number(status) === 1);

  if (!ok) {
    const msg = String(b.error ?? b.errmsg ?? b.msg ?? '').trim() || '獲取登入裝置失敗，登入狀態可能已失效';
    return { ok: false, errorMessage: msg, devices: [] };
  }

  const data = b.data && typeof b.data === 'object' ? b.data : b;
  const rawList: any[] = Array.isArray(data?.li)
    ? data.li
    : Array.isArray(data?.list)
      ? data.list
      : Array.isArray(data?.devices)
        ? data.devices
        : Array.isArray(data)
          ? data
          : [];

  const localMidNorm = String(currentMid || '').trim().toLowerCase();
  const localDfidNorm = String(currentDfid || '').trim().toLowerCase();

  const devices: KugouLoginDeviceItem[] = rawList
    .filter((item) => item && typeof item === 'object')
    .map((item, idx) => {
      const mid = String(item.mid ?? item.device_id ?? '').trim();
      const dfid = String(item.mt ?? item.dfid ?? '').trim();
      const appId = String(item.appid ?? item.t_appid ?? '').trim();
      const clientVer = String(item.ver ?? item.clientver ?? item.t_clientver ?? '').trim();
      const tokenTag = String(item.t ?? item.login_token ?? '').trim();
      const { text: loginTime, ms: activeTimeMs } = formatKugouDeviceTime(
        item.t ?? item.login_time ?? item.time ?? item.last_login_time ?? '',
      );
      const rawPlatform = String(item.app ?? item.plat_name ?? item.os ?? item.platform ?? '').trim();
      const rawModel = String(item.dev ?? item.device_name ?? item.device ?? item.name ?? item.model ?? '').trim();
      const deviceName =
        rawModel ||
        (rawPlatform
          ? /安卓|android/i.test(rawPlatform)
            ? '酷狗 Android 客戶端'
            : rawPlatform
          : appId === '3116'
            ? '酷狗概念版裝置'
            : appId === '1001'
              ? '酷狗電腦端'
              : `登入裝置 ${idx + 1}`);
      const platform =
        rawPlatform ||
        (appId === '3116' ? '酷狗概念版' : appId === '1001' ? 'Windows PC' : appId === '1014' ? '網頁端' : '線上客戶端');
      const loginTypeCode = String(item.login_type ?? '').trim();
      const loginTypeLabel = KUGOU_LOGIN_TYPE_LABELS[loginTypeCode] || '';
      const rawLoc = String(item.loc ?? item.ip ?? item.city ?? item.location ?? '').trim();

      const midMatches = Boolean(localMidNorm && mid && mid.toLowerCase() === localMidNorm);
      const dfidMatches = Boolean(!mid && localDfidNorm && dfid && dfid.toLowerCase() === localDfidNorm);
      const isCurrent = Boolean(
        item.is_current === 1 ||
          item.is_self === 1 ||
          midMatches ||
          dfidMatches ||
          (localDfidNorm && dfid && dfid.toLowerCase() === localDfidNorm && !localMidNorm),
      );
      const canKick = Boolean(!isCurrent && mid && tokenTag && appId && clientVer);

      return {
        id: `${mid || dfid || idx}_${tokenTag || appId}`,
        mid,
        dfid,
        deviceName,
        platform,
        loginTypeLabel,
        appId,
        clientVer,
        tokenTag,
        loginTime,
        activeTimeMs,
        ip: rawLoc,
        isCurrent,
        canKick,
      };
    });

  devices.sort((a, bItem) => {
    if (a.isCurrent !== bItem.isCurrent) return a.isCurrent ? -1 : 1;
    return bItem.activeTimeMs - a.activeTimeMs;
  });

  // Strict deduplication for identical physical devices (same mid, or same dfid when mid is empty)
  // keeping isCurrent first, otherwise the most recently active session.
  const deduped: KugouLoginDeviceItem[] = [];
  const seenDeviceKeys = new Set<string>();
  for (const dev of devices) {
    const midKey = dev.mid ? `mid:${dev.mid.toLowerCase()}` : '';
    const dfidKey = !midKey && dev.dfid ? `dfid:${dev.dfid.toLowerCase()}` : '';
    const dedupeKey = midKey || dfidKey;
    if (dedupeKey) {
      if (seenDeviceKeys.has(dedupeKey)) continue;
      seenDeviceKeys.add(dedupeKey);
    }
    deduped.push(dev);
  }

  return { ok: true, devices: deduped };
}

export interface KugouLoginDeviceGroup {
  key: string;
  primary: KugouLoginDeviceItem;
  sessions: KugouLoginDeviceItem[];
  isCurrent: boolean;
  kickableSessions: KugouLoginDeviceItem[];
}

/**
 * Smartly folds non-current historical sessions sharing the same device name & platform
 * (e.g. repeated PureTone / EchoMusic logins) into collapsible groups while keeping the
 * current device standalone at the top.
 */
export function groupKugouLoginDevices(devices: KugouLoginDeviceItem[]): KugouLoginDeviceGroup[] {
  const groups: KugouLoginDeviceGroup[] = [];
  const bucketMap = new Map<string, KugouLoginDeviceGroup>();

  for (const dev of devices) {
    if (dev.isCurrent) {
      groups.push({
        key: `current:${dev.id}`,
        primary: dev,
        sessions: [dev],
        isCurrent: true,
        kickableSessions: [],
      });
      continue;
    }

    const normName = dev.deviceName.trim().toLowerCase();
    const normPlat = dev.platform.trim().toLowerCase();
    const groupKey = `grp:${normName}|${normPlat}`;
    const existing = bucketMap.get(groupKey);
    if (existing) {
      existing.sessions.push(dev);
      if (dev.canKick) existing.kickableSessions.push(dev);
    } else {
      const next: KugouLoginDeviceGroup = {
        key: groupKey,
        primary: dev,
        sessions: [dev],
        isCurrent: false,
        kickableSessions: dev.canKick ? [dev] : [],
      };
      bucketMap.set(groupKey, next);
      groups.push(next);
    }
  }

  return groups;
}

export function extractAccountFromLogin(body: Record<string, any>): AccountProfile | null {
  const data = body?.data && typeof body.data === 'object' ? body.data : body;
  const token = String(data?.token || '').trim();
  const userid = String(data?.userid || '').trim();
  if (!token || !userid) return null;
  const now = Date.now();
  return {
    userid,
    token,
    t1: data?.t1 ? String(data.t1) : undefined,
    vipToken: data?.vip_token ? String(data.vip_token).trim() || undefined : body?.vip_token ? String(body.vip_token).trim() || undefined : undefined,
    nickname: String(data?.nickname || data?.username || `使用者 ${userid}`),
    avatar: fixCoverUrl(data?.pic || data?.avatar || '', 240),
    vipType: Number(data?.vip_type ?? 0),
    isVip: Number(data?.is_vip ?? 0) === 1,
    vipEndTime: data?.vip_end_time ? String(data.vip_end_time) : undefined,
    addedAt: now,
    lastUsedAt: now,
  };
}

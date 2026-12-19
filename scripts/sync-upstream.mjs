// 上游擴充套件同步：定期檢查上游 registry，套件程式原樣同步到本分支。
// 規則：
// - 套件程式（index.js）原樣，不修改；下載後校驗 SHA-256 與上游
//   清單相符才寫入，任一失敗整批不寫（不留半套）。
// - 說明文字保留本分支既有繁體版；新套件先用上游文字並在摘要標記
//   待繁體校訂。
// - 不加回版本限制：minAppVersion 一律移除。
// - 商店顯示資訊（名稱／維護者／作者／首頁／下載地址）維持迷音自身。
// 用法：node scripts/sync-upstream.mjs [--dry-run]
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dryRun = process.argv.includes('--dry-run');
const UPSTREAM_BASE =
  process.env.UPSTREAM_PLUGINS_BASE ||
  'https://raw.githubusercontent.com/HaydenXue/melune-plugins/main';
const REGISTRIES = ['melune-registry.json', 'melune-desktop-registry.json'];

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'user-agent': 'miyin-plugins-sync' } });
  if (!res.ok) throw new Error(`下載失敗 ${res.status}：${url}`);
  return res.text();
}

const summary = [];
const pendingWrites = []; // {path, content} 全部校驗通過才落盤

for (const registryFile of REGISTRIES) {
  const local = JSON.parse(readFileSync(join(root, registryFile), 'utf8'));
  const upstream = JSON.parse(await fetchText(`${UPSTREAM_BASE}/${registryFile}`));
  const localById = new Map((local.plugins || []).map((p) => [p.id, p]));
  const nextPlugins = [];

  for (const up of upstream.plugins || []) {
    const prev = localById.get(up.id);
    const entry = { ...up };
    // 商店顯示資訊維持迷音自身；套件名稱照原樣
    entry.author = '迷音 Mein';
    entry.homepage = `https://github.com/zorely/miyin/tree/plugins/plugins/${up.id}`;
    entry.downloadUrl = `https://raw.githubusercontent.com/zorely/miyin/plugins/plugins/${up.id}/index.js`;
    delete entry.minAppVersion;
    if (prev) {
      // 說明文字保留既有繁體版
      if (prev.description) entry.description = prev.description;
      if (prev.tagline) entry.tagline = prev.tagline;
    } else {
      summary.push(`新套件 ${up.id} v${up.version}（說明文字待繁體校訂）`);
    }
    nextPlugins.push(entry);

    const localCodePath = join(root, 'plugins', up.id, 'index.js');
    const localSha = existsSync(localCodePath)
      ? createHash('sha256').update(readFileSync(localCodePath)).digest('hex')
      : '';
    if (localSha !== String(up.sha256 || '').toLowerCase()) {
      const code = await fetchText(`${UPSTREAM_BASE}/plugins/${up.id}/index.js`);
      const actual = createHash('sha256').update(code).digest('hex');
      if (actual !== String(up.sha256 || '').toLowerCase()) {
        throw new Error(`SHA-256 不符，整批中止：${up.id}`);
      }
      pendingWrites.push({ path: localCodePath, content: code });
      summary.push(
        prev
          ? `更新 ${up.id} ${prev.version} → ${up.version}`
          : `新增程式 ${up.id} v${up.version}`,
      );
    }
  }

  const next = {
    ...local,
    name: '迷音 Mein 擴充商店',
    maintainer: 'zorely',
    description: '迷音 Mein 擴充套件商店，全部套件均附帶強制 SHA-256 校驗。',
    homepage: 'https://github.com/zorely/miyin/tree/plugins',
    updatedAt: new Date().toISOString().slice(0, 10),
    plugins: nextPlugins,
  };
  const nextText = `${JSON.stringify(next, null, 2)}\n`;
  if (nextText !== readFileSync(join(root, registryFile), 'utf8')) {
    pendingWrites.push({ path: join(root, registryFile), content: nextText });
  }
}

if (!pendingWrites.length) {
  console.log('上游無新版，無需同步。');
  process.exit(0);
}
console.log(summary.join('\n') || 'registry 資訊更新');
if (dryRun) {
  console.log(`[dry-run] 將寫入 ${pendingWrites.length} 個檔案，未實際寫入。`);
  process.exit(0);
}
for (const write of pendingWrites) {
  mkdirSync(dirname(write.path), { recursive: true });
  writeFileSync(write.path, write.content);
}
console.log(`已同步寫入 ${pendingWrites.length} 個檔案。`);

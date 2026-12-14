import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Converter } from 'opencc-js/cn2t';
import { zhTW } from '@/i18n/messages';

/**
 * Regression guard for the Taiwan Traditional build: user-visible strings we
 * author must not contain Simplified Chinese. Conversion uses OpenCC s2twp
 * plus the same Taiwan-usage corrections as src/utils/zhConvert.ts; a string
 * that changes under conversion is treated as containing Simplified/mainland
 * wording. Logic/matching tokens (server emoticon keys, quality regexes,
 * API parameters) are intentionally out of scope here.
 */
const rawConvert = Converter({ from: 'cn', to: 'twp' }) as (s: string) => string;
const POST: Array<[string, string]> = [
  ['電臺', '電台'], ['平臺', '平台'], ['臺灣', '台灣'], ['許可權', '權限'],
  ['舞臺', '舞台'], ['唱片臺', '唱片台'], ['沉浸臺', '沉浸台'], ['點選', '點擊'],
  ['檢視', '查看'], ['迴圈', '循環'], ['使用者端', '用戶端'], ['指令碼', '腳本'],
  ['映象', '鏡像'], ['字首', '前綴'], ['宣告', '聲明'], ['雲盤', '雲端硬碟'],
  ['歌單', '播放清單'], ['紅心', '收藏'], ['局域網', '區域網'], ['賬號', '帳號'],
  ['賬戶', '帳戶'], ['服務器', '伺服器'],
];
function convert(s: string): string {
  let out = rawConvert(s);
  for (const [a, b] of POST) out = out.split(a).join(b);
  return out;
}
const CJK = /[\u3400-\u9fff]/;

describe('zh-TW interface strings contain no Simplified Chinese', () => {
  it('every zhTW i18n value is already Taiwan Traditional', () => {
    const bad: string[] = [];
    // Language self-names are shown in their own script in every locale
    // (e.g. 简体中文 in the language picker) and are whitelisted.
    const SELF_NAME_KEYS = new Set(['settings.lang.zhCN']);
    for (const [key, value] of Object.entries(zhTW)) {
      if (SELF_NAME_KEYS.has(key)) continue;
      if (CJK.test(value) && convert(value) !== value) bad.push(`${key}: ${value} -> ${convert(value)}`);
    }
    expect(bad).toEqual([]);
  });

  it('Android zh-rTW strings are Taiwan Traditional and branded 迷音', () => {
    const xml = readFileSync(join(process.cwd(), 'android/app/src/main/res/values-zh-rTW/strings.xml'), 'utf8');
    expect(xml).toContain('迷音');
    expect(xml).not.toContain('彌音');
    for (const m of xml.matchAll(/>([^<]+)</g)) {
      if (CJK.test(m[1])) expect(convert(m[1]), m[1]).toBe(m[1]);
    }
  });

  it('Vue template text nodes contain no Simplified Chinese', () => {
    const bad: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.vue')) {
          const text = readFileSync(p, 'utf8');
          const template = text.split(/<script[\s>]/)[0];
          for (const m of template.matchAll(/>([^<]+)</g)) {
            const inner = m[1].trim();
            if (inner && CJK.test(inner) && !inner.includes('{{') && convert(inner) !== inner) {
              bad.push(`${p}: ${inner} -> ${convert(inner)}`);
            }
          }
        }
      }
    };
    walk(join(process.cwd(), 'src'));
    expect(bad).toEqual([]);
  });
});

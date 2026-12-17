import type { LyricLine, LyricWord, ParsedLyrics } from '@/types/music';

/**
 * Local TTML lyrics (Apple Music word-by-word format and compatible
 * dialects: AMLL, gamdl/amdl sidecars) -> the shared LyricLine model, so
 * the existing canvas karaoke renderer, translation/romanization sub-lines
 * and the 「繁」 Traditional conversion apply unchanged.
 *
 * Supported:
 * - line timing (<p begin/end/dur>) and word timing (<span begin/end>),
 *   including nested syllable spans
 * - clock times (mm:ss.mmm, hh:mm:ss.mmm, hh:mm:ss:frames) and offset
 *   times (12.5s, 500ms, 2m, 1h, 90f, 900t; ttp:frameRate / ttp:tickRate)
 * - ttm:agent duet attribution (second singer -> duetSide 'right';
 *   group/chorus agents stay left)
 * - background vocals (<span ttm:role="x-bg">) merged into the parent
 *   line's timed words so the karaoke sweep lights them in place
 * - translation / romanization tracks, both Apple head metadata
 *   (<iTunesMetadata><translations><translation><text for="L1">) and
 *   inline spans (ttm:role="x-translation" / "x-roman" / "x-romanization")
 * - untimed TTML (itunes:timing="None") spread evenly over the duration
 *
 * The XML reader is a small tolerant tokenizer (no DOMParser: vitest runs
 * in node, and sidecar files in the wild are not always well-formed).
 * Malformed input never throws; it yields zero lines so the caller falls
 * through to .lrc / embedded lyrics.
 */

interface XmlNode {
  /** Full qualified name, e.g. "ttm:agent". */
  name: string;
  /** Local name without namespace prefix, e.g. "agent". */
  local: string;
  attrs: Record<string, string>;
  children: Array<XmlNode | string>;
}

function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    switch (body) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      case 'nbsp':
        return ' ';
      default:
        break;
    }
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith('#')) {
      const code = parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return whole;
  });
}

const TAG_RE =
  /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<\/\s*([^\s>/]+)\s*>|<([^\s>/]+)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/?)>/g;
const ATTR_RE = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;

function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: '#root', local: '#root', attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  let lastIndex = 0;
  TAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TAG_RE.exec(xml)) !== null) {
    if (m.index > lastIndex) {
      const text = decodeEntities(xml.slice(lastIndex, m.index));
      if (text) stack[stack.length - 1].children.push(text);
    }
    lastIndex = TAG_RE.lastIndex;
    const [whole, cdata, closeName, openName, attrText, selfClose] = m;
    if (cdata !== undefined) {
      if (cdata) stack[stack.length - 1].children.push(cdata);
    } else if (closeName) {
      // Pop up to the matching open tag; unmatched closes are ignored.
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].name === closeName) {
          stack.length = i;
          break;
        }
      }
    } else if (openName) {
      const attrs: Record<string, string> = {};
      if (attrText) {
        ATTR_RE.lastIndex = 0;
        let am: RegExpExecArray | null;
        while ((am = ATTR_RE.exec(attrText)) !== null) {
          attrs[am[1]] = decodeEntities(am[2] ?? am[3] ?? '');
        }
      }
      const node: XmlNode = {
        name: openName,
        local: openName.includes(':') ? openName.slice(openName.indexOf(':') + 1) : openName,
        attrs,
        children: [],
      };
      stack[stack.length - 1].children.push(node);
      if (!selfClose) stack.push(node);
    }
    // comments / processing instructions / doctype: skipped
    void whole;
  }
  if (lastIndex < xml.length) {
    const text = decodeEntities(xml.slice(lastIndex));
    if (text) stack[stack.length - 1].children.push(text);
  }
  return root;
}

/** Attribute lookup by local name, so any namespace prefix works. */
function attr(node: XmlNode, local: string): string | undefined {
  if (node.attrs[local] !== undefined) return node.attrs[local];
  for (const key of Object.keys(node.attrs)) {
    const keyLocal = key.includes(':') ? key.slice(key.indexOf(':') + 1) : key;
    if (keyLocal === local) return node.attrs[key];
  }
  return undefined;
}

function findAll(node: XmlNode, local: string, out: XmlNode[] = []): XmlNode[] {
  for (const child of node.children) {
    if (typeof child === 'string') continue;
    if (child.local === local) out.push(child);
    findAll(child, local, out);
  }
  return out;
}

function findFirst(node: XmlNode, local: string): XmlNode | undefined {
  for (const child of node.children) {
    if (typeof child === 'string') continue;
    if (child.local === local) return child;
    const hit = findFirst(child, local);
    if (hit) return hit;
  }
  return undefined;
}

function textContent(node: XmlNode): string {
  let out = '';
  for (const child of node.children) {
    out += typeof child === 'string' ? child : textContent(child);
  }
  return out;
}

/** True when the text looks like a TTML document (sidecar or embedded). */
export function isTtmlText(text: string | null | undefined): boolean {
  const head = String(text || '').slice(0, 4096);
  return /<(?:[\w.-]+:)?tt[\s>]/.test(head) && /<(?:[\w.-]+:)?(?:body|div|p)[\s>]/.test(String(text || ''));
}

/**
 * TTML time expression -> milliseconds, or null when unparseable.
 * Clock: mm:ss.mmm / hh:mm:ss.mmm / hh:mm:ss:frames.
 * Offset: 12.5s / 500ms / 2m / 1h / 90f (frames) / 900t (ticks).
 * A bare number is tolerated as seconds (some exporters emit it).
 */
export function parseTtmlTime(
  value: string | undefined,
  frameRate = 30,
  tickRate = 1,
): number | null {
  const raw = String(value || '').trim();
  if (!raw) return null;

  const offset = /^(\d+(?:\.\d+)?)(h|m|s|ms|f|t)$/.exec(raw);
  if (offset) {
    const n = Number(offset[1]);
    switch (offset[2]) {
      case 'h':
        return Math.round(n * 3600000);
      case 'm':
        return Math.round(n * 60000);
      case 's':
        return Math.round(n * 1000);
      case 'ms':
        return Math.round(n);
      case 'f':
        return Math.round((n / Math.max(1, frameRate)) * 1000);
      case 't':
        return Math.round((n / Math.max(1, tickRate)) * 1000);
      default:
        return null;
    }
  }

  if (/^\d+(?:\.\d+)?$/.test(raw)) return Math.round(Number(raw) * 1000);

  const parts = raw.split(':');
  if (parts.length < 2 || parts.length > 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) {
    // mm:ss.mmm
    return Math.round(nums[0] * 60000 + nums[1] * 1000);
  }
  if (parts.length === 3) {
    // hh:mm:ss.mmm
    return Math.round(nums[0] * 3600000 + nums[1] * 60000 + nums[2] * 1000);
  }
  // hh:mm:ss:frames
  return Math.round(
    nums[0] * 3600000 + nums[1] * 60000 + nums[2] * 1000 + (nums[3] / Math.max(1, frameRate)) * 1000,
  );
}

interface AgentInfo {
  type: string; // person | group | other | ''
}

interface HeadTrack {
  lang: string;
  byKey: Map<string, string>;
}

/** Prefer a Traditional Chinese translation, then any Chinese, then first. */
function pickTrack(tracks: HeadTrack[], kind: 'translation' | 'romanization'): Map<string, string> {
  if (!tracks.length) return new Map();
  const score = (lang: string): number => {
    const l = lang.toLowerCase();
    if (kind === 'translation') {
      if (l.startsWith('zh-hant') || l.startsWith('zh-tw') || l.startsWith('zh-hk')) return 0;
      if (l === 'zh') return 1;
      if (l.startsWith('zh')) return 2;
      return 3;
    }
    return l.includes('-latn') ? 0 : 1;
  };
  return [...tracks].sort((a, b) => score(a.lang) - score(b.lang))[0].byKey;
}

function collectHeadTracks(root: XmlNode, local: string): HeadTrack[] {
  const tracks: HeadTrack[] = [];
  for (const trackNode of findAll(root, local)) {
    const byKey = new Map<string, string>();
    for (const textNode of findAll(trackNode, 'text')) {
      const key = attr(textNode, 'for');
      if (!key) continue;
      // Word-timed translation spans concatenate to the plain sub-line.
      const value = textContent(textNode).replace(/\s+/g, ' ').trim();
      if (value) byKey.set(key, value);
    }
    if (byKey.size > 0) tracks.push({ lang: attr(trackNode, 'lang') || '', byKey });
  }
  return tracks;
}

type WalkMode = 'main' | 'bg' | 'translation' | 'romanization';

interface LineAccum {
  words: LyricWord[];
  bgWords: LyricWord[];
  plainParts: string[];
  bgPlainParts: string[];
  translationParts: string[];
  romanizationParts: string[];
  /** Untimed text seen before the first timed word (kept as its prefix). */
  pendingPrefix: string;
}

function hasTimedSpan(node: XmlNode): boolean {
  for (const child of node.children) {
    if (typeof child === 'string') continue;
    if (child.local === 'span' && attr(child, 'begin') !== undefined) return true;
    if (hasTimedSpan(child)) return true;
  }
  return false;
}

export function parseTtmlLyrics(
  ttmlText: string,
  options?: { durationSec?: number; source?: ParsedLyrics['source'] },
): ParsedLyrics {
  const source = options?.source ?? 'local-ttml';
  const empty: ParsedLyrics = {
    lines: [],
    hasWordTiming: false,
    hasTranslation: false,
    hasRomanization: false,
    source,
  };
  const xml = String(ttmlText || '').replace(/^\uFEFF/, '');
  if (!xml.trim()) return empty;

  let root: XmlNode;
  try {
    root = parseXml(xml);
  } catch {
    return empty;
  }
  const tt = findFirst(root, 'tt') ?? root;
  const frameRate = Number(attr(tt, 'frameRate')) || 30;
  const tickRate = Number(attr(tt, 'tickRate')) || 1;
  const time = (v: string | undefined) => parseTtmlTime(v, frameRate, tickRate);

  const agents = new Map<string, AgentInfo>();
  for (const agentNode of findAll(root, 'agent')) {
    const id = attr(agentNode, 'id');
    if (id) agents.set(id, { type: (attr(agentNode, 'type') || '').toLowerCase() });
  }

  const headTranslations = pickTrack(collectHeadTracks(root, 'translation'), 'translation');
  const headRomanizations = pickTrack(
    collectHeadTracks(root, 'transliteration'),
    'romanization',
  );

  const body = findFirst(root, 'body') ?? tt;
  const paragraphs = findAll(body, 'p');
  if (!paragraphs.length) return empty;

  interface RawLine {
    startMs: number | null;
    endMs: number | null;
    text: string;
    translation?: string;
    romanization?: string;
    words?: LyricWord[];
    agent?: string;
  }
  const rawLines: RawLine[] = [];

  for (const p of paragraphs) {
    const accum: LineAccum = {
      words: [],
      bgWords: [],
      plainParts: [],
      bgPlainParts: [],
      translationParts: [],
      romanizationParts: [],
      pendingPrefix: '',
    };
    const lineBegin = time(attr(p, 'begin'));

    const pushWord = (mode: WalkMode, startMs: number, endMs: number | null, text: string) => {
      const bucket = mode === 'bg' ? accum.bgWords : accum.words;
      bucket.push({
        startMs,
        // Duration resolved after the walk (next word / line end); stash
        // the end in durationMs as an absolute marker when known.
        durationMs: endMs !== null ? Math.max(0, endMs - startMs) : -1,
        text,
      });
    };

    const walk = (node: XmlNode, mode: WalkMode): void => {
      for (const child of node.children) {
        if (typeof child === 'string') {
          if (mode === 'translation') accum.translationParts.push(child);
          else if (mode === 'romanization') accum.romanizationParts.push(child);
          else if (mode === 'bg') {
            const lastBg = accum.bgWords[accum.bgWords.length - 1];
            if (lastBg) lastBg.text += child;
            else accum.bgPlainParts.push(child);
          }
          else if (/^\s+$/.test(child)) {
            // Inter-word space: keep it attached to the previous word so
            // Latin-script lines keep their spacing in the canvas sweep.
            const last = accum.words[accum.words.length - 1];
            if (last && !last.text.endsWith(' ')) last.text += ' ';
            else if (!last) accum.plainParts.push(child);
          } else if (accum.words.length > 0) {
            // Untimed text between timed words (punctuation etc.).
            accum.words[accum.words.length - 1].text += child;
          } else {
            accum.pendingPrefix += child;
            accum.plainParts.push(child);
          }
          continue;
        }
        if (child.local === 'br') {
          if (mode === 'main') accum.plainParts.push(' ');
          continue;
        }
        const role = (attr(child, 'role') || '').toLowerCase();
        if (role === 'x-translation' || child.local === 'translation') {
          accum.translationParts.push(textContent(child));
          continue;
        }
        if (
          role === 'x-roman' ||
          role === 'x-romanization' ||
          child.local === 'transliteration' ||
          child.local === 'romanization'
        ) {
          accum.romanizationParts.push(textContent(child));
          continue;
        }
        const childMode: WalkMode = role === 'x-bg' ? 'bg' : mode;
        const begin = time(attr(child, 'begin'));
        if (child.local === 'span' && begin !== null && !hasTimedSpan(child)) {
          // Leaf timed span = one karaoke word (bg words keep their own
          // bucket until merged below). Nested timed spans recurse so
          // syllable timing survives.
          let end = time(attr(child, 'end'));
          const dur = time(attr(child, 'dur'));
          if (end === null && dur !== null) end = begin + dur;
          let text = textContent(child);
          if (childMode === 'main' && accum.pendingPrefix) {
            text = accum.pendingPrefix + text;
            accum.pendingPrefix = '';
          }
          if (text) pushWord(childMode, begin, end, text);
          continue;
        }
        walk(child, childMode);
      }
    };
    walk(p, 'main');

    // Resolve word durations: explicit end, else next word start, else
    // line end, else a 400ms tail. Minimum 40ms matches the KRC parser.
    let lineEnd = time(attr(p, 'end'));
    const lineDur = time(attr(p, 'dur'));
    if (lineEnd === null && lineBegin !== null && lineDur !== null) lineEnd = lineBegin + lineDur;

    const allWords = [...accum.words, ...accum.bgWords].sort((a, b) => a.startMs - b.startMs);
    for (let i = 0; i < allWords.length; i += 1) {
      const word = allWords[i];
      if (word.durationMs < 0) {
        const next = allWords[i + 1];
        const fallbackEnd = next ? next.startMs : lineEnd ?? word.startMs + 400;
        word.durationMs = Math.max(0, fallbackEnd - word.startMs);
      }
      word.durationMs = Math.max(40, word.durationMs);
    }

    const mainText = accum.words.length
      ? accum.words.map((w) => w.text).join('')
      : accum.plainParts.join('');
    const bgText = accum.bgWords.length
      ? accum.bgWords.map((w) => w.text).join('')
      : accum.bgPlainParts.join('');
    const text = [mainText.trim(), bgText.trim()].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    if (!text) continue;

    const key = attr(p, 'key') || attr(p, 'id') || '';
    const cleanSub = (value: string | undefined): string | undefined => {
      const v = String(value || '').replace(/\s+/g, ' ').trim();
      return v && v !== '//' && v !== text ? v : undefined;
    };
    const translation =
      cleanSub(accum.translationParts.join('')) ?? cleanSub(key ? headTranslations.get(key) : undefined);
    const romanization =
      cleanSub(accum.romanizationParts.join(' ')) ??
      cleanSub(key ? headRomanizations.get(key) : undefined);

    const startMs = lineBegin ?? (allWords.length ? allWords[0].startMs : null);
    if (lineEnd === null && allWords.length) {
      const last = allWords[allWords.length - 1];
      lineEnd = last.startMs + last.durationMs;
    }

    rawLines.push({
      startMs,
      endMs: lineEnd,
      text,
      translation,
      romanization,
      words: allWords.length ? allWords : undefined,
      agent: attr(p, 'agent') || undefined,
    });
  }

  if (!rawLines.length) return empty;

  // Duet sides: the primary singer (agent "v1" when present, else the
  // first person agent) stays left; other person agents go right, Apple
  // Music style. Group/chorus and unknown agents stay left.
  const personAgents: string[] = [];
  for (const line of rawLines) {
    if (!line.agent || personAgents.includes(line.agent)) continue;
    const type = agents.get(line.agent)?.type;
    if (type === undefined || type === 'person') personAgents.push(line.agent);
  }
  const primaryAgent = personAgents.includes('v1') ? 'v1' : personAgents[0];
  const hasDuet = personAgents.length > 1;

  // Timing completion. Fully untimed documents (timing="None") spread
  // evenly across the track like plain embedded lyrics; a stray untimed
  // line in a timed document starts where the previous line ended.
  const durationSec = options?.durationSec ?? 0;
  const allUntimed = rawLines.every((l) => l.startMs === null);
  const slotMs =
    allUntimed && rawLines.length > 0
      ? (Number.isFinite(durationSec) && durationSec > 0
          ? durationSec * 1000
          : rawLines.length * 4000) / rawLines.length
      : 0;

  const lines: LyricLine[] = [];
  let prevEnd = 0;
  rawLines.forEach((raw, idx) => {
    const startMs = raw.startMs ?? (allUntimed ? Math.round(idx * slotMs) : prevEnd);
    const endMs = raw.endMs ?? (allUntimed ? Math.round((idx + 1) * slotMs) : startMs + 4000);
    prevEnd = Math.max(prevEnd, endMs);
    lines.push({
      startMs,
      endMs: Math.max(startMs + 300, endMs),
      text: raw.text,
      translation: raw.translation,
      romanization: raw.romanization,
      words: raw.words,
      agent: raw.agent,
      duetSide:
        hasDuet && raw.agent && raw.agent !== primaryAgent && personAgents.includes(raw.agent)
          ? 'right'
          : undefined,
    });
  });
  lines.sort((a, b) => a.startMs - b.startMs);

  return {
    lines,
    hasWordTiming: lines.some((l) => Boolean(l.words && l.words.length > 0)),
    hasTranslation: lines.some((l) => Boolean(l.translation)),
    hasRomanization: lines.some((l) => Boolean(l.romanization)),
    source,
  };
}

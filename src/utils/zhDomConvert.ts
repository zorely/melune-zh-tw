import { convertToTraditional, ensureZhConvertLoaded, isZhConvertReady } from './zhConvert';

/**
 * Display-layer safety net for the Taiwan Traditional build: remote text the
 * app does not author (plugin store descriptions, server playlist/song names,
 * update notes, third-party errors) often arrives in Simplified Chinese.
 * When the effective locale is zh-TW, convert visible DOM text nodes and
 * placeholder/title/aria-label attributes to Taiwan Traditional so the
 * interface never shows Simplified. User input values are never touched.
 */

const CJK = /[\u3400-\u9fff]/;
const ATTRS = ['placeholder', 'title', 'aria-label'] as const;
const cache = new Map<string, string>();
let installed = false;
let applying = false;

function enabled(): boolean {
  const lang = document.documentElement.lang || '';
  return lang === '' || lang.toLowerCase().startsWith('zh-tw') || lang.toLowerCase() === 'zh-hant';
}

function convertCached(text: string): string {
  const hit = cache.get(text);
  if (hit !== undefined) return hit;
  const out = convertToTraditional(text);
  if (cache.size > 4000) cache.clear();
  cache.set(text, out);
  return out;
}

function skippable(node: Node): boolean {
  let el: Node | null = node.nodeType === Node.ELEMENT_NODE ? node : node.parentNode;
  while (el && el !== document.body) {
    if (el.nodeType === Node.ELEMENT_NODE) {
      const e = el as HTMLElement;
      const tag = e.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEXTAREA' || tag === 'INPUT') return true;
      if (e.isContentEditable) return true;
      if (e.hasAttribute('data-no-zh-convert')) return true;
    }
    el = el.parentNode;
  }
  return false;
}

function convertTextNode(node: Text): void {
  const value = node.nodeValue;
  if (!value || !CJK.test(value) || skippable(node)) return;
  const out = convertCached(value);
  if (out !== value) node.nodeValue = out;
}

function convertAttrs(el: Element): void {
  if (skippable(el)) return;
  for (const attr of ATTRS) {
    const value = el.getAttribute(attr);
    if (value && CJK.test(value)) {
      const out = convertCached(value);
      if (out !== value) el.setAttribute(attr, out);
    }
  }
}

function scan(root: Node): void {
  if (!enabled() || !isZhConvertReady()) return;
  applying = true;
  try {
    if (root.nodeType === Node.TEXT_NODE) {
      convertTextNode(root as Text);
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE && root !== document.body) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) convertTextNode(node as Text);
    if (root instanceof Element) {
      convertAttrs(root);
      root.querySelectorAll('[placeholder],[title],[aria-label]').forEach(convertAttrs);
    }
    if (document.title && CJK.test(document.title)) {
      const out = convertCached(document.title);
      if (out !== document.title) document.title = out;
    }
  } finally {
    applying = false;
  }
}

export function installZhDomConverter(): void {
  if (installed || typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
  installed = true;
  void ensureZhConvertLoaded().then(() => {
    if (document.body) scan(document.body);
  });
  const observer = new MutationObserver((mutations) => {
    if (applying || !enabled()) return;
    if (!isZhConvertReady()) {
      void ensureZhConvertLoaded().then(() => {
        if (document.body) scan(document.body);
      });
      return;
    }
    for (const m of mutations) {
      if (m.type === 'characterData') convertTextNode(m.target as Text);
      else if (m.type === 'attributes') convertAttrs(m.target as Element);
      else m.addedNodes.forEach((n) => scan(n));
    }
  });
  const start = () => {
    if (!document.body) return;
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...ATTRS],
    });
    scan(document.body);
  };
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
}

<script setup lang="ts">
/**
 * Self-drawn Dolby Atmos badge (v2.4): double-D symbol approximation +
 * "Dolby Atmos" text. v2.6.3 (user screenshot): no black background —
 * transparent, mark + text only, inheriting the surrounding text
 * colour (white on playback surfaces, theme colour in lists).
 * Pure CSS/SVG text — no Dolby trademark artwork is
 * copied, downloaded, or bundled. Visibility is decided by the caller
 * from E-AC-3 JOC evidence only (plain E-AC-3 never shows it).
 */
withDefaults(defineProps<{ size?: 'sm' | 'md' }>(), { size: 'sm' });
</script>

<template>
  <span class="dolby-atmos-badge" :class="`is-${size}`" data-dolby-atmos-badge role="img" aria-label="Dolby Atmos">
    <svg class="dolby-atmos-badge-mark" viewBox="0 0 24 14" fill="currentColor" aria-hidden="true">
      <path d="M1 1h5.2c3 0 5.3 2.7 5.3 6s-2.3 6-5.3 6H1V1zm2.4 2.2v7.6h2.7c1.7 0 3-1.7 3-3.8s-1.3-3.8-3-3.8H3.4z" />
      <path d="M23 1h-5.2c-3 0-5.3 2.7-5.3 6s2.3 6 5.3 6H23V1zm-2.4 2.2v7.6h-2.7c-1.7 0-3-1.7-3-3.8s1.3-3.8 3-3.8h2.7z" />
    </svg>
    <span class="dolby-atmos-badge-text" aria-hidden="true">Dolby Atmos</span>
  </span>
</template>

<style scoped>
.dolby-atmos-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  padding: 1px 2px;
  background: transparent;
  color: inherit;
  border: 0;
  box-shadow: none;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.35);
  line-height: 1.2;
  white-space: nowrap;
  pointer-events: none;
  user-select: none;
}
.dolby-atmos-badge-mark {
  height: 9px;
  width: auto;
  flex-shrink: 0;
}
.dolby-atmos-badge-text {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
}
.is-md {
  padding: 1px 2px;
  gap: 5px;
}
.is-md .dolby-atmos-badge-mark {
  height: 11px;
}
.is-md .dolby-atmos-badge-text {
  font-size: 12px;
}
</style>

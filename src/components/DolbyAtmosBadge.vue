<script setup lang="ts">
/**
 * Dolby Atmos 徽章（v2.8.2 Apple 式呈現）：自繪雙 D 標誌加 ATMOS
 * 文字，單色跟隨所在表面文字色（currentColor）、無描邊框、無底色，
 * 與 HR／HiFi／AAC／Apple Digital Master 同字級、同基線成一套。
 * 不複製 Dolby 商標素材；顯示與否由呼叫端依 E-AC-3 JOC 證據判定。
 */
withDefaults(defineProps<{ size?: 'sm' | 'md' }>(), { size: 'sm' });
</script>

<template>
  <span class="dolby-atmos-badge" :class="`is-${size}`" data-dolby-atmos-badge role="img" aria-label="Dolby Atmos">
    <svg class="dolby-atmos-badge-mark" viewBox="0 0 24 14" fill="currentColor" aria-hidden="true">
      <path d="M1 1h5.2c3 0 5.3 2.7 5.3 6s-2.3 6-5.3 6H1V1zm2.4 2.2v7.6h2.7c1.7 0 3-1.7 3-3.8s-1.3-3.8-3-3.8H3.4z" />
      <path d="M23 1h-5.2c-3 0-5.3 2.7-5.3 6s2.3 6 5.3 6H23V1zm-2.4 2.2v7.6h-2.7c-1.7 0-3-1.7-3-3.8s1.3-3.8 3-3.8h2.7z" />
    </svg>
    <span class="dolby-atmos-badge-text" aria-hidden="true">ATMOS</span>
  </span>
</template>

<style scoped>
.dolby-atmos-badge {
  display: inline-flex;
  align-items: center;
  gap: 3.5px;
  flex-shrink: 0;
  color: inherit;
  opacity: 0.92;
  line-height: 1;
  white-space: nowrap;
  pointer-events: none;
  user-select: none;
  vertical-align: baseline;
}
.dolby-atmos-badge-mark {
  height: 9px;
  width: auto;
  flex-shrink: 0;
}
.dolby-atmos-badge-text {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
}
.is-md {
  gap: 4.5px;
}
.is-md .dolby-atmos-badge-mark {
  height: 11px;
}
.is-md .dolby-atmos-badge-text {
  font-size: 13px;
}
</style>

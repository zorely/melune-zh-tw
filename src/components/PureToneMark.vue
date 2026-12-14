<script setup lang="ts">
import { computed } from 'vue';
import miyinIcon from '@/assets/miyin-icon.png';

const props = defineProps<{
  size?: number;
}>();

const boxSize = computed(() => props.size || 32);
</script>

<template>
  <!-- MIYIN official icon: hand-drawn character with orange headphones
       around the neck on a purple-pink starry background. The artwork
       itself carries the squircle corners (transparent outside). -->
  <img
    :src="miyinIcon"
    alt=""
    role="img"
    aria-label="MIYIN Logo"
    class="ml-mark"
    :style="{
      width: `${boxSize}px`,
      height: `${boxSize}px`,
      borderRadius: `${Math.round(boxSize * 0.235)}px`,
    }"
    draggable="false"
  />
</template>

<style scoped>
.ml-mark {
  display: inline-block;
  flex-shrink: 0;
  object-fit: cover;
  user-select: none;
  -webkit-user-drag: none;
}
</style>

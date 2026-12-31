<script setup lang="ts">
import { computed } from 'vue'
import { quantAvatar } from '@/utils/quant-avatar'
import type { ProfileAvatar } from '@/api/hermes/profiles'

const props = withDefaults(defineProps<{
  name: string
  avatar?: ProfileAvatar | null
  size?: number
}>(), {
  size: 24,
})

const generatedAvatar = computed(() => quantAvatar(props.avatar?.seed || props.name || 'default'))
const style = computed(() => ({
  width: `${props.size}px`,
  height: `${props.size}px`,
  flexBasis: `${props.size}px`,
}))
</script>

<template>
  <span class="profile-avatar-view" :style="style">
    <img
      class="profile-avatar-image"
      :src="avatar?.type === 'image' && avatar.dataUrl ? avatar.dataUrl : generatedAvatar"
      alt=""
      draggable="false"
    >
  </span>
</template>

<style scoped>
.profile-avatar-view {
  display: inline-flex;
  flex: 0 0 auto;
  border-radius: 50%;
  overflow: hidden;
  background: var(--bg-secondary);
}

.profile-avatar-image {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: cover;
}
</style>

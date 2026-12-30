<script setup lang="ts">
import { useReducedMotion } from '@/composables/useReducedMotion'
import { computed, nextTick, ref } from 'vue'
import { PERSON_BOTS, personBot } from '../../../../../shared/person-bots'
import { deploymentUrl } from '@/utils/deployment-url'
import { personBotLabel } from '@/utils/person-bot-label'

const props = defineProps<{ value: string; disabled?: boolean }>()
const emit = defineEmits<{ 'update:value': [value: string] }>()
const active = computed(() => personBot(props.value) ?? PERSON_BOTS[0])
const grid = ref<HTMLElement>()
const columns = 5
const reduced = useReducedMotion()

async function navigate(event: KeyboardEvent, index: number) {
  const count = PERSON_BOTS.length
  const next: Record<string, number> = {
    ArrowLeft: index - 1, ArrowRight: index + 1, ArrowUp: index - columns,
    ArrowDown: index + columns, Home: 0, End: count - 1,
  }
  if (props.disabled || !Object.hasOwn(next, event.key)) return
  event.preventDefault()
  emit('update:value', PERSON_BOTS[(next[event.key] + count) % count].type)
  await nextTick()
  grid.value?.querySelector<HTMLButtonElement>('.selected')?.focus()
}
</script>

<template>
  <div class="person-bot-picker">
    <figure class="bot-scene" aria-hidden="true">
      <img :src="deploymentUrl(reduced || disabled ? active.idleFrame : active.animations.idle)" alt="" />
      <figcaption>{{ personBotLabel(active) }} <small>{{ active.type.toUpperCase() }}</small></figcaption>
    </figure>
    <div ref="grid" class="bot-grid" :style="{ '--columns': columns }">
      <button v-for="(bot, index) in PERSON_BOTS" :key="bot.type" type="button" class="person-bot-option"
        :class="{ selected: bot === active }" :data-bot="bot.type" :aria-pressed="bot === active"
        :tabindex="bot === active ? 0 : -1" :disabled="disabled" @keydown="navigate($event, index)"
        @click="emit('update:value', bot.type)">
        <img :src="deploymentUrl(bot.idleFrame)" alt="" draggable="false" />
        <span>{{ personBotLabel(bot) }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;
.person-bot-picker {
  display: grid;
  grid-template-columns: 35% 1fr;
  gap: clamp(16px, 3cqi, 32px);
  align-items: center;
}
.bot-scene {
  margin: 0;
  position: relative;
  display: grid;
  place-items: center;
  height: 100%;
  min-height: 212px;
  border-radius: var(--radius-component, 22px);
  overflow: hidden;
  background: url('@/assets/quant-sun.svg') 86% 18% / auto 22% no-repeat,
      url('@/assets/quant-horizon.svg') center / cover;
  img {
    position: absolute;
    height: 76%;
    max-width: 90%;
    object-fit: contain;
    top: 7%;
    filter: drop-shadow(0 8px 7px rgba(var(--text-primary-rgb), .21));
  }
  figcaption {
    position: absolute;
    inset: auto 0 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 24px 18px 12px;
    color: var(--text-on-overlay);
    font-weight: 600;
    small { letter-spacing: .12em; }
  }
}
.bot-grid {
  display: grid;
  grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
  gap: clamp(5px, 1.2cqi, 12px);
}
.person-bot-option {
  display: grid;
  justify-items: center;
  gap: 4px;
  padding: 6px 2px 8px;
  color: $text-secondary;
  font: inherit;
  font-size: calc(var(--font-size-base, 14px) * .84);
  background: rgba(var(--accent-primary-rgb), .045);
  border: 2px solid transparent;
  border-radius: var(--radius-component, 14px);
  cursor: pointer;
  img { width: 88%; aspect-ratio: 1; }
  &:hover, &.selected { background: rgba(var(--accent-primary-rgb), .11); color: $accent-primary; }
  &.selected { border-color: currentColor; font-weight: 650; }
  &:focus-visible { outline: 2px solid $text-primary; outline-offset: -5px; }
  &:disabled { cursor: default; }
}
@container (max-width: 690px) {
  .person-bot-picker { grid-template-columns: 1fr; gap: 12px; }
  .bot-scene { height: clamp(115px, 20dvh, 180px); min-height: 0; background-size: auto 24%, 100% 100%; }
  .bot-scene img { height: 82%; top: 3%; }
  .bot-grid { max-width: 450px; width: 100%; margin: auto; }
  .person-bot-option { padding: 3px 0 5px; font-size: 11px; gap: 1px; }
}
</style>

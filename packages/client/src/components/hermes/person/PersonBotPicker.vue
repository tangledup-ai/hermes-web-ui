<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useReducedMotion } from '@/composables/useReducedMotion'
import { PERSON_BOTS, personBot } from '../../../../../shared/person-bots'
import { deploymentUrl } from '@/utils/deployment-url'
import { personBotLabel } from '@/utils/person-bot-label'

const props = defineProps<{ value: string; disabled?: boolean }>()
const emit = defineEmits<{ 'update:value': [value: string] }>()
const { t } = useI18n()
const active = computed(() => personBot(props.value) ?? PERSON_BOTS[0])
const current = computed(() => PERSON_BOTS.indexOf(active.value))
const picker = ref<HTMLElement>()
const reduced = useReducedMotion()
const count = PERSON_BOTS.length
const wrap = (index: number) => (index + count) % count
const offset = (index: number) => wrap(index - current.value + count / 2) - count / 2

async function select(index: number, focus = false) {
  if (props.disabled) return
  emit('update:value', PERSON_BOTS[wrap(index)].type)
  if (focus) {
    await nextTick()
    picker.value?.querySelector<HTMLButtonElement>('.selected')?.focus({ preventScroll: true })
  }
}

function navigate(event: KeyboardEvent) {
  const index = current.value
  const next: Record<string, number> = {
    ArrowLeft: index - 1, ArrowRight: index + 1, ArrowUp: index - count / 2,
    ArrowDown: index + count / 2, Home: 0, End: count - 1,
  }
  if (!Object.hasOwn(next, event.key)) return
  event.preventDefault()
  void select(next[event.key], true)
}

let drag: { x: number; y: number; id: number } | undefined
let swiped = false
function startDrag(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || props.disabled) return
  swiped = false
  drag = { x: event.clientX, y: event.clientY, id: event.pointerId }
}
function moveDrag(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.id) return
  const dx = event.clientX - drag.x
  if (Math.abs(dx) < 32 || Math.abs(dx) <= Math.abs(event.clientY - drag.y)) return
  picker.value?.setPointerCapture(event.pointerId)
  swiped = true
  drag = undefined
  void select(current.value - Math.sign(dx))
}
</script>

<template>
  <div ref="picker" class="person-bot-picker" @keydown="navigate" @pointerdown="startDrag"
    @pointermove="moveDrag" @pointerup="drag = undefined" @pointercancel="drag = undefined"
    @pointerleave="drag = undefined">
    <div class="bot-lineup">
      <button v-for="(bot, index) in PERSON_BOTS" :key="bot.type" type="button" class="person-bot-option"
        :class="{ selected: bot === active, 'bot-scene': bot === active, near: Math.abs(offset(index)) === 1,
          far: Math.abs(offset(index)) === 2, outside: Math.abs(offset(index)) > 2 }"
        :style="{ '--offset': offset(index) }" :data-bot="bot.type" :aria-pressed="bot === active"
        :tabindex="bot === active ? 0 : -1" :disabled="disabled"
        @click="(!$event.detail || !swiped) && select(index)">
        <span class="bot-portrait">
          <img :src="deploymentUrl(bot === active && !reduced && !disabled ? bot.animations.idle : bot.idleFrame)"
            alt="" draggable="false" />
        </span>
        <span class="bot-label">{{ personBotLabel(bot) }}</span>
      </button>
    </div>
    <button v-for="step in [-1, 1]" :key="step" type="button" class="bot-step" :class="{ prev: step < 0 }"
      :disabled="disabled" :aria-label="t(step < 0 ? 'person.previousBot' : 'person.nextBot')"
      @click="(!$event.detail || !swiped) && select(current + step)">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
        stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
    </button>
    <div class="bot-progress" aria-hidden="true">
      <i v-for="bot in PERSON_BOTS" :key="bot.type" :class="{ current: bot === active }" />
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;
.person-bot-picker {
  position: relative;
  --step: min(17cqi, 146px);
  --portrait: clamp(112px, min(24cqi, 24dvh), 190px);
  touch-action: pan-y pinch-zoom;
  user-select: none;
  button { background: transparent; border: 0; padding: 0; font: inherit; cursor: pointer; }
  button:disabled { cursor: default; }
  button:focus-visible { outline: 2px solid $accent-primary; outline-offset: -2px; }
}
.bot-lineup {
  position: relative;
  overflow: clip;
  height: calc(var(--portrait) + 46px);
}
.person-bot-option {
  position: absolute;
  inset: 0 auto 0 50%;
  width: var(--step);
  transform: translateX(calc(-50% + var(--step) * var(--offset)));
  display: grid;
  grid-template-rows: var(--portrait) 36px; grid-template-columns: minmax(0,1fr);
  align-items: center;
  justify-items: center;
  color: $text-secondary;
  border-radius: 14px;
  transition: transform .38s cubic-bezier(.22,1,.36,1), opacity .24s;
  &.outside { opacity: 0; visibility: hidden; transition: none; }
  &.selected { color: $text-primary; z-index: 1; }
  &:hover:not(:disabled) { color: $accent-primary; }
}
.bot-portrait {
  position: relative;
  grid-area: 1 / 1;
  width: var(--portrait);
  height: var(--portrait);
  pointer-events: none;
  transform: translateY(8%) scale(.53);
  transition: transform .38s cubic-bezier(.22,1,.36,1);
  .near & { transform: translateY(5%) scale(.68); }
  .selected & { transform: none; }
  &::after {
    content: ''; position: absolute; inset: 88% 19% 5%; border-radius: 50%;
    background: radial-gradient(ellipse, rgba(var(--text-primary-rgb), .2), transparent 70%);
    z-index: -1;
  }
  img { width: 100%; height: 100%; object-fit: contain; transition: translate .2s; }
  button:hover:not(:disabled,.selected) & img { translate: 0 -5%; }
}
.bot-label {
  grid-area: 2 / 1;
  font-size: 13px;
  white-space: nowrap;
  .selected & { font-size: 17px; font-weight: 650; }
}
.bot-step {
  position: absolute; top: calc(var(--portrait) / 2 - 15px); right: 0;
  width: 40px; height: 40px; display: grid; place-items: center;
  color: $text-secondary; border-radius: 50%;
  &.prev { left: 0; right: auto; transform: rotate(180deg); }
  &:hover:not(:disabled) { color: $accent-primary; background: rgba(var(--accent-primary-rgb), .08); }
}
.bot-progress {
  display: flex; gap: 6px; align-items: center; justify-content: center; padding-block: 3px;
  i { height: 5px; width: 5px; background: $text-secondary; opacity: .28; border-radius: 5px; transition: width .24s; }
  .current { width: 20px; opacity: 1; background: $accent-primary; }
}
@container (max-width: 640px) {
  .person-bot-picker { --step: 28cqi; --portrait: clamp(96px, min(38cqi, 20dvh), 150px); }
  .person-bot-option.near { width: min(var(--step), calc(44cqi - 64px)); }
  .person-bot-option.far { visibility: hidden; opacity: 0; }
  .bot-step { width: 32px; right: 0; &.prev { left: 0; } }
  .bot-label { font-size: 12px; }
}
@media (prefers-reduced-motion: reduce) {
  .person-bot-picker * { transition: none !important; }
}
</style>

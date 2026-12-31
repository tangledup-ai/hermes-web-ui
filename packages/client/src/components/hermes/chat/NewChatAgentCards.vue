<script setup lang="ts" generic="T extends string">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { chatSessionAgentAvatar } from '@/utils/chat-agent-avatar'

type AgentOption = { value: T; label: string; avatar?: string }
const props = defineProps<{
  value: AgentOption['value']
  options: readonly AgentOption[]
  disabled?: boolean
  loading?: boolean
}>()
const emit = defineEmits<{ 'update:value': [value: AgentOption['value']] }>()
const { t } = useI18n()
const viewport = ref<HTMLElement>()
const loop = computed(() => props.options.length > 5)
const cards = computed(() => Array.from({ length: loop.value ? 3 : 1 }, () => props.options).flat())
const activePosition = ref(0)
const fits = ref(false)
const effectsPaused = ref(false)
let motionQuery: MediaQueryList | undefined

function syncEffectVisibility() {
  effectsPaused.value = document.hidden
  if (document.hidden) stopPointerDrag()
}

let observer: ResizeObserver | undefined
let selectionTimer: ReturnType<typeof setTimeout> | undefined
let movingTo: number | null = null
let centeredLayout: { width: number; height: number; cardWidth: number } | undefined
let pointer: { id: number; x: number; left: number; moved: boolean } | null = null
let suppressClick = false
let rebaseFrame: number | undefined

function slots() {
  return Array.from(viewport.value?.querySelectorAll<HTMLElement>('.agent-card-slot') || [])
}

function center(position: number, smooth = false) {
  const el = viewport.value
  const slot = slots()[position]
  if (!el || !slot) return
  activePosition.value = position
  // A short roster stays centered as a group, including when the active card changes.
  const gap = parseFloat(getComputedStyle(slot.parentElement!).columnGap) || 0
  const count = props.options.length
  const wasCentered = fits.value
  fits.value = !loop.value && slot.offsetWidth * count + gap * (count - 1) + 24 <= el.clientWidth
  if (wasCentered && !fits.value) {
    // Measure the new scroll padding only after Vue leaves the centered layout.
    void nextTick(() => center(position))
    return
  }
  if (fits.value) {
    movingTo = null
    clearTimeout(selectionTimer)
    return
  }
  movingTo = position
  centeredLayout = { width: el.clientWidth, height: el.clientHeight, cardWidth: slot.offsetWidth }
  clearTimeout(selectionTimer)
  el.scrollTo({ left: slot.offsetLeft + slot.offsetWidth / 2 - el.clientWidth / 2,
    behavior: smooth && !motionQuery?.matches ? 'smooth' : 'instant' })
  selectionTimer = setTimeout(() => { finishScroll(); movingTo = null }, smooth ? 1200 : 50)
}

async function syncSelection() {
  await nextTick()
  const index = props.options.findIndex(option => option.value === props.value)
  if (index < 0) return
  const position = cards.value[activePosition.value]?.value === props.value
    ? activePosition.value : index + (loop.value ? props.options.length : 0)
  center(position)
}

function select(position: number) {
  if (props.disabled || suppressClick) return
  emit('update:value', cards.value[position].value)
  center(position, true)
}

function onScroll() {
  const el = viewport.value
  if (!el || fits.value || props.disabled || movingTo !== null) return
  const middle = el.scrollLeft + el.clientWidth / 2
  const allSlots = slots()
  if (centeredLayout && (centeredLayout.width !== el.clientWidth
    || centeredLayout.height !== el.clientHeight
    || centeredLayout.cardWidth !== allSlots[0]?.offsetWidth)) {
    // Form and window resizes change card geometry, not the selected Agent.
    void syncSelection()
    return
  }
  let closest = 0
  let distance = Infinity
  allSlots.forEach((slot, index) => {
    const delta = Math.abs(slot.offsetLeft + slot.offsetWidth / 2 - middle)
    if (delta < distance) { distance = delta; closest = index }
  })
  activePosition.value = closest
  const option = cards.value[closest]
  if (option && option.value !== props.value) emit('update:value', option.value)
  // Rebase the repeating row without changing the position within a card.
  const count = props.options.length
  if (loop.value && (closest < count || closest >= count * 2)) {
    const next = closest < count ? closest + count : closest - count
    const delta = allSlots[next].offsetLeft - allSlots[closest].offsetLeft
    el.scrollLeft += delta
    activePosition.value = next
    if (pointer) pointer.left += delta
  }
}

function onPointerDown(event: PointerEvent) {
  movingTo = null
  clearTimeout(selectionTimer)
  suppressClick = false
  if (fits.value || event.pointerType !== 'mouse' || event.button !== 0 || props.disabled || !viewport.value) return
  pointer = { id: event.pointerId, x: event.clientX, left: viewport.value.scrollLeft, moved: false }
}

function onPointerMove(event: PointerEvent) {
  if (!pointer || !viewport.value || event.pointerId !== pointer.id) return
  // Mouseup may occur outside the window before the row captures the pointer.
  if (!(event.buttons & 1)) { stopPointerDrag(); return }
  const delta = event.clientX - pointer.x
  if (!pointer.moved && Math.abs(delta) > 5) {
    pointer.moved = true
    viewport.value.setPointerCapture(event.pointerId)
  }
  if (pointer.moved) { event.preventDefault(); viewport.value.scrollLeft = pointer.left - delta }
}

function stopPointerDrag() {
  if (!pointer) return
  const id = pointer.id
  suppressClick = pointer.moved
  pointer = null
  if (viewport.value?.hasPointerCapture(id)) viewport.value.releasePointerCapture(id)
}

function onPointerUp(event: PointerEvent) {
  if (event.pointerId === pointer?.id) stopPointerDrag()
}

function finishScroll() {
  const el = viewport.value
  const target = movingTo === null ? null : slots()[movingTo]
  // An earlier scroll can finish before the new centering animation has reached its card.
  if (el && target && Math.abs(el.scrollLeft - (target.offsetLeft + target.offsetWidth / 2 - el.clientWidth / 2)) > 1) return
  const position = movingTo
  clearTimeout(selectionTimer)
  movingTo = null
  const count = props.options.length
  if (el && position !== null && loop.value && (position < count || position >= count * 2)) {
    // The clicked card has already animated to its selected size. Switching
    // to the middle copy must not replay that animation on a different node.
    const next = position < count ? position + count : position - count
    const allSlots = slots()
    el.classList.add('agent-card-viewport--rebasing')
    activePosition.value = next
    el.scrollLeft += allSlots[next].offsetLeft - allSlots[position].offsetLeft
    if (rebaseFrame !== undefined) cancelAnimationFrame(rebaseFrame)
    void nextTick(() => {
      if (!el.isConnected) return
      // Apply the selected styles before restoring normal transitions.
      void allSlots[next].offsetWidth
      rebaseFrame = requestAnimationFrame(() => {
        el.classList.remove('agent-card-viewport--rebasing')
        rebaseFrame = undefined
      })
    })
    return
  }
  onScroll()
}

function onWheel(event: WheelEvent) {
  const el = viewport.value
  // Ctrl+wheel belongs to browser zoom, including trackpad pinch gestures.
  if (!el || fits.value || props.disabled || props.options.length < 2 || event.ctrlKey) return
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
  const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
    : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? el.clientWidth : 1
  const left = Math.max(0, Math.min(el.scrollWidth - el.clientWidth, el.scrollLeft + delta * unit))
  // Let the page scroll when a finite row has reached its edge.
  if (left === el.scrollLeft) return
  event.preventDefault()
  clearTimeout(selectionTimer)
  movingTo = null
  el.scrollTo({ left, behavior: 'instant' })
}

function onKeydown(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || props.disabled) return
  event.preventDefault()
  const count = props.options.length
  if (!count) return
  const index = props.options.findIndex(option => option.value === props.value)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1
    : (index + (event.key === 'ArrowRight' ? 1 : -1) + count) % count
  suppressClick = false
  select(next + (loop.value ? count : 0))
  nextTick(() => slots()[activePosition.value]?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true }))
}

watch(() => props.value, () => {
  if (cards.value[activePosition.value]?.value !== props.value) void syncSelection()
})
watch(() => props.options, () => {
  activePosition.value = Math.max(0, props.options.findIndex(option => option.value === props.value))
    + (loop.value ? props.options.length : 0)
  void syncSelection()
}, { deep: true })
onMounted(() => {
  observer = new ResizeObserver(() => { void syncSelection() })
  if (viewport.value) observer.observe(viewport.value)
  motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
  // Listen before bubbling can be stopped by controls outside the card row.
  window.addEventListener('pointerup', onPointerUp, true)
  window.addEventListener('pointercancel', onPointerUp, true)
  window.addEventListener('blur', stopPointerDrag)
  document.addEventListener('visibilitychange', syncEffectVisibility)
  syncEffectVisibility()
  void syncSelection()
})
onUnmounted(() => {
  stopPointerDrag()
  observer?.disconnect(); clearTimeout(selectionTimer)
  if (rebaseFrame !== undefined) cancelAnimationFrame(rebaseFrame)
  window.removeEventListener('pointerup', onPointerUp, true)
  window.removeEventListener('pointercancel', onPointerUp, true)
  window.removeEventListener('blur', stopPointerDrag)
  document.removeEventListener('visibilitychange', syncEffectVisibility)
})
</script>

<template>
  <div class="agent-cards" :class="{ 'agent-cards--paused': effectsPaused }" :aria-label="t('chat.agent')" :aria-busy="loading">
    <div ref="viewport" class="agent-card-viewport" :class="{ fits }" @scroll.passive="onScroll" @scrollend="finishScroll" @wheel="onWheel" @keydown="onKeydown"
      @pointerdown="onPointerDown" @pointermove="onPointerMove" @pointerup="onPointerUp" @pointercancel="onPointerUp" @lostpointercapture="onPointerUp">
      <div class="agent-card-track">
        <div v-for="(option, position) in cards" :key="`${option.value}-${position}`" class="agent-card-slot">
          <button type="button" class="agent-card" data-theme-surface="card" :data-agent="option.value" :class="{ active: position === activePosition }"
            :disabled="disabled" :aria-label="option.label" :aria-pressed="position === activePosition"
            :aria-hidden="loop && Math.abs(position - activePosition) > 2 ? true : undefined"
            :tabindex="position === activePosition ? 0 : -1" @click="select(position)">
            <svg class="agent-weave" aria-hidden="true" viewBox="0 0 160 196" fill="none" preserveAspectRatio="none">
              <path v-for="n in 18" :key="n" :d="`M-20 ${62+n*5} C36 ${200-n*3} 107 ${26+n*9} 182 ${115-n*4}`" />
            </svg>
            <svg class="agent-mark" aria-hidden="true" viewBox="0 0 20 20" fill="none">
              <circle cx="10" cy="10" r="9" fill="currentColor" />
              <path d="m6 10 2.7 2.7L14 7.4" stroke="var(--ink)" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"/>
            </svg>
            <span class="agent-emblem">
              <img :src="option.avatar || chatSessionAgentAvatar({ codingAgentId: option.value }).src" alt="" draggable="false" />
            </span>
            <span class="agent-card-name">{{ option.label }}</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.agent-cards {
  position: relative;
  height: 100%;
  container-type: size;
  min-width: 0;
  width: 100%;
}
.agent-card-viewport {
  --card-width: clamp(92px, min(36cqw, 100cqh - 80px), 168px);
  --edge: min(8cqw, 72px);
  position: relative;
  height: 100%;
  display: flex;
  align-items: center;
  overflow-x: auto;
  scrollbar-width: none;
  overscroll-behavior-x: contain;
  mask-image: linear-gradient(90deg, transparent, #000 var(--edge), #000 calc(100% - var(--edge)), transparent);
  &::-webkit-scrollbar { display: none; }
  &.fits { mask-image: none; overflow-x: clip; }
}
.agent-card-viewport--rebasing .agent-card,
.agent-card-viewport--rebasing .agent-card * { transition: none !important; }
.agent-card-track {
  display: flex;
  flex: none;
  align-items: center;
  gap: min(4cqw, 20px);
  width: max-content;
  padding-inline: max(0px, calc((100cqw - var(--card-width)) / 2));
  .fits & { margin-inline: auto; padding-inline: 0; }
}
.agent-card-slot { width: var(--card-width); flex: none; user-select: none; }
.agent-card {
  --ink: var(--agent-quant, #224bd2);
  --base: var(--bg-card, white);
  position: relative;
  isolation: isolate;
  overflow: hidden;
  display: grid;
  justify-items: center;
  grid-template-rows: minmax(0, 1fr) auto;
  align-items: center;
  width: 100%;
  height: min(78cqh, var(--card-width) * 1.23);
  padding: 10% 6% 13%;
  border: 0;
  border-radius: clamp(13px, 7cqh, 20px);
  font: inherit;
  cursor: pointer;
  color: var(--text-primary, #192648);
  background: linear-gradient(145deg, var(--base), color-mix(in srgb, var(--base), var(--ink) 12%));
  box-shadow: 0 5px 14px rgba(var(--text-primary-rgb), .09), inset 0 0 0 1px color-mix(in srgb, var(--ink) 14%, transparent);
  transform: translateY(3%) scale(.94);
  transition: transform .3s cubic-bezier(.22,1,.36,1), box-shadow .3s;
  &[data-agent="hermes"] { --ink: var(--agent-hermes, #88512c); }
  &[data-agent="codex"] { --ink: var(--agent-codex, #6540ce); }
  &[data-agent="claude-code"] { --ink: var(--agent-claude, #af4b32); }
  &:hover:not(:disabled) { transform: translateY(-1%); }
  &.active {
    color: var(--text-on-agent-ink, white);
    transform: translateY(-2%);
    &::before {
      content: '';
      position: absolute;
      inset: 0;
      z-index: -2;
      background: radial-gradient(ellipse at 8% -10%, color-mix(in srgb, var(--ink), currentColor 38%), transparent 65%),
        linear-gradient(148deg, var(--ink), color-mix(in srgb, var(--ink), var(--agent-midnight, #0a133a) 61%));
    }
    box-shadow: 0 12px 20px -8px color-mix(in srgb, var(--ink) 53%, transparent);
  }
  &:disabled { cursor: default; opacity: .78; }
  &:focus-visible { outline: 2px solid var(--accent-primary, #244bdc); outline-offset: 3px; }
}
.agent-weave {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: -1;
  stroke: var(--ink);
  opacity: .18;
  stroke-width: .8;
  .active & { stroke: currentColor; opacity: .4; animation: drift 7s ease-in-out infinite alternate; }
}
.agent-mark { position: absolute; top: 7%; right: 8%; width: 13%; opacity: 0; }
.active .agent-mark { opacity: 1; }
.agent-emblem {
  display: grid; place-items: center;
  width: 54%; aspect-ratio: 1;
  background: var(--text-on-agent-ink, white); border-radius: 30%;
  box-shadow: 0 6px 12px rgba(var(--text-primary-rgb), .14);
  img { width: 82%; aspect-ratio: 1; object-fit: contain; border-radius: 20%; }
}
[data-agent="ekko-agent"] .agent-emblem {
  background: transparent; box-shadow: none; width: 73%;
  img { width: 100%; filter: drop-shadow(0 4px 5px color-mix(in srgb, var(--agent-midnight) 20%, transparent)); }
}
.agent-card-name {
  max-width: 100%; min-width: 0; font-weight: 650;
  font-size: clamp(13px, 6.5cqh, 17px);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.agent-cards--paused .active .agent-weave { animation-play-state: paused; }
@keyframes drift { to { transform: translateY(-7%) scaleY(1.2); } }
@media (prefers-reduced-motion: reduce) {
  .active .agent-weave { animation: none; }
  .agent-card { transition: none; }
}
@media (max-width: 768px) {
  .agent-cards { height: clamp(166px, 27dvh, 210px); }
}
</style>

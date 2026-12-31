import sharp from 'sharp'
import { expect, it } from 'vitest'
import { DEFAULT_PERSON_BOT_TYPE, PERSON_BOTS, personBot } from '../../packages/shared/person-bots'
import { chatSessionAgentAvatar, personAvatarAnimation } from '../../packages/client/src/utils/chat-agent-avatar'

const durations = { idle: 2800, thinking: 2400, searching: 2400, done: 2000, error: 3000, sleeping: 3200 }
const asset = (path: string) => sharp(`packages/client/public${path}`)

const types = ['q01', 'q02', 'q05', 'q07', 'q09', 'q10', 'q11', 'q12', 'q13', 'q14']

it('only offers the Q collection and defaults to Q01', () => {
  expect(PERSON_BOTS.map(bot => bot.type)).toEqual(types)
  expect(DEFAULT_PERSON_BOT_TYPE).toBe('q01')
  expect(personBot('unknown')).toBeUndefined()
})

it.each(types)(
  'resolves %s to its own transparent loops and matching picker still',
  async (type) => {
    const bot = personBot(type)!
    const avatar = chatSessionAgentAvatar({ id: 'person-main-test', bot_type: type, title: '助手' })
    expect(avatar).toEqual({ label: '助手', src: `/person/${type}/idle.png` })
    for (const state of Object.keys(durations) as (keyof typeof durations)[]) {
      const path = personAvatarAnimation(avatar, state)!
      expect(path).toBe(`/person/${type}/${state}.webp`)
      const metadata = await asset(path).metadata()
      const alpha = await asset(path).extractChannel('alpha').raw().toBuffer()
      expect(alpha.some(value => value > 0 && value < 255)).toBe(true)
      expect(metadata).toMatchObject({ width: 480, height: 480, loop: 0, hasAlpha: true })
      // WebP can merge consecutive identical frames into a longer hold.
      expect(metadata.pages).toBeGreaterThan(1)
      expect(metadata.delay?.every(ms => ms > 0 && ms % 40 === 0)).toBe(true)
      expect(metadata.delay?.reduce((sum, ms) => sum + ms, 0)).toBe(durations[state])
    }
    const still = await asset(bot.idleFrame).raw().toBuffer()
    expect(still.equals(await asset(bot.animations.idle).raw().toBuffer())).toBe(true)
  },
)

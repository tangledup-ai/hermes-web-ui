/** Bot appearance is independent of the runtime, model and conversation name. */
function quantBot(type: string, name: string) {
  const directory = `/person/${type}`
  const idleFrame = `${directory}/idle.png`
  return {
    type, name, avatar: idleFrame, idleFrame,
    // Center the idle still and the union of all thinking frames in the avatar.
    avatarOffset: { x: 0, y: 2 / 480 },
    thinkingOffset: { x: 14.5 / 480, y: 2.5 / 480 },
    animations: {
      idle: `${directory}/idle.webp`, thinking: `${directory}/thinking.webp`,
      searching: `${directory}/searching.webp`, done: `${directory}/done.webp`,
      error: `${directory}/error.webp`, sleeping: `${directory}/sleeping.webp`,
    },
  }
}

export const PERSON_BOTS = [
  quantBot('q01', '原点白'),
  quantBot('q02', '深夜银'),
  quantBot('q05', '小黄蜂'),
  quantBot('q07', '熊猫'),
  quantBot('q09', '竞速红'),
  quantBot('q10', '燕麦陶'),
  quantBot('q11', '钛橙'),
  quantBot('q12', '墨绿金'),
  quantBot('q13', '海军蓝'),
  quantBot('q14', '青柠黑'),
] as const

export const DEFAULT_PERSON_BOT_TYPE = PERSON_BOTS[0].type

// Old clients and stored sessions can still supply a retired appearance ID.
const retiredTypes = new Set([
  'zhezhe', 'xiaohe', 'dachu', 'nuannuan', 'yingying', 'shuishui',
  'xiaofei', 'youchai', 'erji', 'xingxing', 'paidui', 'yuyi',
])

export function personBotNameKey(name: string) {
  return name.trim().normalize('NFKC').toLowerCase()
}

export function personBot(type: unknown) {
  if (typeof type === 'string' && retiredTypes.has(type)) return PERSON_BOTS[0]
  return PERSON_BOTS.find(bot => bot.type === type)
}

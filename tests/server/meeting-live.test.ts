import { expect, it, vi } from 'vitest'
import { MeetingLive } from '../../packages/server/src/modules/meetings/live'

const owner = { userId: 1, profile: 'default' }

it('bounds snapshots, preserves the last final sentences, and expires disconnected recordings', () => {
  const live = new MeetingLive()
  const sent = vi.fn()
  const unsubscribe = live.subscribe(sent)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1)
  try {
    const capture = live.open(owner, 'long-capture', 1)!
    capture.started()
    for (let index = 0; index <= 120; index++) capture.result(String(index), true, index, index + 1)
    capture.close(false)
    capture.result('old task', false)
    capture.started()
    capture.close(true)
    const [disconnected] = live.snapshot(owner)
    expect(disconnected.status).toBe('disconnected')
    expect(disconnected.sentences).toHaveLength(120)
    expect(disconnected.sentences[0].text).toBe('1')
    expect(disconnected.partial).toBe('')
    const resumed = live.open(owner, 'long-capture', 2)!
    expect(live.snapshot(owner)[0].startedAt).toBe(1)
    resumed.close(true)

    for (let index = 0; index < 63; index++) live.saved(owner, `saved-${index}`, index, [])
    live.saved(owner, 'saved-overflow', 65, [])
    expect(live.open(owner, 'capture-overflow', 66)).toBeUndefined()
    expect(live.snapshot(owner)).toHaveLength(64)
    live.saved(owner, 'long-capture', 1, [])
    expect(live.open(owner, 'long-capture', 1)).toBeUndefined()
    expect(live.snapshot({ ...owner, profile: 'different' })).toHaveLength(0)

    clock.mockReturnValue(31 * 60_000)
    expect(live.snapshot(owner)).toEqual([])
    expect(sent).toHaveBeenCalledWith(owner, { type: 'remove', id: 'long-capture' })
    unsubscribe()
    sent.mockClear()
    expect(live.open(owner, 'capture-after-expiry', 100)).toBeDefined()
    expect(sent).not.toHaveBeenCalled()
  } finally {
    clock.mockRestore()
  }
})

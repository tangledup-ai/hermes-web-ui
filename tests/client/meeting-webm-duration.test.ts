// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { withMeetingWebmDuration } from '../../packages/client/src/utils/meetingWebmDuration'

const header = '1a45dfa39f4286810142f7810142f2810442f381084282847765626d4287810442858102'
const segment = '1853806701ffffffffffffff'
const info = '1549a966992ad7b1830f42404d80864368726f6d655741864368726f6d65'
const tail = '1654ae6b80' + '1f43b67501ffffffffffffffe78100'
const webm = (hex: string, type = 'audio/webm;codecs=opus') => new Blob([Buffer.from(hex, 'hex')], { type })

describe('browser meeting WebM duration', () => {
  it('adds a timestamp-scaled duration within Info without changing the audio payload', async () => {
    const original = webm(header + segment + info + tail)
    const prepared = await withMeetingWebmDuration(original, 1250)
    const bytes = Buffer.from(await prepared.arrayBuffer())
    const tag = bytes.indexOf(Buffer.from('448988', 'hex'))
    expect(tag).toBeGreaterThan(0)
    expect(bytes.readDoubleBE(tag + 3)).toBe(1250)
    expect(prepared.size).toBe(original.size + 11)
    expect(bytes.subarray(tag + 11).toString('hex')).toBe(tail)
    expect(prepared.type).toBe(original.type)
    expect(await withMeetingWebmDuration(prepared, 2000)).toBe(prepared)
  })

  it('honors a non-default timestamp scale', async () => {
    const original = webm(header + segment + info.replace('0f4240', '1e8480') + tail)
    const prepared = await withMeetingWebmDuration(original, 1250)
    const bytes = Buffer.from(await prepared.arrayBuffer())
    const tag = bytes.indexOf(Buffer.from('448988', 'hex'))
    expect(bytes.readDoubleBE(tag + 3)).toBe(625)
  })

  it('keeps other containers and malformed or indexed recordings byte-identical', async () => {
    const other = [webm(header + segment + info + tail, 'audio/mp4'), webm(header + segment + info.slice(0, -3)),
      webm(header + segment + '114d9b7480' + info + tail), webm(header + segment + info.replace('5741864368726f6d65', '5741864d6f7a696c61') + tail)]
    for (const input of other) expect(await withMeetingWebmDuration(input, 1000)).toBe(input)
    const input = webm(header + segment + info + tail)
    expect(await withMeetingWebmDuration(input, Number.NaN)).toBe(input)
  })
})

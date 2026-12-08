export const meetingSampleRate = 16_000

export interface MeetingPcmFrame {
  pcm: ArrayBuffer
  offsetMs: number
}

export async function meetingMicrophone(
  stream: MediaStream, recordingStarted: number, signal: AbortSignal, frame: (frame: MeetingPcmFrame) => void,
): Promise<{ finish(): Promise<void>; close(): void }> {
  const context = new AudioContext({ sampleRate: meetingSampleRate })
  let node: AudioWorkletNode | undefined
  let source: MediaStreamAudioSourceNode | undefined
  let closed = false
  let flushed: (() => void) | undefined
  const close = () => {
    if (closed) return
    closed = true
    flushed?.()
    signal.removeEventListener('abort', close)
    source?.disconnect()
    node?.disconnect()
    node?.port.close()
    void context.close().catch(() => {})
  }
  signal.addEventListener('abort', close, { once: true })
  try {
    signal.throwIfAborted()
    if (context.sampleRate !== meetingSampleRate || !context.audioWorklet) throw new Error('Meeting PCM capture is unavailable')
    await context.audioWorklet.addModule(new URL('meeting-pcm-processor.js', document.baseURI).href)
    signal.throwIfAborted()
    await context.resume()
    signal.throwIfAborted()
    const offsetMs = performance.now() - recordingStarted - context.currentTime * 1000
    node = new AudioWorkletNode(context, 'quant-meeting-pcm', { channelCount: 1, channelCountMode: 'explicit' })
    source = context.createMediaStreamSource(stream)
    const port = node.port
    port.onmessage = ({ data }) => {
      if (data.type === 'flushed') return flushed?.()
      if (closed || data.type !== 'pcm' || !(data.pcm instanceof ArrayBuffer)) return
      frame({ pcm: data.pcm, offsetMs: Math.max(0, Math.round(offsetMs + data.frame * 1000 / meetingSampleRate)) })
      port.postMessage('ack')
    }
    // The worklet writes only silence to its output. A destination keeps it scheduled.
    source.connect(node).connect(context.destination)
    return { close, finish: async () => {
      if (closed) return
      await new Promise<void>(resolve => {
        const timer = window.setTimeout(() => resolve(), 160)
        flushed = () => { window.clearTimeout(timer); resolve() }
        port.postMessage('flush')
      })
      close()
    } }
  } catch (error) {
    close()
    throw error
  }
}

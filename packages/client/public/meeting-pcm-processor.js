// AudioContext resamples this graph to 16 kHz. Keep a bounded handoff to the UI thread.
class MeetingPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new ArrayBuffer(1280)
    this.view = new DataView(this.buffer)
    this.count = 0
    this.outstanding = 0
    this.stopped = false
    this.port.onmessage = ({ data }) => {
      if (data === 'ack') this.outstanding = Math.max(0, this.outstanding - 1)
      if (data === 'flush') {
        this.publish()
        this.stopped = true
        this.port.postMessage({ type: 'flushed' })
      }
    }
  }

  publish() {
    if (this.count && this.outstanding < 12) {
      const pcm = this.buffer.slice(0, this.count * 2)
      this.port.postMessage({ type: 'pcm', pcm, frame: this.frame }, [pcm])
      this.outstanding++
    }
    this.count = 0
  }

  process(inputs) {
    if (this.stopped) return false
    const samples = inputs[0]?.[0]
    if (!samples?.length) this.publish()
    for (let index = 0; index < (samples?.length ?? 0); index++) {
      if (this.count === 0) this.frame = currentFrame + index
      const sample = Math.max(-1, Math.min(1, samples[index]))
      this.view.setInt16(this.count * 2, sample * (sample < 0 ? 32768 : 32767), true)
      if (++this.count === 640) this.publish()
    }
    return true
  }
}

registerProcessor('quant-meeting-pcm', MeetingPcmProcessor)

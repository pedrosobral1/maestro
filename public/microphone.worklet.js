class MaestroMicrophone extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super()
    this.remaining = processorOptions.maxSamples
    this.buffer = new ArrayBuffer(8192 * 2)
    this.samples = new DataView(this.buffer)
    this.used = 0
    this.finished = false
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') this.finish()
    }
  }

  flush() {
    if (!this.used) return
    const chunk = this.used * 2 === this.buffer.byteLength ? this.buffer : this.buffer.slice(0, this.used * 2)
    this.port.postMessage(chunk, [chunk])
    this.used = 0
  }

  finish() {
    if (this.finished) return
    this.finished = true
    this.flush()
    this.port.postMessage('done')
  }

  process(inputs) {
    if (this.finished) return false
    const channel = inputs[0][0]
    if (!channel) return true
    for (let index = 0; index < channel.length && this.remaining > 0; index++) {
      const sample = Math.max(-1, Math.min(1, channel[index]))
      this.samples.setInt16(this.used * 2, sample * (sample < 0 ? 32768 : 32767), true)
      this.used++
      this.remaining--
      if (this.used * 2 === this.buffer.byteLength) {
        this.flush()
        this.buffer = new ArrayBuffer(8192 * 2)
        this.samples = new DataView(this.buffer)
      }
    }
    if (!this.remaining) this.finish()
    return !this.finished
  }
}

registerProcessor('maestro-microphone', MaestroMicrophone)

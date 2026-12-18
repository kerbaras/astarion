class CallMic extends AudioWorkletProcessor {
  #frame = new Float32Array(Math.round(sampleRate * 0.02));
  #offset = 0;

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (const sample of channel) {
      this.#frame[this.#offset++] = sample;
      if (this.#offset === this.#frame.length) {
        this.port.postMessage(this.#frame, [this.#frame.buffer]);
        this.#frame = new Float32Array(Math.round(sampleRate * 0.02));
        this.#offset = 0;
      }
    }
    return true;
  }
}

registerProcessor("call-mic", CallMic);

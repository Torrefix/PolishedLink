// Coda audio: riceve campioni stereo interleaved dal gioco e li riproduce.
class GBAudio extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(sampleRate * 2); // 1 s stereo
    this.r = 0; this.w = 0; this.n = 0;
    this.max = Math.round(sampleRate * 0.12); // latenza massima ~120 ms
    this.started = false;
    this.port.onmessage = (e) => {
      const d = e.data, cap = this.buf.length / 2;
      for (let i = 0; i < d.length; i += 2) {
        this.buf[this.w * 2] = d[i]; this.buf[this.w * 2 + 1] = d[i + 1];
        this.w = (this.w + 1) % cap;
        this.n++;
      }
      if (this.n > this.max) { // troppo indietro: salta avanti
        const drop = this.n - this.max / 2;
        this.r = (this.r + drop) % cap; this.n -= drop;
      }
    };
  }
  process(_, outputs) {
    const L = outputs[0][0], R = outputs[0][1], cap = this.buf.length / 2;
    if (!this.started && this.n < sampleRate * 0.04) return true; // piccolo cuscinetto iniziale
    this.started = true;
    for (let i = 0; i < L.length; i++) {
      if (this.n > 0) {
        L[i] = this.buf[this.r * 2]; R[i] = this.buf[this.r * 2 + 1];
        this.r = (this.r + 1) % cap; this.n--;
      } else { L[i] = R[i] = 0; this.started = false; }
    }
    return true;
  }
}
registerProcessor('gb-audio', GBAudio);

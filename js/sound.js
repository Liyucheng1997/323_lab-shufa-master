/** 笔锋擦纸声：滤波噪声，响度跟着行笔速度与压力走 */
let ctx = null, gain, filt, on = false;
export function setSound(v) {
  on = v;
  if (v && !ctx) {
    ctx = new AudioContext();
    const n = ctx.sampleRate * 2, buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
    let b = 0; for (let i = 0; i < n; i++) { const w = Math.random() * 2 - 1; b = 0.93 * b + 0.07 * w; d[i] = w * 0.35 + b * 1.6; }
    const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
    filt = ctx.createBiquadFilter(); filt.type = 'bandpass'; filt.frequency.value = 2400; filt.Q.value = 0.6;
    gain = ctx.createGain(); gain.gain.value = 0;
    src.connect(filt).connect(gain).connect(ctx.destination); src.start();
  }
  if (ctx) v ? ctx.resume() : (gain.gain.value = 0, ctx.suspend());
}
export function brushSound(speed, press) {
  if (!on || !ctx) return;
  const t = ctx.currentTime;
  gain.gain.setTargetAtTime(Math.min(0.13, speed * 0.075 * (0.4 + press)), t, 0.03);
  filt.frequency.setTargetAtTime(1300 + speed * 1500 - press * 500, t, 0.05);
}
export function thud() { // 钤印
  if (!on || !ctx) return;
  const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime;
  o.frequency.setValueAtTime(150, t); o.frequency.exponentialRampToValueAtTime(48, t + 0.12);
  g.gain.setValueAtTime(0.28, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
  o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.22);
}

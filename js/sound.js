// The sound of paper: a leaf is lifted, sweeps over and comes to lie on the others. Nothing is played back from a file:
// it is made here out of noise, much of it in tiny grains (what crackles in a sheet as it bends), and it follows the
// book: which side it happens on, how long the leaf takes, and what paper it is. On, unless it is switched off in the
// settings; browsers keep quiet until the page has been touched.
import { clamp } from './anim.js';

const KEY = 'folio.sound';
const LOUD = 0.9;
const SHEETS = 4; // different stretches of rustling, so that no two turns sound alike
const LONG = 1.6; // s, each
const IDLE = 8000; // ms without a sound: the audio is let go to sleep
const WOVE = { airy: 1, ring: 1 };

/** A stretch of rustling: a breath of noise that comes and goes, and grains thrown in, thick and thin. */
function rustle(ctx) {
  const { sampleRate: sr } = ctx;
  const n = Math.round(LONG * sr);
  const buffer = ctx.createBuffer(1, n, sr);
  const out = buffer.getChannelData(0);
  let level = 0;
  let to = 0;
  for (let i = 0; i < n; i++) {
    if (i % 441 === 0) to = Math.random() ** 2.5;
    level += (to - level) * 0.004;
    out[i] = (Math.random() * 2 - 1) * 0.3 * level;
  }
  let at = 0;
  let thick = 1;
  while (at < n) {
    if (Math.random() < 0.06) thick = 0.3 + 2.2 * Math.random();
    at += Math.ceil((-Math.log(1 - Math.random()) * sr) / (420 * thick));
    const loud = 0.9 * Math.random() ** 3;
    const fade = Math.exp(-1 / (sr * (0.0004 + 0.0022 * Math.random() ** 2)));
    for (let i = at, a = loud; i < n && a > 0.004; i++, a *= fade) out[i] += (Math.random() * 2 - 1) * a;
  }
  let sum = 0;
  for (const v of out) sum += v * v;
  const k = 0.14 / Math.sqrt(sum / n);
  for (let i = 0; i < n; i++) out[i] = clamp(out[i] * k, -1, 1);
  return buffer;
}

export class PaperSound {
  constructor() {
    this.on = true;
    try {
      this.on = localStorage.getItem(KEY) !== '0';
    } catch (err) {
      console.warn('sound: what was set is lost', err);
    }
    this.paper = WOVE;
    this.ctx = null;
    for (const type of ['pointerup', 'keydown', 'click']) window.addEventListener(type, this.wake, { passive: true });
  }

  set(on) {
    this.on = on;
    try {
      localStorage.setItem(KEY, on ? '1' : '0');
    } catch (err) {
      console.warn('sound: set for this visit only', err);
    }
    if (on) this.wake();
    else if (this.ctx) this.ctx.suspend();
  }

  /** The page has been touched: sound is allowed from now on. */
  wake = () => {
    if (!this.on || !window.AudioContext) return;
    if (!this.ctx) this.use(new AudioContext({ latencyHint: 'interactive' }));
    if (this.ctx.state === 'suspended') this.ctx.resume().catch((err) => console.warn('sound', err));
    this.rest();
  };

  use(ctx) {
    this.ctx = ctx;
    this.sheets = Array.from({ length: SHEETS }, () => rustle(ctx));
    this.out = ctx.createGain();
    this.out.gain.value = LOUD;
    const soft = ctx.createDynamicsCompressor(); // (many leaves at once don't add up to a roar)
    this.out.connect(soft).connect(ctx.destination);
  }

  rest() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.ctx && this.ctx.suspend(), IDLE);
  }

  /** Can it be heard now? */
  get ready() {
    if (!this.on || !this.ctx || document.hidden) return false;
    if (this.ctx.state !== 'running') this.ctx.resume().catch((err) => console.warn('sound', err));
    this.rest();
    return true;
  }

  /**
   * One stroke of rustling. at: s from now; long; loud at its height, which comes `peak` (0…1) of the way in; low, high:
   * the pitch it starts and is highest at (Hz); from, to: where, −1 left … 1 right.
   */
  stroke({ at = 0, long, loud, peak = 0.5, low, high, from = 0, to = from, wide = 0.6 }) {
    const { ctx } = this;
    const t = ctx.currentTime + at;
    const src = ctx.createBufferSource();
    src.buffer = this.sheets[Math.floor(Math.random() * SHEETS)];
    src.loop = true;
    src.playbackRate.value = 0.88 + 0.24 * Math.random();
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = wide;
    const { ring } = this.paper;
    band.frequency.setValueAtTime(low * ring, t);
    band.frequency.linearRampToValueAtTime(high * ring, t + long * peak);
    band.frequency.linearRampToValueAtTime(low * ring, t + long);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(loud, t + long * peak);
    gain.gain.setTargetAtTime(0, t + long * peak, (long * (1 - peak)) / 3.2);
    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(from, t);
    pan.pan.linearRampToValueAtTime(to, t + long);
    src.connect(band).connect(gain).connect(pan).connect(this.out);
    src.start(t, Math.random() * LONG);
    src.stop(t + long * 1.3 + 0.05);
  }

  /** The soft knock of paper on paper. much: 1 a leaf … 3 a thick block. */
  knock(side, loud, much = 1) {
    const { ctx } = this;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    const f = (150 / much ** 0.6) * (0.92 + 0.16 * Math.random());
    o.frequency.setValueAtTime(f, t);
    o.frequency.exponentialRampToValueAtTime(f * 0.55, t + 0.09 * much ** 0.5);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(loud, t + 0.004);
    gain.gain.setTargetAtTime(0, t + 0.004, 0.022 * much ** 0.5);
    const pan = ctx.createStereoPanner();
    pan.pan.value = side;
    o.connect(gain).connect(pan).connect(this.out);
    o.start(t);
    o.stop(t + 0.3);
  }

  // =============================================================== what a book does (dir: +1 forward, right to left)
  /** A leaf sets off and is `long` seconds on its way. */
  turn(dir, long = 0.82, k = 1) {
    if (!this.ready) return;
    const light = clamp(this.paper.airy, 0.5, 1.6);
    this.stroke({ long: 0.2, loud: 0.5 * k, peak: 0.25, low: 2600, high: 4600, from: 0.5 * dir, wide: 0.8 });
    this.stroke({ at: 0.06, long: long * 0.9, loud: 0.62 * k * light ** 0.3, peak: 0.5, low: 900, high: 2700, from: 0.5 * dir, to: -0.5 * dir });
  }

  /** It comes down (side: −1 left, 1 right). */
  land(side, k = 1) {
    if (!this.ready) return;
    this.stroke({ long: 0.13, loud: 0.55 * k, peak: 0.12, low: 1500, high: 2300, from: 0.5 * side });
    this.knock(0.5 * side, (0.16 * k) / clamp(this.paper.airy, 0.6, 2) ** 0.5);
  }

  /** One of many that run off under the thumb. */
  flick(dir) {
    if (!this.ready) return;
    this.stroke({ long: 0.075, loud: 0.5 + 0.25 * Math.random(), peak: 0.1, low: 2000, high: 3400, from: 0.4 * dir, to: -0.2 * dir, wide: 0.7 });
    this.knock(0.3 * dir, 0.05);
  }

  /** Many leaves are taken together (much: 0…1 of the book). */
  lift(dir, much) {
    if (this.ready) this.stroke({ long: 0.28, loud: 0.55, peak: 0.3, low: 1100, high: 2600 - 900 * much, from: 0.5 * dir });
  }

  /** … go over … */
  sweep(dir, much, long) {
    if (this.ready) this.stroke({ long, loud: 0.7, peak: 0.45, low: 500, high: 1900 - 700 * much, from: 0.5 * dir, to: -0.5 * dir, wide: 0.45 });
  }

  /** … and come down. */
  thud(side, much) {
    if (!this.ready) return;
    this.stroke({ long: 0.22, loud: 0.7, peak: 0.08, low: 700, high: 1500, from: 0.5 * side, wide: 0.45 });
    this.knock(0.5 * side, 0.3 + 0.25 * much, 1.5 + 1.5 * much);
  }
}

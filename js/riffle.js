// Skimming: the leaves run off under your thumb, one close after another, for as long as you hold on. Each flies as a
// leaf of a short jump does (turning.js); going really fast, several leaves go over with every one you see. The pages are
// drawn small while they fly past, and sharp again where you stop. A touch stops it. Mixed into Reader (reader.js).
import { clamp } from './anim.js';
import { uncurled } from './bend.js';

const AIR = 5; // leaves in the air at once (airleaf.MAXL)
const SKIM = { rate: 9, across: Infinity }; // leaves a second that you see
const FAST = { rate: 13, across: 2.6 }; // … and in how many seconds it is through the whole book, however thick
const START = 5; // leaves a second it sets off with
const GAIN = 0.35; // s: how soon it is up to its speed
const QUICK = 720; // px: how high a page is drawn that only flies past
const COAST = { least: 0.35, most: 1.6, per: 1 / 1500 }; // s it runs on when let go, by the speed of the fingers (px/s)
const FEW = 3; // leaves: no further than that, you haven't left your place
// Two fingers on a touchpad: px scrolled lately, and the ms in which that is forgotten. (A brisk swipe comes to some 700,
// a hard one to 1500, one that turns a page to 300.) faded, again: it has died down to this much of its height, and picks
// up by this much: swiped once more.
const WHEEL = { start: 480, fast: 1150, stop: 120, fade: 120, faded: 0.9, again: 1.25 };

export class Riffle {
  /** Skim on (+1) or back (−1), until letGo or stopRiffle. fast: really fast. Returns false if it can't. */
  startRiffle(dir, fast = false, by = 'hand') {
    if (!this.canTurn()) return false;
    const speed = fast ? FAST : SKIM;
    if (this.riffle && this.riffle.dir === dir) {
      Object.assign(this.riffle, { speed, by, left: Infinity, coast: 0 });
      return true;
    }
    if (this.riffle || this.flights.some((f) => f.dir !== dir || !this.flightCompletes(f))) this.finishFlights(true);
    const from = this.ahead;
    if (dir > 0 ? from >= this.d.leaves : from <= 0) {
      this.app.ui.nudge(dir > 0 ? 'end' : 'start');
      return false;
    }
    if (this.zoomed) this.home();
    this.dropPicked();
    this.app.clearPeek();
    this.lifted = null;
    this.hover.target = this.hover.amount = 0;
    const kept = !this.finger && this.s > 0;
    if (kept) this.finger = { s: this.s, side: this.side, spot: null }; // (your place, to go back to)
    this.jumpLanded = null;
    this.riffle = { dir, speed, by, rate: START, due: 1, k: dir > 0 ? from - 1 : from, s0: this.s, kept, left: Infinity, coast: 0 };
    if (this.solo) {
      // one page in view: the one the leaves fly off
      this.side = dir > 0 ? 1 : 0;
      this.riding = null;
      this.home();
    }
    this.app.ui.restChrome();
    this.app.lighting.gust(dir, 1.15);
    this.app.invalidate();
    return true;
  }

  /** The fingers are off, at vx px/s: it runs on a little, slower and slower. */
  letGo(vx = 0) {
    const r = this.riffle;
    if (r && r.left === Infinity) r.left = r.coast = clamp(Math.abs(vx) * COAST.per, COAST.least, COAST.most);
  }

  /** No further: what is in the air comes down. */
  stopRiffle() {
    if (this.riffle) this.riffle.left = 0;
  }

  /** Every frame: the next leaves set off. */
  riffleStep(dt) {
    const r = this.riffle;
    if (!r) return;
    if (r.by === 'wheel' && r.left === Infinity && this.scrolled() < WHEEL.stop) this.letGo();
    if (r.left !== Infinity) r.left = Math.max(0, r.left - dt);
    if (!r.left) {
      if (!this.flights.length) this.endRiffle();
      return;
    }
    const slow = r.coast ? Math.sqrt(r.left / r.coast) : 1;
    r.rate += (Math.max(START, r.speed.rate * slow) - r.rate) * (1 - Math.exp(-dt / GAIN));
    r.due = Math.min(1, r.due + dt * r.rate); // (after a slow frame it doesn't catch up)
    if (r.due < 1 || this.flights.length >= AIR) return;
    r.due = 0;
    const { leaves } = this.d;
    const last = r.dir > 0 ? leaves - 1 : 0;
    if (r.k === last) return this.stopRiffle();
    const step = this.riffleStride(slow);
    r.k = clamp(r.k + r.dir * step, 0, leaves - 1);
    const before = this.flights[this.flights.length - 1];
    this.flights.push(this.flight(r.k, r.dir, 'fan', { riffle: true, before, dur: clamp((AIR - 0.6) / r.rate, 0.3, 0.62), curl: uncurled(-0.12, 0.6) }));
    this.app.sound.flick(r.dir);
    this.riffleAhead(step);
  }

  /** How many leaves go over with each one you see. */
  riffleStride(slow) {
    const { tp, leaves } = this.d;
    if (tp / leaves > 0.045) return 1; // (leaves this thick are counted one by one: leftCount)
    const { rate, across } = this.riffle.speed;
    return Math.max(1, Math.round((leaves / (rate * across)) * slow * slow));
  }

  /** Small pictures of the pages that come next, the nearest first; what has flown past isn't wanted any more. */
  riffleAhead(step) {
    const { dir, k } = this.riffle;
    this.dropQueued((leaf) => (leaf - this.s) * dir < -1);
    for (let i = 0; i < AIR; i++)
      for (const n of this.sidesOf(k + i * dir * step)) {
        if (!n) continue;
        this.thumbFirst(n);
        this.requestPage(n, 1 + i, QUICK);
      }
  }

  /** How high page images are wanted now (undefined: as for reading). */
  get quickHeight() {
    return this.riffle ? QUICK : undefined;
  }

  /** Is leaf k one of those a skim still needs the pictures of? */
  riffleNeeds(k) {
    const way = (k - this.s) * this.riffle.dir;
    return way >= -2 && way <= 2 * AIR * this.riffleStride(1);
  }

  /** It has come to rest: this is where you are now, and your old place is kept if you have gone far from it. */
  endRiffle() {
    const { s0, kept } = this.riffle;
    this.riffle = null;
    if (kept && Math.abs(this.s - s0) < FEW) this.finger = null;
    this.jumpLanded = this.finger ? this.s : null;
    this.syncFinger();
    this.onSpreadChanged();
    for (const leaf of this.leafOf.values()) this.assignLeafTextures(leaf);
    if (this.solo) this.home();
    this.lightStale = true;
    this.app.invalidate();
  }

  // =============================================================== what sets it off
  /** Three fingers or more on the page. */
  startMany() {
    const g = this.gesture;
    if (g && g.mode === 'many') {
      g.n = Math.max(g.n, this.pointers.size);
      if (g.dir) this.startRiffle(g.dir, g.n > 3);
      return;
    }
    if (g && g.mode === 'pinch') {
      // (the first two were no pinch)
      this.zoomTarget = g.z0;
      this.panTarget.copy(g.pan0);
    }
    this.gesture = { mode: 'many', n: this.pointers.size, dir: 0 };
  }

  moveMany(g) {
    const all = [...this.pointers.values()];
    const mean = (f) => all.reduce((t, p) => t + f(p), 0) / all.length;
    const dx = mean((p) => p.x - p.x0);
    if (g.dir || Math.abs(dx) < 24 || Math.abs(dx) < Math.abs(mean((p) => p.y - p.y0))) return;
    g.dir = dx < 0 ? 1 : -1;
    this.startRiffle(g.dir, g.n > 3);
  }

  /** How much has been scrolled just now (px, fading). */
  scrolled() {
    const w = this.scroll;
    return w ? w.sum * Math.exp((w.t - performance.now()) / WHEEL.fade) : 0;
  }

  /** A brisk swipe on a touchpad skims for as long as it runs on; a hard one, or another on top, really fast. True if it does. */
  wheelRiffle(d) {
    const dir = Math.sign(d);
    const was = this.scroll && this.scroll.dir === dir ? this.scrolled() : 0;
    const sum = was + Math.abs(d);
    const r = this.riffle;
    const runs = !!r && r.by === 'wheel' && r.dir === dir;
    const top = runs ? Math.max(this.scroll.top, sum) : sum;
    const low = runs && sum < WHEEL.faded * top ? Math.min(this.scroll.low, sum) : runs ? this.scroll.low : Infinity;
    this.scroll = { dir, sum, top, low, t: performance.now() };
    if (runs && sum < WHEEL.start) return true;
    const fast = sum >= WHEEL.fast || (runs && (r.speed === FAST || sum > WHEEL.again * low));
    return sum >= WHEEL.start && this.startRiffle(dir, fast, 'wheel');
  }
}

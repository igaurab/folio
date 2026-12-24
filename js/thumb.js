// Opening the book somewhere further on: a thumb goes in among the page edges, as deep as you like, and everything above
// it comes up in one block (jump.js) and over with the hand. Let go early and it falls back; a tap sends it over. While a
// mouse is over the edges, or a finger on them, a label says which pages it would open at. Mixed into Reader (reader.js).
import * as THREE from 'three';
import { clamp, smoothDamp } from './anim.js';
import { NARC, NLAY } from './block.js';

const LIFT = 0.2; // rad: how far the block comes up as soon as it is taken
const FEW = 3; // leaves: no further than that, you haven't left your place
const WIDE = { mouse: 5, touch: 13 }; // px: edges seen narrower than this are taken for the top page's own
const HEAVY = { least: 0.1, more: 0.07 }; // s: how lazily a block follows, the thinnest and what the whole book adds
const OVER = 0.42; // let go beyond this much of the way, it goes over

const _p = new THREE.Vector3();
const cross = (ax, az, bx, bz) => ax * bz - az * bx;

/** How deep in a side's leaves (0 at its board … 1 the page on top) a ray meets their fore-edge or tail: { t, v }, or null. out: 1 the right
 *  side, −1 the left. */
function meet(S, out, { o, d }, Hp) {
  const n = NARC + 1;
  let best = null;
  for (let l = 0; l < NLAY; l++) {
    const i = l * n + NARC;
    const ex = S.X[i + n] - S.X[i];
    const ez = S.Z[i + n] - S.Z[i];
    const det = cross(d.x, d.z, ex, ez);
    if (Math.abs(det) < 1e-9) continue;
    const rx = S.X[i] - o.x;
    const rz = S.Z[i] - o.z;
    const t = cross(rx, rz, ex, ez) / det;
    const w = cross(rx, rz, d.x, d.z) / det;
    if (t > 0 && w >= 0 && w <= 1 && Math.abs(o.y + t * d.y) <= Hp / 2 && (!best || t < best.t)) best = { t, v: (l + w) / NLAY };
  }
  if (d.y <= 1e-6) return best;
  // the tail, seen from below
  const t = (-Hp / 2 - o.y) / d.y;
  if (t <= 0 || (best && best.t < t)) return best;
  const x = out * (o.x + t * d.x);
  if (x < 0) return best;
  const z = o.z + t * d.z;
  let under = null;
  for (let l = 0; l <= NLAY; l++) {
    const a = l * n;
    if (x > Math.abs(S.X[a + NARC])) {
      under = null;
      continue;
    }
    let i = 0;
    while (i < NARC - 1 && Math.abs(S.X[a + i + 1]) < x) i++;
    const x0 = Math.abs(S.X[a + i]);
    const w = clamp((x - x0) / Math.max(1e-6, Math.abs(S.X[a + i + 1]) - x0), 0, 1);
    const h = S.Z[a + i] + (S.Z[a + i + 1] - S.Z[a + i]) * w;
    if (under != null && z >= under && z <= h) return { t, v: (l - 1 + (z - under) / Math.max(1e-6, h - under)) / NLAY };
    under = h;
  }
  return best;
}

export class Thumb {
  /**
   * Pointer → where among the page edges it is: { dir, s } (which way what lies above it goes over, and to which spread
   * that opens the book), or null. shape: how the block lies (as it lay before some of it was lifted).
   */
  edgeAt(x, y, type = 'mouse', shape = this.model.shape) {
    const { Hp, leaves } = this.d;
    const ray = this.bookRay(x, y);
    let best = null;
    for (let sd = 0; sd < 2; sd++) {
      const there = sd ? this.s : leaves - this.s;
      if (there < 2) continue;
      const at = meet(shape.side[sd], sd ? -1 : 1, ray, Hp);
      if (!at || (best && best.t < at.t) || this.edgeWidth(shape.side[sd]) < WIDE[type === 'mouse' ? 'mouse' : 'touch']) continue;
      const dir = sd ? -1 : 1;
      best = { t: at.t, dir, s: this.s + dir * clamp(Math.round((1 - at.v) * there), 1, there) };
    }
    return best;
  }

  /** How wide a side's fore-edge is on the screen (px). */
  edgeWidth(S) {
    const { app } = this;
    const at = (l) => {
      const i = l * (NARC + 1) + NARC;
      _p.set(S.X[i], 0, S.Z[i]).applyMatrix4(this.model.group.matrixWorld).project(app.camera);
      return (_p.x * app.width) / 2;
    };
    return Math.abs(at(0) - at(NLAY));
  }

  /** The label beside the pointer: the pages it would open at. null: none. */
  tellEdge(at, x, y, type = 'mouse') {
    if (!at) return this.app.ui.showEdgeTip(null);
    const { left, right } = this.spreadPages(at.s);
    this.app.ui.showEdgeTip([left, right].filter(Boolean).map((n) => this.pageName(n)).join(' – '), x, y, type !== 'mouse');
  }

  /** Take the block that ends at (x, y) in hand. Returns its gesture, or null (a single leaf is taken as ever). */
  takeBlock(x, y, type, quiet) {
    if (!this.canTurn() || this.flights.length || this.riffle) return null;
    const at = this.edgeAt(x, y, type);
    if (!at || Math.abs(at.s - this.s) < 2) return null;
    this.app.clearPeek();
    this.hover.target = this.hover.amount = 0;
    this.liftBlock(at.s, x, y);
    this.app.sound.lift(at.dir, this.fan.T / this.d.tp);
    this.tellEdge(at, x, y, type);
    return { mode: 'block', quiet, type, out: x, pulled: false };
  }

  liftBlock(s, x, y, at = 0) {
    const dir = Math.sign(s - this.s);
    const R = this.d.Wp * 0.98;
    const bp = this.bookPoint(x, y);
    this.block(s, { at, goal: LIFT / Math.PI, v: { v: 0 }, R, offset: dir * R * Math.cos(LIFT) - (bp ? bp.x : dir * R), free: false });
  }

  /** The finger has moved: further out it goes deeper in among the leaves; back toward the spine, the block comes with it. */
  pullBlock(g, x, y) {
    const f = this.fan;
    if (!f || !f.hand || f.hand.free) return;
    if (!g.pulled) {
      const out = (x - g.out) * f.dir;
      if (out > 0) {
        g.out = x;
        const at = this.edgeAt(x, y, g.type, f.jump.a);
        if (at && at.dir === f.dir && at.s !== f.s1 && Math.abs(at.s - this.s) > 1) {
          const was = f.hand.at;
          this.stopBlock();
          this.liftBlock(at.s, x, y, was);
          this.tellEdge(at, x, y, g.type);
        }
        return;
      }
      if (out > -8) return;
      g.pulled = true;
    }
    this.tellEdge(null);
    const bp = this.bookPoint(x, y);
    if (!bp) return;
    const { hand } = f;
    const t = Math.acos(clamp((bp.x + hand.offset) / hand.R, -1, 1)) / Math.PI;
    hand.goal = f.dir > 0 ? t : 1 - t;
    this.app.invalidate();
  }

  /** Let go. tap: it was only touched; vx: how fast the finger leaves (px/s). */
  dropBlock({ tap = false, cancel = false, vx = 0 } = {}) {
    this.tellEdge(null);
    const f = this.fan;
    if (!f || !f.hand || f.hand.free) return;
    const { hand } = f;
    const flick = -vx * f.dir;
    const over = !cancel && (tap || ((hand.at > OVER || flick > 450) && flick > -450));
    hand.free = true;
    hand.goal = over ? 1 : 0;
    hand.v.v += clamp(flick / 2500, -1.5, 1.5);
    this.app.invalidate();
    if (!over) return;
    this.app.ui.restChrome();
    this.app.lighting.gust(f.dir, 1.15);
    this.app.sound.sweep(f.dir, f.T / this.d.tp, 0.5);
    // (your place is kept, to go back to)
    if (!this.finger && this.s > 0 && f.count >= FEW) this.finger = { s: this.s, side: this.side, spot: this.zoomed ? this.spot() : null };
    this.jumpLanded = this.finger ? f.s1 : null;
    this.syncFinger();
    this.lookTo(f.s1);
  }

  /** How far a block in the hand, or falling out of it, has come: as `tau` (Jump.pose). */
  handTau(f, dt) {
    const { hand } = f;
    const thick = f.T / this.d.tp;
    const lazy = (HEAVY.least + HEAVY.more * thick) * (hand.free ? 1.5 : 1);
    if (dt > 0) hand.at = clamp(smoothDamp(hand.at, hand.goal, hand.v, lazy, dt), 0, 1);
    if (Math.abs(hand.at - hand.goal) < 0.0006 && Math.abs(hand.v.v) < 0.02) {
      hand.at = hand.goal;
      hand.down = hand.free;
    }
    return Math.acos(1 - 2 * hand.at) / Math.PI;
  }

  /** Whatever is on its way in a block is down at once: where it was going, or on the side a hand holds it nearer to. */
  stopBlock(land = false) {
    const f = this.fan;
    if (!f) return;
    f.jump.stop();
    this.fan = null;
    this.tellEdge(null);
    if (land && (!f.hand || (f.hand.free ? f.hand.goal : f.hand.at) > 0.5)) this.s = f.s1;
  }
}

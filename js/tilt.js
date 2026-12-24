// The book tilts with the phone, or with a MacBook's lid: it lies still in the room while you look at it from another side,
// as through a window. Which way is down comes from the phone's motion sensors, or from how far the lid is open
// (hinge.js); how you usually have it is "level" (on a phone a double tap sets it).
// Turning round on the spot does nothing. Off unless it is asked for in the settings.
import * as THREE from 'three';
import { Hinge, hasHinge } from './hinge.js';

const DEG = Math.PI / 180;
const MOST = 16 * DEG; // the book never leans further than this
const MOST_LID = 24 * DEG; // … with a lid, which only leans it one way
const GAIN = 0.7; // how much of the phone's own tilt it takes on
const SOFT = 0.08; // s: the sensors' tremble is smoothed over this
const SOFT_LID = 0.16; // (the lid's angle comes in whole degrees)
const KEEN = 3.5; // at the ends of its sensitivity the book follows the lid this many times more, and sooner, or less
const STIR = 0.0008; // rad: less than this is no movement
const DAMP = 0.03; // keeps the lean calm where "up" hardly tells it
const WAIT = 1500; // ms: no word from the sensors by then: there are none
const KEY = 'folio-tilt';

const _axis = new THREE.Vector3();
const _d = new THREE.Quaternion();

export class Tilt {
  /** changed: called when the book has to be drawn again. */
  constructor(changed) {
    let kept = null;
    try {
      kept = JSON.parse(localStorage.getItem(KEY));
    } catch (err) {
      console.warn('tilt: what was set is lost', err);
    }
    const { on = false, level = null, inverted = false, keen = 0.5 } = kept || {};
    this.changed = changed;
    this.on = false;
    this.inverted = inverted; // it leans the other way (an option for the lid)
    this.keen = keen; // how readily it follows the lid, 0 … 1 (another)
    this.level = level ? new THREE.Vector3(...level) : null;
    this.up = null; // (null: nothing heard yet)
    this.now = new THREE.Vector3();
    this.drawn = new THREE.Vector3();
    this.hinge = hasHinge() ? new Hinge(this.lid) : null;
    if (on) this.resume();
  }

  /** Was on last time. An iPhone may want a touch before it lets the sensors be read again. */
  resume() {
    if (this.hinge) {
      this.hinge.open(false).then((ok) => (this.on = ok)).catch((err) => {
        console.warn('tilt: the lid cannot be read', err);
        this.hinge.close();
      });
      return;
    }
    this.listen();
    if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission)
      window.addEventListener('click', () => this.on && DeviceOrientationEvent.requestPermission().catch(() => {}), { once: true });
  }

  /** Turn it on (from a tap: an iPhone asks you then). Resolves to null, or to what is in the way. */
  async start() {
    if (!window.isSecureContext) return 'Tilt needs a secure (https) address';
    if (this.hinge) return this.startLid();
    if (typeof DeviceOrientationEvent === 'undefined') return 'No motion sensors here';
    if (DeviceOrientationEvent.requestPermission) {
      const said = await DeviceOrientationEvent.requestPermission().catch(() => 'denied');
      if (said !== 'granted') return 'Motion access was not allowed';
    }
    this.level = null; // (as you hold it now)
    this.listen();
    await new Promise((done) => {
      this.heard = done;
      setTimeout(done, WAIT);
    });
    if (this.up) {
      this.save();
      return null;
    }
    this.stop();
    return 'No motion sensors here';
  }

  /** The same with a lid (from a click: the browser shows its list of devices then). */
  async startLid() {
    this.level = this.up = null;
    try {
      if (!(await this.hinge.open(true))) return 'Pick the lid sensor in the list to use it';
    } catch (err) {
      console.warn('tilt: the lid cannot be read', err);
      this.hinge.close();
      return 'The lid sensor cannot be read here';
    }
    this.on = true;
    this.save();
    return null;
  }

  stop() {
    window.removeEventListener('deviceorientation', this.read);
    if (this.hinge) this.hinge.close();
    cancelAnimationFrame(this.easing);
    this.easing = 0;
    this.on = false;
    this.up = null;
    this.save();
    this.changed();
  }

  listen() {
    this.on = true;
    window.addEventListener('deviceorientation', this.read);
  }

  save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ on: this.on, level: this.level && this.level.toArray(), inverted: this.inverted, keen: this.keen }));
    } catch (err) {
      console.warn('tilt: set for this visit only', err);
    }
  }

  /** Lean the other way, or as the room would have it. */
  invert(on) {
    this.inverted = on;
    this.save();
    this.changed();
  }

  /** How readily it follows the lid: 0 a little and slowly … 1 a lot and at once. done: the slider has been let go. */
  setKeen(keen, done) {
    this.keen = keen;
    if (done) this.save();
    this.changed();
  }

  /** That as a factor: 1 in the middle. */
  get follows() {
    return this.hinge ? KEEN ** (2 * this.keen - 1) : 1;
  }

  /** The way it is held now is level. Returns false if that isn't known. */
  setLevel() {
    if (!this.up) return false;
    this.level = this.now.clone();
    this.up.copy(this.now);
    this.save();
    this.changed();
    return true;
  }

  read = (e) => {
    if (e.beta == null || e.gamma == null) return;
    // which way is up, in the screen's own frame (x right, y up, z towards you), however the screen is turned
    const b = e.beta * DEG;
    const g = e.gamma * DEG;
    const s = (screen.orientation?.angle ?? window.orientation ?? 0) * DEG;
    const x = -Math.cos(b) * Math.sin(g);
    const y = Math.sin(b);
    this.now.set(x * Math.cos(s) - y * Math.sin(s), x * Math.sin(s) + y * Math.cos(s), Math.cos(b) * Math.cos(g));
    const t = e.timeStamp / 1000;
    if (!this.up) {
      this.up = this.now.clone();
      if (!this.level) this.setLevel();
      if (this.heard) this.heard();
    } else this.up.lerp(this.now, 1 - Math.exp(-Math.max(0, t - this.t) / SOFT)).normalize();
    this.t = t;
    if (this.up.angleTo(this.drawn) < STIR) return;
    this.drawn.copy(this.up);
    this.changed();
  };

  /** The lid is open this far (degrees). */
  lid = (angle) => {
    const a = angle * DEG;
    this.now.set(0, Math.sin(a), -Math.cos(a)); // (as for a phone: "up" in the screen's own frame)
    if (!this.up) this.up = this.now.clone();
    if (!this.level) this.setLevel();
    if (!this.easing && this.up.angleTo(this.now) > STIR) this.easing = requestAnimationFrame((t) => this.ease(t, t));
  };

  /** Frame by frame to where the lid is now. */
  ease(t, was) {
    this.easing = 0;
    if (!this.up) return;
    this.up.lerp(this.now, 1 - Math.exp(-Math.min(0.1, (t - was) / 1000) * this.follows / SOFT_LID)).normalize();
    if (this.up.angleTo(this.now) > STIR) this.easing = requestAnimationFrame((next) => this.ease(next, t));
    else this.up.copy(this.now);
    this.changed();
  }

  /** Lean a pose { pos, quat } about `pivot` as the phone leans, `k` (0…1) of it. */
  lean(pose, pivot, k = 1) {
    if (!this.on || !this.up || !this.level || k <= 0) return;
    // What lies still in the room moves over the screen just as "up" does. Of all the turns that take "up" from level to
    // where it is now, the one that only leans the page, and doesn't turn its lines askew: about x and y alone. (Held
    // upright, turning the phone about y can't be told from "up": then the book leans about x only.)
    const L = this.level;
    _axis.crossVectors(L, this.up);
    if (_axis.lengthSq() < 1e-10) return;
    _axis.setLength(L.angleTo(this.up)).cross(L);
    const xx = L.y * L.y + L.z * L.z + DAMP;
    const yy = L.x * L.x + L.z * L.z + DAMP;
    const xy = -L.x * L.y;
    const px = L.y * _axis.z - L.z * _axis.y;
    const py = L.z * _axis.x - L.x * _axis.z;
    const det = xx * yy - xy * xy;
    _axis.set((px * yy - py * xy) / det, (py * xx - px * xy) / det, 0);
    const a = _axis.length();
    const most = this.hinge ? MOST_LID : MOST;
    _d.setFromAxisAngle(_axis.normalize(), most * Math.tanh((GAIN * this.follows * a) / most) * (this.inverted ? -k : k));
    pose.pos.sub(pivot).applyQuaternion(_d).add(pivot);
    pose.quat.premultiply(_d);
  }
}

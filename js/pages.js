// The pages' images: rendered by pdf.js finer than the screen shows them (finer still when zoomed in), put on the leaves,
// a few spreads kept either side of your place. A scan whose pages take long to unpack gets a second worker, the pages
// ahead are got ready while you read, and what is done is kept (pagestore.js). Mixed into Reader (reader.js).
import { canvasTexture } from './textures.js';
import { clamp } from './anim.js';
import { canvasToBlob, innerMargin, innerOf, marginTone, openPdf, renderPageToCanvas, renderQueue, TONE_V, toneOf } from './pdfdoc.js';
import { firstInside, onRight } from './leaves.js';
import * as pagestore from './pagestore.js';
import * as store from './store.js';

const HEAVY = 330; // a page that takes longer than this (ms) is worth keeping
const FINER = 1.6; // a page's image against its size on the screen
const AHEAD = 4; // spreads got ready beyond the neighbours of the open one
const FOOT = 0.957; // how far down a page its number stands (its middle)

/** Is the paper bare there (a box round x, y, all 0 … 1 of the page)? → how light it is (0 … 255), or null. */
function bare(canvas, x, y) {
  const c = document.createElement('canvas');
  c.width = 40;
  c.height = 14;
  const g = c.getContext('2d', { willReadFrequently: true });
  const w = 0.09 * canvas.width;
  const h = 0.026 * canvas.height;
  g.drawImage(canvas, x * canvas.width - w / 2, y * canvas.height - h / 2, w, h, 0, 0, c.width, c.height);
  const { data } = g.getImageData(0, 0, c.width, c.height);
  let lo = 255;
  let hi = 0;
  for (let i = 0; i < data.length; i += 4) {
    const v = 0.3 * data[i] + 0.59 * data[i + 1] + 0.11 * data[i + 2];
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return hi - lo < 28 ? (lo + hi) / 2 : null;
}

export class Pages {
  assignLeafTextures(leaf) {
    const [front, back] = this.sidesOf(leaf.k);
    const pic = (n) => (n ? this.pageTexture(n) : this.blankPaper);
    const ink = (n) => (n ? this.ink.texture(n) : null);
    leaf.setPages(pic(front), pic(back), ink(front), ink(back));
    this.ageLeaf(leaf);
  }


  /** What a page says about its book, if that isn't known yet (samplePages, in the background, usually saw to it). */
  samplePage(canvas, n) {
    this.sampleScanTone(canvas, n);
    if (this.meta.inner != null || !this.innerSamples || n < Math.min(9, this.d.pages / 8) || this.innerSamples.some(([p]) => p === n)) return;
    try {
      this.innerSamples.push([n, innerMargin(canvas, onRight(this.d.from, n))]);
    } catch {
      return;
    }
    const of = (odd) => this.innerSamples.filter(([p]) => p % 2 === odd).length;
    if (of(0) < 2 || of(1) < 2) return;
    this.meta.inner = innerOf(this.innerSamples);
    store.putBook(this.meta).catch(() => {});
    this.app.invalidate(); // (its fold eases to that: Reader.dive)
  }


  /**
   * A scan shows its own paper: measure it on the first few pages (the margins' colour, not the ink or a dark
   * scanner border) so the paper isn't tinted and toned twice. Stored with the book; white pages count too.
   */
  sampleScanTone(canvas, n) {
    if ((this.meta.pageTone && this.meta.toneV >= TONE_V) || n < Math.min(9, this.d.pages / 8) || !this.scanSamples || this.scanSamples.length >= 3) return;
    try {
      const t = marginTone(canvas);
      if (t) this.scanSamples.push(t);
    } catch {
      return;
    }
    if (this.scanSamples.length < 3) return;
    this.meta.pageTone = toneOf(this.scanSamples);
    this.meta.toneV = TONE_V;
    store.putBook(this.meta).catch(() => {});
    this.applyPaper();
  }


  refreshLeafTexturesFor(page) {
    const leaf = this.leafOf.get(this.leafWith(page));
    if (leaf) this.assignLeafTextures(leaf);
  }


  refreshAllLeafTextures() {
    if (!this.active) return;
    for (const leaf of this.leafOf.values()) this.assignLeafTextures(leaf);
    this.app.invalidate();
  }


  onInkChanged(page) {
    this.refreshLeafTexturesFor(page);
    this.syncNotes();
    this.app.invalidate();
  }


  // =============================================================== page textures
  computeTexHeight() {
    const app = this.app;
    const isTouch = app.isTouch;
    const max = Math.min(app.renderer.capabilities.maxTextureSize, isTouch ? 3072 : 4096);
    // how high a page stands on the screen, in its pixels; an image made just that size would be blurred once more as it
    // is laid on the tilted page, so it is made finer
    const fit = this.readFit();
    const onScreen = ((this.d.Hp * fit.scale) / (2 * Math.tan((app.camera.fov * Math.PI) / 360) * fit.dist)) * app.height * app.renderer.getPixelRatio();
    // (a page alone fills the screen: finer than this it needn't be, and the images are large)
    this.texH = Math.round(clamp(this.alone ? Math.max(onScreen * FINER, onScreen * this.alone * 1.25) : onScreen * FINER, 1600, max));
    this.texMax = max;
  }


  pageTexture(n) {
    const rec = this.pages.get(n);
    if (rec && rec.tex) return rec.tex;
    this.requestPage(n, 3, this.quickHeight);
    return this.placeholder;
  }


  /** Page n's small picture (thumbs.js), if there is one, until a better one is there. */
  async thumbFirst(n) {
    const { visit } = this;
    if (this.pages.has(n)) return;
    const url = (await this.thumbsOf()).get(n);
    if (!url || this.visit !== visit) return;
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch {
      return;
    }
    const rec = this.pages.get(n);
    if (this.visit !== visit || !this.riffle || (rec && rec.tex)) return;
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    this.showPage(n, c, c.height);
  }

  /** Pages waiting to be drawn that aren't wanted any more, by the leaf they are on. */
  dropQueued(gone) {
    renderQueue.cancelWhere((j) => j.page && (j.ahead || gone(this.leafWith(j.page))));
  }

  /** Have page n's image ready, at least this high; one kept from another time comes at once. */
  requestPage(n, priority = 2, height = this.texH) {
    if (n < firstInside(this.d.from) || n > this.d.pages) return;
    const kept = this.kept && this.kept.get(n);
    if (!this.doc && !kept) return;
    let rec = this.pages.get(n);
    if (!rec) {
      rec = { tex: null, h: 0, pending: 0 };
      this.pages.set(n, rec);
    }
    const enough = height * 0.92;
    if (rec.h >= enough || rec.pending >= enough) return;
    const { visit } = this;
    if (kept && !rec.tex && !rec.fetched) {
      rec.fetched = true;
      rec.pending = kept;
      this.keptPage(n, kept).then((canvas) => {
        if (this.visit !== visit || this.pages.get(n) !== rec) return;
        rec.pending = 0;
        if (canvas) this.showPage(n, canvas, kept);
        else this.kept.delete(n);
        this.requestPage(n, priority, height); // (sharper, if need be)
      });
      return;
    }
    if (!this.doc) return;
    rec.pending = height;
    this.renderPage(n, priority, height)
      .then((canvas) => {
        if (this.visit === visit) this.showPage(n, canvas, height);
      })
      .catch(() => {
        if (rec.pending === height) rec.pending = 0; // (a finer one may have been asked for since)
      });
  }

  /** A page's image is there: onto its leaf. */
  showPage(n, canvas, height) {
    let rec = this.pages.get(n);
    if (!rec) this.pages.set(n, (rec = { tex: null, h: 0, pending: 0 }));
    this.samplePage(canvas, n);
    this.keepThumb(n, canvas);
    if (rec.pending === height) rec.pending = 0;
    if (rec.tex && rec.h >= height) {
      canvas.width = canvas.height = 1; // (zoomed in meanwhile: the finer one was done first, and stays)
      return;
    }
    rec.number = this.printNumber(n, canvas); // (after its small picture was taken, and never in what is kept: it may change)
    const tex = canvasTexture(canvas, { aniso: this.app.maxAniso });
    tex.onUpdate = () => {
      // the pixels live on the GPU now — free the canvas memory (matters on iPad)
      canvas.width = 1;
      canvas.height = 1;
      tex.onUpdate = null;
    };
    if (rec.tex) rec.tex.dispose();
    rec.tex = tex;
    rec.h = height;
    this.refreshLeafTexturesFor(n);
    this.evictPages();
    this.app.invalidate();
  }

  /** Put page n's number at its foot, in the middle or else the outer corner, if it has none (words.js numberFor). → it, or ''. */
  printNumber(n, canvas) {
    const name = this.numberFor(n);
    if (!name) return '';
    let spot = this.numberSpots.get(n);
    if (spot === undefined) {
      spot = null;
      for (const x of [0.5, onRight(this.d.from, n) ? 0.91 : 0.09]) {
        const light = bare(canvas, x, FOOT);
        if (light == null) continue;
        spot = { x, ink: light > 110 ? 'rgba(28,24,20,.86)' : 'rgba(255,250,240,.86)' };
        break;
      }
      this.numberSpots.set(n, spot);
    }
    if (!spot) return name; // (no room: the page stays as it is)
    const g = canvas.getContext('2d');
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.font = `${(0.0145 * canvas.height).toFixed(1)}px 'Folio Serif', serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = spot.ink;
    g.fillText(name, spot.x * canvas.width, FOOT * canvas.height);
    g.restore();
    return name;
  }

  /** What the pages are called is known now, or has changed: those that show another number are drawn again. */
  freshNumbers() {
    if (!this.active || !this.doc) return;
    for (const [n, rec] of this.pages) {
      if (!rec.tex || rec.number === this.numberFor(n)) continue;
      const { h } = rec;
      rec.h = 0; // (the old one stays till the new one is there)
      this.requestPage(n, 2, h);
    }
  }

  /** Render a page through the queue; one that took long is kept for another time. */
  renderPage(n, priority, height, ahead = false) {
    const { visit, meta } = this;
    const aspect = this.d.Wp / this.d.Hp;
    return renderQueue.push({
      key: `${meta.id}:${n}:${height}`,
      page: n,
      priority,
      ahead,
      run: async (lane) => {
        if (this.visit !== visit || !this.doc) throw new Error('stale');
        const t = performance.now();
        const canvas = await renderPageToCanvas(this.docs[lane] || this.doc, n, Math.round(height * aspect), height);
        if (this.visit !== visit) throw new Error('stale');
        const took = performance.now() - t;
        if (took > HEAVY && height <= this.texH && this.kept) {
          this.heavy = true;
          this.moreHands();
          const blob = canvasToBlob(canvas, 'image/jpeg', 0.93); // (as the canvas is now: it may be let go of right after)
          blob.then((b) => b && pagestore.put(meta.id, n, height, b)).then((ok) => ok && this.visit === visit && this.kept.set(n, height));
        }
        return canvas;
      },
    });
  }

  async keptPage(n, height) {
    const blob = await pagestore.get(this.meta.id, n, height);
    if (!blob) return null;
    try {
      const img = await createImageBitmap(blob);
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      c.getContext('2d').drawImage(img, 0, 0);
      img.close && img.close();
      return c;
    } catch {
      return null;
    }
  }

  /**
   * Unpacking a big scan's page keeps one worker busy for a second or more: a second worker does the page beside it. It
   * needs the file in memory once more, so not for the very large ones.
   */
  async moreHands() {
    if (this.docs.length > 1 || this.hiring || this.meta.size > 150e6 || (navigator.hardwareConcurrency || 4) < 4) return;
    this.hiring = true;
    const { visit } = this;
    try {
      const blob = await store.getFile(this.meta.id);
      const doc = await openPdf(await blob.arrayBuffer());
      if (this.visit !== visit) return doc.destroy();
      this.docs.push(doc);
      renderQueue.lanes = 2;
      renderQueue.pump();
    } catch {
    } finally {
      this.hiring = false;
    }
  }

  /** While you read a heavy scan, the pages to come are got ready one by one, and kept. */
  readAhead() {
    if (!this.active || !this.doc || !this.heavy || this.phase !== 'reading' || document.hidden) return;
    const { visit } = this;
    const want = [];
    const l = 2 * this.s + this.d.from - 1; // (the left-hand page)
    for (let i = 2; i <= AHEAD; i++) want.push(l + 2 * i, l + 2 * i + 1);
    want.push(l - 4, l - 3);
    want.forEach((n, i) => {
      if (n < firstInside(this.d.from) || n > this.d.pages || this.kept.has(n) || this.pages.has(n)) return;
      this.renderPage(n, 10 + i, this.texH, true)
        .then((canvas) => {
          const rec = this.pages.get(n);
          if (this.visit === visit && rec && rec.pending) return; // (it's wanted by now: its own request takes it)
          this.samplePage(canvas, n);
          setTimeout(() => (canvas.width = canvas.height = 1), 1500); // (once it has been put away)
        })
        .catch(() => {});
    });
  }


  prefetchSpread(s, priority = 1) {
    const l = 2 * s + this.d.from - 1;
    const r = l + 1;
    // the place you are at comes first: what was meant for later, or for pages already leafed past, can go
    renderQueue.cancelWhere((j) => j.ahead || j.page < l - 4 || j.page > r + 4);
    clearTimeout(this._ahead);
    this._ahead = setTimeout(() => this.readAhead(), 1800);
    this.ageAhead();
    this.requestPage(r, priority);
    this.requestPage(l, priority);
    // neighbours (what the next turn reveals)
    this.requestPage(r + 2, priority + 2);
    this.requestPage(r + 1, priority + 2);
    this.requestPage(l - 1, priority + 3);
    this.requestPage(l - 2, priority + 3);
    if (this.search) this.markFinds();
    this.readyWords();
  }


  evictPages() {
    // ink layers (two page-sized canvases each) only for the pages on the leaves in use
    if (this.ink) {
      const keep = new Set();
      for (const k of this.leafOf.keys()) for (const n of this.sidesOf(k)) keep.add(n);
      this.ink.evict(keep);
    }
    if (this.riffle) {
      for (const [n, rec] of this.pages)
        if (rec.tex && !this.leafOf.has(this.leafWith(n)) && !this.riffleNeeds(this.leafWith(n))) {
          rec.tex.dispose();
          this.pages.delete(n);
        }
      return;
    }
    // page images kept: this spread and two either side (each ≈ 18 MB on the GPU at an iPad's resolution)
    const two = this.texH < 2700; // (one of the larger ones: that many more bytes)
    if (this.pages.size <= (two ? 10 : 7)) return;
    const l = 2 * this.s + this.d.from - 1;
    const lo = l - (two ? 4 : 2);
    const hi = l + (two ? 5 : 3);
    for (const [n, rec] of this.pages) {
      if ((n < lo || n > hi) && rec.tex) {
        let inUse = false;
        if (this.leafOf.has(this.leafWith(n))) inUse = true;
        if (!inUse) {
          rec.tex.dispose();
          this.pages.delete(n);
        }
      }
    }
  }


  onZoomSettled() {
    if (!this.doc) return;
    const glass = this.app.magnifier.enabled ? 1.9 : 1;
    const near = (this.zoom / (this.alone || 1)) * glass;
    const want = Math.round(clamp(this.texH * Math.max(1, near * 0.95), 0, this.texMax));
    const l = 2 * this.s + this.d.from - 1;
    this.ink.sharpen(this.zoom * glass > 1.25 ? [l, l + 1] : []);
    if (want > this.texH * 1.1) {
      this.requestPage(l, 0, want);
      this.requestPage(l + 1, 0, want);
    }
  }

}

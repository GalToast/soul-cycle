/**
 * FRAGMENT CONSTELLATION
 *
 * WHY THIS EXISTS
 *
 * Fragments are the whole point of Soul Cycle: what one life leaves behind and the
 * next one inherits. `showFragments()` renders a newly-gained fragment as a `+value`
// element that fades after 2 s, and that is the only feedback about the carry-over
// mechanic. The soul's accumulated fragments live in `#fragment-pool` as a LIST, so
// the thing the game is about - continuity accumulating across many lives - is
// something the player reads about rather than sees.
 *
 * This draws the pool as a constellation: one point per fragment, positioned
 * deterministically from its id, sized by `strength`, tinted by `type`. Anchors get
 * a ring, because they are the fragments that have become structural. When a new
// fragment lands, it FLARES and the whole field brightens briefly - so accumulation
 * is a thing that visibly happens rather than a number that increments.
 *
 * CONSTRAINTS
 *
 *   - Canvas, no assets, no build step. Static GitHub Pages site, same as scenes.js.
 *   - Deterministic positions. A fragment must sit in the same place every time it is
 *     drawn, across reloads and devices; a constellation that reshuffled would read as
 *     a bug, and would make "the same anchor is still there" unobservable.
 *   - Cheap. Painted on change, plus a short flare animation on new fragments. Not a
 *     per-frame render of the whole field.
 *   - Canvas has no DOM semantics, so the element carries a text alternative
 *     describing the state, as #lifearc-canvas does.
 *
 * The fragment shape is the one main.js already produces:
 *   { id, type, value, strength, origin, isAnchor, cascadeTags }
// and nothing here mutates it.
 */

// ---------------------------------------------------------------------------
// Seeded RNG (mulberry32), same approach as scenes.js: stable across browsers,
// unlike Math.random which would reshuffle on every draw.
// ---------------------------------------------------------------------------

function hashSeed(str) {
  let h = 1779033703 ^ String(str).length;
  for (let i = 0; i < String(str).length; i++) {
    h = Math.imul(h ^ String(str).charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

// Fragment type -> palette entry. Types come from main.js createFragment callers:
// fear, tone, and whatever the other extractors pass. Unknown types fall back to dim
// rather than inventing a colour.
const TYPE_TINT = {
  fear: 'health',
  tone: 'copper',
  anchor: 'gold',
  memory: 'souls',
  whisper: 'cyan',
  wonder: 'gold',
};

const FALLBACK_TOKENS = {
  bg: '#0a0a0f',
  dim: '#9a9a9a',
  gold: '#d4af37',
  copper: '#b87333',
  cyan: '#00b4d8',
  health: '#c0392b',
  souls: '#9b59b6',
};

const TOKEN_MAP = {
  '--color-bg': 'bg',
  '--color-text-dim': 'dim',
  '--color-accent-gold': 'gold',
  '--color-accent-copper': 'copper',
  '--color-accent-cyan': 'cyan',
  '--color-health': 'health',
  '--color-souls': 'souls',
};

export function resolvePalette(doc = document) {
  const rootStyle = doc?.documentElement
    ? doc.defaultView.getComputedStyle(doc.documentElement)
    : null;
  const out = { ...FALLBACK_TOKENS };
  if (!rootStyle) return out;
  for (const [token, key] of Object.entries(TOKEN_MAP)) {
    const v = rootStyle.getPropertyValue(token).trim();
    if (v) out[key] = v;
  }
  return out;
}

export function hexToRgba(hex, alpha) {
  if (typeof hex !== 'string' || hex[0] !== '#' || (hex.length !== 7 && hex.length !== 4)) return hex;
  let h = hex.slice(1);
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

// ---------------------------------------------------------------------------
// Geometry — pure, so it can be asserted without a canvas.
// ---------------------------------------------------------------------------

/**
 * A fragment's position, in [0,1] space, derived only from its id.
 *
 * Uses a golden-angle spiral rather than pure random scatter: random points clump
 * and leave bald patches, which reads as "some fragments failed to render". The
// spiral spreads points evenly while staying deterministic per index.
 *  * `index` is the fragment's position in the soul's array, so the field grows
 *   outward as lives accumulate instead of reshuffling behind new arrivals.
 */
export function fragmentPosition(index, total) {
  const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
  // Spread over an ellipse wider than tall, matching the pool element's aspect.
  const t = (index + 0.5) / Math.max(1, total);
  const r = Math.sqrt(t) * 0.92;
  const theta = index * GOLDEN_ANGLE;
  return {
    x: 0.5 + Math.cos(theta) * r * 0.5,
    y: 0.5 + Math.sin(theta) * r * 0.42,
  };
}

/** Radius in px for a fragment. Strength is 0..1 from main.js. */
export function fragmentRadius(strength, isAnchor) {
  const s = Math.max(0, Math.min(1, Number(strength) || 0));
  const base = 1.4 + s * 2.6;
  // Anchors are drawn larger: they are the fragments that became structural.
  return isAnchor ? base * 1.5 : base;
}

// ---------------------------------------------------------------------------
// The component
// ---------------------------------------------------------------------------

export class FragmentConstellation {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} opts
   * @param {() => object} opts.getState  Returns the live game state (for soul.fragments).
   */
  constructor(canvas, { getState } = {}) {
    if (!canvas) throw new Error('FragmentConstellation: a canvas is required');
    if (typeof getState !== 'function') throw new Error('FragmentConstellation: getState is required');

    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.getState = getState;
    this.palette = resolvePalette();
    this.reducedMotion = typeof matchMedia === 'function'
      && matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.lastIds = new Set();
    this.newIds = new Set();      // flaring this frame
    this.flareAt = 0;             // when the current flare started
    this.rafId = null;

    this._resizeObserver = null;
    if (typeof ResizeObserver === 'function') {
      this._resizeObserver = new ResizeObserver(() => this.resize());
      this._resizeObserver.observe(canvas);
    }
    this.resize();
  }

  resize() {
    const dpr = (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1;
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width || this.canvas.clientWidth || 320));
    const h = Math.max(1, Math.round(rect.height || this.canvas.clientHeight || 120));
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    this.cssW = w;
    this.cssH = h;
    this.dpr = dpr;
    this.requestRender();
  }

  /** Push a render. Capped to ~30fps: the flare is 900 ms and 60fps buys nothing. */
  requestRender() {
    if (this.rafId !== null) return;
    if (typeof requestAnimationFrame !== 'function') { this.render(); return; }
    this.rafId = requestAnimationFrame((t) => {
      this.rafId = null;
      if (t - (this.lastFrameAt || 0) < 33) { this.requestRender(); return; }
      this.lastFrameAt = t;
      this.render();
    });
  }

  /**
   * Reconcile against the soul's fragments. Anything not seen before flares.
   * Called on change (a life ended, the soul loaded), not per frame.
   */
  sync() {
    const state = this.getState() || {};
    const fragments = state.soul?.fragments || [];
    const nowIds = new Set(fragments.map((f) => f?.id).filter(Boolean));

    if (this.lastIds.size) {
      for (const id of nowIds) {
        if (!this.lastIds.has(id)) this.newIds.add(id);
      }
      if (this.newIds.size) {
        this.flareAt = (typeof performance !== 'undefined' ? performance.now() : Date.now());
      }
    }
    this.lastIds = nowIds;
    this.requestRender();
    // Keep animating only while a flare is in flight.
    if (this.newIds.size) this.scheduleFlareEnd();
  }

  scheduleFlareEnd() {
    if (this._flareTimer) return;
    this._flareTimer = setTimeout(() => {
      this._flareTimer = null;
      this.newIds.clear();
      this.requestRender();
    }, 900);
  }

  render() {
    const ctx = this.ctx;
    if (!ctx) return;
    const state = this.getState() || {};
    const fragments = state.soul?.fragments || [];
    const p = this.palette;
    const dpr = this.dpr || 1;
    const w = this.cssW || 320;
    const h = this.cssH || 120;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (!fragments.length) {
      // Empty state as an invitation, not a blank: the pool exists and is waiting.
      ctx.font = '10px ui-monospace, monospace';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillStyle = hexToRgba(p.dim, 0.55);
      ctx.fillText('no fragments yet \u2014 live a life', w / 2, h / 2);
      this.announce(0, 0);
      return;
    }

    const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const flareT = this.newIds.size ? Math.min(1, (now - this.flareAt) / 900) : 1;
    // The whole field brightens briefly when something lands: accumulation should
    // register as an event, not a silent increment.
    const fieldBoost = this.newIds.size ? (1 - flareT) * 0.25 : 0;

    const total = fragments.length;
    let anchors = 0;
    for (let i = 0; i < total; i++) {
      const frag = fragments[i];
      const pos = fragmentPosition(i, total);
      const x = pos.x * w;
      const y = pos.y * h;
      const isAnchor = Boolean(frag.isAnchor);
      if (isAnchor) anchors += 1;

      const tintKey = isAnchor ? 'gold' : (TYPE_TINT[frag.type] || 'dim');
      const tint = p[tintKey] || p.dim;
      const r = fragmentRadius(frag.strength, isAnchor);
      const isNew = frag.id && this.newIds.has(frag.id);

      // New fragments flare: an expanding ring that fades as it goes.
      if (isNew && !this.reducedMotion) {
        const ring = r + (1 - flareT) * 14;
        ctx.beginPath();
        ctx.arc(x, y, ring, 0, Math.PI * 2);
        ctx.strokeStyle = hexToRgba(tint, (1 - flareT) * 0.8);
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(x, y, isNew ? r * (1 + (1 - flareT) * 0.6) : r, 0, Math.PI * 2);
      ctx.fillStyle = hexToRgba(tint, Math.min(1, 0.42 + (frag.strength || 0) * 0.5 + fieldBoost));
      ctx.fill();

      // Anchors get a ring: shape carries the distinction, not colour alone.
      if (isAnchor) {
        ctx.beginPath();
        ctx.arc(x, y, r + 2.2, 0, Math.PI * 2);
        ctx.strokeStyle = hexToRgba(p.gold, 0.75);
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    this.announce(total, anchors);
    if (this.newIds.size && !this.reducedMotion) this.requestRender();
  }

  /**
   * Text alternative. Canvas has no DOM semantics; a chart only sighted players get
   * to read is not accessible. Kept as a data attribute so a test can assert it and
   * so it does not fight the visible layout.
   */
  announce(total, anchors) {
    const typeCounts = {};
    for (const f of (this.getState()?.soul?.fragments || [])) {
      if (f?.type) typeCounts[f.type] = (typeCounts[f.type] || 0) + 1;
    }
    const breakdown = Object.entries(typeCounts).map(([k, v]) => `${v} ${k}`).join(', ');
    const label = total === 0
      ? 'Fragment pool: empty. No lives lived yet.'
      : `Fragment pool: ${total} fragment${total === 1 ? '' : 's'} carried across lives` +
        (anchors ? `, ${anchors} of them anchors` : '') +
        (breakdown ? ` (${breakdown})` : '') + '.';
    if (this.canvas.dataset.fragmentLabel !== label) {
      this.canvas.dataset.fragmentLabel = label;
      this.canvas.setAttribute('aria-label', label);
    }
  }

  destroy() {
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
    if (this._flareTimer) clearTimeout(this._flareTimer);
    this.rafId = null;
    this._resizeObserver?.disconnect();
  }
}

export default FragmentConstellation;
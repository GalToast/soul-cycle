/**
 * LIFE ARC SPINE — the visual spine of a life.
 *
 * WHY THIS EXISTS
 *
 * Soul Cycle's subject is continuity across many short lives. Before this, the
 * player never SAW a life: `#life-viewport` was entirely typographic (idle
 * message, phase indicator, event title, event prose), and the only canvas in
 * the game was the mortality risk dial. The systems underneath were strong and
 * invisible.
 *
 * This draws the life as a single horizontal spine:
 *
 *   - X axis is AGE, birth at the left edge, death at the right.
 *   - The line's HEIGHT is the mortality rate at that age, so the J-curve is
 *     not a separate chart you look at — it IS the shape of the life. Mid-life
 *     sags into safety; infancy and old age rise into risk. That is the game's
 *     actual mathematical model, rendered as the thing you watch.
 *   - A "you are here" marker travels the spine as `state.currentAge` advances.
 *   - Events erupt as marks ON the line at the age they happened, sized by
 *     weight and coloured by category, so a life accumulates a visible history
 *     instead of a list of paragraphs.
 *   - Fragments carried from past lives sit beneath as faint echoes, so the
 *     continuity the game is about is something seen accumulating.
 *
 * DESIGN CONSTRAINTS (all deliberate)
 *
 *   - 2D canvas, no assets, no build step. This repo is a static GitHub Pages
 *     site with no bundler; adding three.js or an asset pipeline to draw a
 *     line would be a bad trade and would fight the "compact systems-design
 *     experiment" identity.
 *   - Reads the CSS custom properties that already exist in css/main.css, so it
//     inherits the palette rather than hardcoding a second one.
 *   - Honours prefers-reduced-motion: the marker still moves (position is
 *     information) but the pulse and shimmer are dropped.
 *   - Pure read of `state` and the exported mortality table. It never mutates
 *     game state, so it cannot change the simulation it is depicting.
 *
 * The mortality curve is read from game.js/main.js at render time rather than
 * duplicated here, because a second copy of the J-curve would be a lie waiting
// to happen: retune the curve and the picture would still show the old shape.
 */

// ---------------------------------------------------------------------------
// Palette — resolved from the CSS tokens so there is one source of truth.
// ---------------------------------------------------------------------------

const FALLBACK_TOKENS = {
  bg: '#0a0a0f',
  text: '#e8e6e3',
  dim: '#9a9a9a',
  gold: '#d4af37',
  copper: '#b87333',
  cyan: '#00b4d8',
  health: '#c0392b',
  souls: '#9b59b6',
};

// CSS variable name -> fallback key. Kept as a map so a renamed token is a
// one-line change here rather than a hunt through the draw code.
const TOKEN_MAP = {
  '--color-bg': 'bg',
  '--color-text': 'text',
  '--color-text-dim': 'dim',
  '--color-accent-gold': 'gold',
  '--color-accent-copper': 'copper',
  '--color-accent-cyan': 'cyan',
  '--color-health': 'health',
  '--color-souls': 'souls',
};

// Event category -> which palette entry tints its mark. Categories come from
// the event pools (`category: 'violence' | 'body' | 'relationship' | ...`).
// Unmapped categories fall back to dim rather than inventing a colour.
const CATEGORY_TINT = {
  violence: 'health',
  body: 'health',
  circumstance: 'copper',
  relationship: 'souls',
  mystery: 'cyan',
  achievement: 'gold',
  anchor: 'gold',
  whisper: 'cyan',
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

// ---------------------------------------------------------------------------
// Geometry — pure, so the layout can be tested without a canvas.
// ---------------------------------------------------------------------------

/**
 * The spine's vertical profile: mortality rate at age -> normalised [0,1]
 * height, where 1 is the tallest the curve ever gets.
 *
 * Uses a LOG scale on the rate. The raw J-curve spans 0.11 -> 80 per 1000,
 * which is ~725x; linearly, every age below ~60 would be indistinguishable
 * from the baseline. Log keeps the shape legible while preserving the fact that
 * old age is dramatically riskier.
 */
export function buildProfile(mortalityCurve, { maxAge = 100, logScale = true } = {}) {
  const rates = mortalityCurve.map((b) => b.rate).filter((r) => r > 0);
  const maxRate = rates.length ? Math.max(...rates) : 1;
  const minRate = rates.length ? Math.min(...rates) : 0.01;

  const rateAt = (age) => {
    const bucket = mortalityCurve.find((b) => age >= b.minAge && age <= b.maxAge);
    return bucket ? bucket.rate : mortalityCurve[mortalityCurve.length - 1].rate;
  };

  const norm = (rate) => {
    if (!logScale) return rate / maxRate;
    const lo = Math.log10(Math.max(minRate, 0.001));
    const hi = Math.log10(Math.max(maxRate, minRate + 0.001));
    if (hi === lo) return 0;
    return (Math.log10(Math.max(rate, 0.001)) - lo) / (hi - lo);
  };

  const samples = [];
  const steps = 200;
  for (let i = 0; i <= steps; i++) {
    const age = (i / steps) * maxAge;
    samples.push({ age, rate: rateAt(age), h: norm(rateAt(age)) });
  }
  return { samples, rateAt, norm, maxAge };
}

/**
 * Map an age to an x pixel. `horizon` is the age the spine's right edge
 * represents: the greater of the current age and a nominal lifespan, so the
 * line does not rescale on every tick (a rescaling axis would make the marker
 * appear stationary while the world slides underneath it).
 */
export function ageToX(age, horizon, box) {
  const t = Math.max(0, Math.min(1, horizon > 0 ? age / horizon : 0));
  return box.left + t * box.width;
}

// ---------------------------------------------------------------------------
// The component
// ---------------------------------------------------------------------------

export class LifeArc {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} opts
   * @param {(curve: any[]) => any[]} opts.getMortalityCurve
   *        Returns the mortality buckets. Injected rather than imported so this
   *        module has no dependency on main.js (which would be circular: main
   *        wires the arc).
   * @param {() => object} opts.getState  Returns the live game state.
   */
  constructor(canvas, { getMortalityCurve, getState } = {}) {
    if (!canvas) throw new Error('LifeArc: a canvas is required');
    if (typeof getMortalityCurve !== 'function') throw new Error('LifeArc: getMortalityCurve is required');
    if (typeof getState !== 'function') throw new Error('LifeArc: getState is required');

    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.getMortalityCurve = getMortalityCurve;
    this.getState = getState;

    this.palette = resolvePalette();
    this.reducedMotion = typeof matchMedia === 'function'
      && matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.horizon = 100;      // right edge of the spine, in years
    this.drawnEvents = 0;    // how many event marks we have already drawn
    this.rafId = null;
    this.lastFrameAt = 0;

    // Re-resolve the palette if the document's tokens change (theme swap).
    this._onThemeChange = () => { this.palette = resolvePalette(); this.requestRender(); };
    if (typeof MutationObserver === 'function') {
      this._observer = new MutationObserver(this._onThemeChange);
      this._observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    }

    this._resizeObserver = null;
    if (typeof ResizeObserver === 'function') {
      this._resizeObserver = new ResizeObserver(() => this.resize());
      this._resizeObserver.observe(canvas);
    }
    this.resize();
  }

  /** Size the backing store to the element's box, at device pixel ratio. */
  resize() {
    const dpr = (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1;
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round((rect.width || this.canvas.clientWidth || 640)));
    const h = Math.max(1, Math.round((rect.height || this.canvas.clientHeight || 120)));
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    this.cssW = w;
    this.cssH = h;
    this.dpr = dpr;
    this.requestRender();
  }

  box() {
    const w = this.cssW || 640;
    const h = this.cssH || 120;
    // Leave room for the baseline and for marks that sit above the curve.
    return { left: 10, top: 14, width: Math.max(1, w - 20), height: Math.max(1, h - 26) };
  }

  /** The age the spine's right edge currently represents. */
  resolveHorizon(state) {
    const age = state?.currentAge || 0;
    // A nominal lifespan, then never shrink: once a life passes it the axis
    // grows, but it does not contract again mid-life.
    const nominal = 90;
    if (age + 5 > this.horizon) this.horizon = Math.ceil((age + 5) / 10) * 10;
    return Math.max(this.horizon, nominal);
  }

  requestRender() {
    if (this.rafId !== null) return;
    if (typeof requestAnimationFrame !== 'function') { this.render(); return; }
    this.rafId = requestAnimationFrame((t) => {
      this.rafId = null;
      // Cap to ~30fps. The marker moves at tick speed (years per tick), so
      // 60fps buys nothing and costs battery on mobile.
      if (t - this.lastFrameAt < 33) { this.requestRender(); return; }
      this.lastFrameAt = t;
      this.render();
    });
  }

  /** Announce a new life: drop the accumulated marks and re-centre the axis. */
  reset() {
    this.drawnEvents = 0;
    this.horizon = 100;
    this.requestRender();
  }

  /**
   * THE HANDOFF: the life ends, and what it produced leaves it.
   *
   * Called once, at death. The event marks on the finished spine lift off and drift
   * down toward the fragment pool, the spine fading behind them. `onDone` fires when
   * the drift finishes - which is where the death overlay is shown.
   *
   * The ordering is the whole point: the player SEES fragments leave the life before
   * being told which fragments they were. The overlay becomes a description of
   * something that just happened on screen, not a substitute for it.
   *
   * Reduced motion is the caller's decision (main.js checks the media query and skips
   * this entirely), so this method can assume it is wanted.
   */
  release(fragments, onDone) {
    const count = Math.max(1, Math.min(8, fragments?.length || 1));
    const now0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const DURATION = 1100;   // ms - long enough to read as a handoff, short enough not to stall

    const ctx = this.ctx;
    const state = this.getState() || {};
    const box = this.box();
    const p = this.palette;
    const dpr = this.dpr || 1;
    const curve = this.getMortalityCurve();
    const horizon = this.resolveHorizon(state);
    const baseline = box.top + box.height;
    const profile = Array.isArray(curve) && curve.length ? buildProfile(curve, { maxAge: horizon }) : null;

    // Where the fragments are going: the real pool element, measured in canvas-local
    // coordinates, so the drift ends at the thing that receives them.
    const target = document.getElementById('fragment-pool');
    const canvasRect = this.canvas.getBoundingClientRect();
    const targetRect = target ? target.getBoundingClientRect() : null;
    const toX = targetRect
      ? targetRect.left + targetRect.width / 2 - canvasRect.left
      : box.left + box.width / 2;
    const toY = targetRect
      ? targetRect.top + targetRect.height / 2 - canvasRect.top
      : (this.cssH || 120) + 30;

    // Sources: spread the marks along the age axis so the departure reads as coming
    // from the life itself, not from one arbitrary point.
    const events = state.lifeEvents || [];
    const sources = [];
    for (let i = 0; i < count; i++) {
      const ev = events[events.length - 1 - i];
      const age = ev && Number.isFinite(Number(ev.age)) ? Number(ev.age) : (state.currentAge || 0);
      sources.push({
        x: ageToX(age, horizon, box),
        y: baseline - (profile ? profileHeightAt(profile, age, horizon, box) : 0),
      });
    }

    const frame = () => {
      const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
      const raw = Math.min(1, (now - now0) / DURATION);
      const t = raw < 0.5 ? 4 * raw * raw * raw : 1 - Math.pow(-2 * raw + 2, 3) / 2;

      // Repaint the spine, then wash it out as its contents leave.
      this.render();
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = hexToRgba(p.bg, 0.55 * t);
        ctx.fillRect(0, 0, this.cssW || 640, this.cssH || 120);

        for (let i = 0; i < sources.length; i++) {
          // Stagger so they leave one after another rather than as a block.
          const local = Math.max(0, Math.min(1, (t - i * 0.06) / 0.8));
          const e = local < 0.5 ? 4 * local * local * local : 1 - Math.pow(-2 * local + 2, 3) / 2;
          const x = sources[i].x + (toX - sources[i].x) * e;
          // A shallow arc, not a straight line: things fall.
          const y = sources[i].y + (toY - sources[i].y) * e - Math.sin(e * Math.PI) * 18;
          ctx.beginPath();
          ctx.arc(x, y, 2.6 - e * 0.8, 0, Math.PI * 2);
          ctx.fillStyle = hexToRgba(p.souls, 0.85 - e * 0.15);
          ctx.fill();
        }
      }

      if (raw < 1) { requestAnimationFrame(frame); return; }

      // Finished: leave a still, drained spine behind and hand over.
      this.drawnEvents = 0;
      this.render();
      if (typeof onDone === 'function') onDone();
    };

    requestAnimationFrame(frame);
  }

  render() {
    const ctx = this.ctx;
    if (!ctx) return;
    const state = this.getState() || {};
    const box = this.box();
    const p = this.palette;
    const dpr = this.dpr || 1;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW || 640, this.cssH || 120);

    const curve = this.getMortalityCurve();
    if (!Array.isArray(curve) || curve.length === 0) return;

    const horizon = this.resolveHorizon(state);
    const profile = buildProfile(curve, { maxAge: horizon });
    const baseline = box.top + box.height;

    // --- 1. The spine itself: the J-curve as the shape of the life ----------
    ctx.beginPath();
    ctx.moveTo(box.left, baseline);
    for (const s of profile.samples) {
      const x = ageToX(s.age, horizon, box);
      const y = baseline - s.h * box.height;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(box.left + box.width, baseline);

    // Fill under the curve, then stroke the curve. The fill is what makes the
    // risk profile read as a landscape rather than a line chart.
    const grad = ctx.createLinearGradient(0, box.top, 0, baseline);
    grad.addColorStop(0, hexToRgba(p.health, 0.30));
    grad.addColorStop(0.55, hexToRgba(p.copper, 0.13));
    grad.addColorStop(1, hexToRgba(p.bg, 0.02));
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < profile.samples.length; i++) {
      const s = profile.samples[i];
      const x = ageToX(s.age, horizon, box);
      const y = baseline - s.h * box.height;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = hexToRgba(p.copper, 0.55);
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // --- 2. Echoes: fragments carried from past lives ----------------------
    // Drawn beneath the baseline so they never compete with the life itself.
    const fragments = state.soul?.fragments || [];
    if (fragments.length) {
      const shown = Math.min(fragments.length, 26);
      const span = box.width * 0.5;
      const startX = box.left + box.width - span;
      for (let i = 0; i < shown; i++) {
        const x = startX + (span * i) / Math.max(1, shown - 1);
        const y = baseline + 7 + ((i * 7) % 5);
        ctx.beginPath();
        ctx.arc(x, y, 1.2, 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(p.souls, 0.10 + (0.22 * (i / shown)));
        ctx.fill();
      }
    }

    // --- 3. Event marks: history erupting on the line ----------------------
    const events = state.lifeEvents || [];
    // Only draw marks that have appeared since the last render, unless this is
    // a full redraw (resize/reset), in which case catch up silently.
    const from = Math.min(this.drawnEvents, events.length);
    for (let i = from; i < events.length; i++) {
      const ev = events[i];
      const age = Number(ev.age);
      if (!Number.isFinite(age)) continue;
      const x = ageToX(age, horizon, box);
      const y = baseline - profileHeightAt(profile, age, horizon, box);
      const tint = p[CATEGORY_TINT[ev.category] || 'dim'];
      const size = 2 + Math.min(4, Number(ev.weight) || 1);
      drawEventMark(ctx, x, y, size, tint, ev.crisis === true);
    }
    this.drawnEvents = events.length;

    // --- 4. The marker: where you are in this life -------------------------
    const age = Math.max(0, Number(state.currentAge) || 0);
    const mx = ageToX(age, horizon, box);
    const my = baseline - profileHeightAt(profile, age, horizon, box);
    const alive = state.isAlive !== false;

    ctx.beginPath();
    ctx.moveTo(mx, my);
    ctx.lineTo(mx, baseline);
    ctx.strokeStyle = hexToRgba(alive ? p.gold : p.dim, 0.35);
    ctx.lineWidth = 1;
    ctx.stroke();

    if (!this.reducedMotion && alive) {
      const t = (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 700;
      const pulse = 0.5 + 0.5 * Math.sin(t);
      ctx.beginPath();
      ctx.arc(mx, my, 6 + pulse * 4, 0, Math.PI * 2);
      ctx.strokeStyle = hexToRgba(p.gold, 0.30 * (1 - pulse * 0.5));
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(mx, my, alive ? 3.4 : 2.6, 0, Math.PI * 2);
    ctx.fillStyle = alive ? p.gold : p.dim;
    ctx.fill();

    // --- 5. Endpoints ------------------------------------------------------
    // Birth is always marked; death only once the life is over, so a life in
    // progress never looks like it has already ended.
    ctx.font = '10px ui-monospace, monospace';
    ctx.textBaseline = 'top';
    ctx.fillStyle = hexToRgba(p.dim, 0.75);
    ctx.fillText('birth', box.left, baseline + 3);
    if (state.isAlive === false) {
      ctx.fillStyle = hexToRgba(p.dim, 0.75);
      const label = 'death \u00b7 age ' + Math.floor(age);
      const tw = ctx.measureText(label).width;
      ctx.fillText(label, Math.min(box.left + box.width - tw, Math.max(box.left, mx - tw / 2)), baseline + 3);
    }

    // Continue animating only while alive; a finished life is a still image.
    if (alive && !this.reducedMotion) this.requestRender();
  }

  destroy() {
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this._observer?.disconnect();
    this._resizeObserver?.disconnect();
  }
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/** Height in pixels of the curve at a given age, reusing the profile samples. */
function profileHeightAt(profile, age, horizon, box) {
  const clamped = Math.max(0, Math.min(horizon, age));
  // Samples are evenly spaced in age, so index directly.
  const steps = profile.samples.length - 1;
  const idx = Math.max(0, Math.min(steps, Math.round((clamped / horizon) * steps)));
  return profile.samples[idx].h * box.height;
}

/**
 * An event mark. Crises get a ring so the two or three decisions that actually
 * mattered in a life are findable at a glance, without relying on colour alone
 * (colour-vision safety: shape carries the distinction).
 */
function drawEventMark(ctx, x, y, size, tint, isCrisis) {
  ctx.beginPath();
  ctx.arc(x, y, size, 0, Math.PI * 2);
  ctx.fillStyle = tint;
  ctx.fill();
  if (isCrisis) {
    ctx.beginPath();
    ctx.arc(x, y, size + 2.5, 0, Math.PI * 2);
    ctx.strokeStyle = tint;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

/** #rrggbb -> rgba(). Falls back to the input if it is not hex. */
export function hexToRgba(hex, alpha) {
  if (typeof hex !== 'string' || hex[0] !== '#' || (hex.length !== 7 && hex.length !== 4)) return hex;
  let h = hex.slice(1);
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

export default LifeArc;
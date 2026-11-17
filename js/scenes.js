/**
 * PROCEDURAL EVENT SCENES
 *
 * WHY THIS EXISTS
 *
 * `ui.js` had a scene slot for "important" events (crisis / landmark / weight >= 3)
 * that was wired and permanently dead. The chain was:
 *
 *     shouldGenerateScene(event) -> generateEventSceneForEvent -> triggerSceneGeneration
 *       -> queueSceneGeneration -> processGenerationQueue
 *       -> generateEventSceneImage:
 *
 *            const { execSync } = require('child_process');
 *            execSync(`mmx image generate --prompt "..." --output "..."`);
 *
 * `require` does not exist in a browser, and a static GitHub Pages site cannot shell
 * out to a CLI. So that function ALWAYS threw, the catch swallowed it, and every
 * scene fell back to a gradient - which is why `assets/scenes/` is empty and why the
 * placeholder text "Generating scene..." was a promise the shipped artifact could
 * never keep. There is no import map and no bundler in this repo to provide a shim.
 *
 * So: generate the scene in the browser instead. Canvas, no assets, no build step,
 * no network - which is what this repo already is.
 *
 * DESIGN
 *
 *   - DETERMINISTIC. Seeded from the event id, so the same event always looks the
 *     same across reloads and machines. A scene that changed every time you looked
 *     would read as a rendering bug, not as variety.
 *   - ERA-AWARE. The palette comes from the `--color-era-*` tokens that already exist
 *     in css/main.css, so an ANCIENT event and a FUTURE event are visually distinct
 *     without a second palette to maintain.
 *   - TAG-AWARE. `cascadeTags` (grief, wonder, dread, connection...) bias the
 *     composition, so two events in the same era with different emotional weight do
 *     not look identical.
 *   - CHEAP. Painted once per event at a fixed small size, cached as a dataURL in
 *     the existing scene cache, then rendered as an <img> by the existing markup.
 *     Nothing here runs per frame.
 *
 * The output is a dataURL, which is what the existing `event-scene-image` <img>
 * already expects - so this drops into the slot that is already wired without
 * changing any of its markup.
 */

// ---------------------------------------------------------------------------
// Seeded RNG — mulberry32. Small, fast, good enough for visual variety, and
// stable across browsers (unlike Math.random, which would make every reload a
// different picture).
// ---------------------------------------------------------------------------

export function hashSeed(str) {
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

// ---------------------------------------------------------------------------
// Era palettes. Values mirror the --color-era-* tokens in css/main.css; they are
// duplicated here because a canvas cannot read a custom property without a DOM
// round-trip, and this runs once per event rather than per frame.
// ---------------------------------------------------------------------------

export const ERA_SCENE_PALETTES = {
  PREHISTORIC: { sky: '#2b1d12', horizon: '#6b4423', ground: '#1a1208', accent: '#c1440e', haze: '#8b7355' },
  ANCIENT:     { sky: '#2a2418', horizon: '#8b7355', ground: '#241d12', accent: '#d4af37', haze: '#b8a888' },
  MEDIEVAL:    { sky: '#1e1e2e', horizon: '#4a4a6a', ground: '#191926', accent: '#9b8fc4', haze: '#6a6a8a' },
  EARLY_MODERN:{ sky: '#241f1a', horizon: '#6b5a44', ground: '#1d1813', accent: '#b87333', haze: '#8a7a64' },
  INDUSTRIAL:  { sky: '#1e1a16', horizon: '#6b4423', ground: '#181410', accent: '#c96a2b', haze: '#7a6a5a' },
  MODERN:      { sky: '#161a1c', horizon: '#3a5f3a', ground: '#121618', accent: '#5fd38d', haze: '#6a7a6a' },
  FUTURE:      { sky: '#101820', horizon: '#1a3a5c', ground: '#0c1218', accent: '#4fc3f7', haze: '#5a7a9a' },
};
const DEFAULT_PALETTE = ERA_SCENE_PALETTES.ANCIENT;

// cascadeTag -> { accentShift, motif } . Motifs are drawn by `paintMotif`.
// Deliberately coarse: the tags are an emotional summary, so they should change the
// mood of a scene, not build a different picture per tag.
const TAG_MOOD = {
  grief:       { darken: 0.22, motif: 'rain' },
  dread:       { darken: 0.30, motif: 'storm' },
  fear:        { darken: 0.26, motif: 'storm' },
  wonder:      { lighten: 0.16, motif: 'stars' },
  awe:         { lighten: 0.20, motif: 'stars' },
  connection:  { warm: 0.12, motif: 'hearth' },
  tenderness:  { warm: 0.14, motif: 'hearth' },
  anchor:      { warm: 0.10, motif: 'monolith' },
  revelation:  { lighten: 0.18, motif: 'beam' },
  numbness:    { desaturate: 0.3, motif: 'rain' },
};

// ---------------------------------------------------------------------------
// Colour helpers
// ---------------------------------------------------------------------------

function clamp01(x) { return Math.max(0, Math.min(1, x)); }

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function rgbToCss({ r, g, b }, a = 1) {
  const f = (v) => Math.round(clamp01(v / 255) * 255);
  return a >= 1 ? `rgb(${f(r)},${f(g)},${f(b)})` : `rgba(${f(r)},${f(g)},${f(b)},${a})`;
}

function adjust(rgb, { darken = 0, lighten = 0, warm = 0, desaturate = 0 }) {
  let { r, g, b } = rgb;
  if (darken) { r *= 1 - darken; g *= 1 - darken; b *= 1 - darken; }
  if (lighten) { r += (255 - r) * lighten; g += (255 - g) * lighten; b += (255 - b) * lighten; }
  if (warm) { r += 26 * warm; g += 12 * warm; b -= 14 * warm; }
  if (desaturate) {
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    r += (lum - r) * desaturate; g += (lum - g) * desaturate; b += (lum - b) * desaturate;
  }
  return { r, g, b };
}

// ---------------------------------------------------------------------------
// The painter
// ---------------------------------------------------------------------------

/**
 * Render one event scene and return a dataURL.
 *
 * @param {object} event  { id, era, cascadeTags?, category?, crisis? }
 * @param {object} opts   { width, height }
 * @returns {string} dataURL (PNG)
 */
export function renderEventScene(event, { width = 640, height = 360 } = {}) {
  const seedKey = `${event?.id || 'unknown'}|${event?.era || 'ANCIENT'}`;
  const rnd = hashSeed(seedKey);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const palette = ERA_SCENE_PALETTES[event?.era] || DEFAULT_PALETTE;

  // Mood: blend every tag's adjustment together. Multiple tags accumulate, so a
  // crisis tagged [grief, dread] is both darker and stormier than either alone.
  const tags = Array.isArray(event?.cascadeTags) ? event.cascadeTags : [];
  const mood = { darken: 0, lighten: 0, warm: 0, desaturate: 0 };
  let motif = 'plain';
  for (const t of tags) {
    const m = TAG_MOOD[t];
    if (!m) continue;
    mood.darken += m.darken || 0;
    mood.lighten += m.lighten || 0;
    mood.warm += m.warm || 0;
    mood.desaturate += m.desaturate || 0;
    if (m.motif && motif === 'plain') motif = m.motif;
  }
  mood.darken = clamp01(mood.darken);
  mood.lighten = clamp01(mood.lighten);
  mood.warm = clamp01(mood.warm);
  mood.desaturate = clamp01(mood.desaturate);

  const sky = adjust(hexToRgb(palette.sky), mood);
  const horizon = adjust(hexToRgb(palette.horizon), mood);
  const ground = adjust(hexToRgb(palette.ground), mood);
  const accent = adjust(hexToRgb(palette.accent), mood);

  const horizonY = Math.round(height * (0.52 + rnd() * 0.12));

  // --- sky ----------------------------------------------------------------
  const skyGrad = ctx.createLinearGradient(0, 0, 0, horizonY);
  skyGrad.addColorStop(0, rgbToCss(adjust(sky, { darken: 0.25 })));
  skyGrad.addColorStop(1, rgbToCss(horizon));
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, width, horizonY);

  // A low sun/moon, off-centre so it never sits under the prose.
  const orbX = width * (0.18 + rnd() * 0.64);
  const orbY = horizonY * (0.35 + rnd() * 0.4);
  const orbR = Math.min(width, height) * (0.05 + rnd() * 0.05);
  const orbGrad = ctx.createRadialGradient(orbX, orbY, 0, orbX, orbY, orbR * 4);
  orbGrad.addColorStop(0, rgbToCss(accent, 0.85));
  orbGrad.addColorStop(0.25, rgbToCss(accent, 0.22));
  orbGrad.addColorStop(1, rgbToCss(accent, 0));
  ctx.fillStyle = orbGrad;
  ctx.fillRect(0, 0, width, horizonY);

  // --- distant ridge line --------------------------------------------------
  ctx.beginPath();
  ctx.moveTo(0, horizonY);
  let x = 0;
  while (x < width) {
    const step = 24 + rnd() * 60;
    const peak = horizonY - (rnd() * height * 0.12);
    ctx.lineTo(x + step / 2, peak);
    ctx.lineTo(x + step, horizonY);
    x += step;
  }
  ctx.lineTo(width, horizonY);
  ctx.closePath();
  ctx.fillStyle = rgbToCss(adjust(horizon, { darken: 0.35 }));
  ctx.fill();

  // --- ground --------------------------------------------------------------
  const gGrad = ctx.createLinearGradient(0, horizonY, 0, height);
  gGrad.addColorStop(0, rgbToCss(adjust(ground, { lighten: 0.10 })));
  gGrad.addColorStop(1, rgbToCss(adjust(ground, { darken: 0.35 })));
  ctx.fillStyle = gGrad;
  ctx.fillRect(0, horizonY, width, height - horizonY);

  // --- motif ---------------------------------------------------------------
  paintMotif(ctx, motif, { width, height, horizonY, accent, rnd, palette });

  // --- vignette + grain ----------------------------------------------------
  // The vignette focuses the eye toward the centre where the prose sits; the grain
  // stops the gradients from banding on cheap displays.
  const vig = ctx.createRadialGradient(width / 2, height / 2, Math.min(width, height) * 0.2,
    width / 2, height / 2, Math.max(width, height) * 0.75);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(0,0,0,0.55)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, width, height);

  ctx.globalAlpha = 0.05;
  for (let i = 0; i < 900; i++) {
    const gx = rnd() * width;
    const gy = rnd() * height;
    ctx.fillStyle = rnd() > 0.5 ? '#ffffff' : '#000000';
    ctx.fillRect(gx, gy, 1, 1);
  }
  ctx.globalAlpha = 1;

  return canvas.toDataURL('image/png');
}

// ---------------------------------------------------------------------------
// Motifs — each reads at thumbnail size, which is how they are actually seen.
// ---------------------------------------------------------------------------

function paintMotif(ctx, motif, { width, height, horizonY, accent, rnd, palette }) {
  switch (motif) {
    case 'rain': {
      ctx.strokeStyle = 'rgba(200,220,255,0.20)';
      ctx.lineWidth = 1;
      for (let i = 0; i < 160; i++) {
        const x = rnd() * width;
        const y = rnd() * height;
        const len = 8 + rnd() * 18;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - 2, y + len);
        ctx.stroke();
      }
      break;
    }
    case 'storm': {
      // A single forked bolt. Rare enough in the seed that it lands on few scenes.
      if (rnd() > 0.55) break;
      const bx = width * (0.25 + rnd() * 0.5);
      ctx.strokeStyle = rgbToCss(accent, 0.75);
      ctx.lineWidth = 2;
      ctx.beginPath();
      let cy = 0, cx = bx;
      ctx.moveTo(cx, cy);
      while (cy < horizonY * 0.9) {
        cy += 12 + rnd() * 22;
        cx += (rnd() - 0.5) * 34;
        ctx.lineTo(cx, cy);
      }
      ctx.stroke();
      break;
    }
    case 'stars': {
      for (let i = 0; i < 90; i++) {
        const x = rnd() * width;
        const y = rnd() * horizonY * 0.9;
        const r = rnd() * 1.3 + 0.3;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255,255,255,${0.25 + rnd() * 0.6})`;
        ctx.fill();
      }
      break;
    }
    case 'hearth': {
      // A warm pool of light on the ground: the scene's focal point.
      const hx = width * (0.3 + rnd() * 0.4);
      const hy = horizonY + (height - horizonY) * 0.55;
      const g = ctx.createRadialGradient(hx, hy, 0, hx, hy, Math.min(width, height) * 0.32);
      g.addColorStop(0, 'rgba(255,170,80,0.55)');
      g.addColorStop(0.4, 'rgba(255,140,60,0.16)');
      g.addColorStop(1, 'rgba(255,140,60,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, horizonY, width, height - horizonY);
      break;
    }
    case 'monolith': {
      // A single standing shape on the horizon. Reads as "something endured".
      const mw = Math.min(width, height) * (0.06 + rnd() * 0.05);
      const mh = (height - horizonY) * (1.6 + rnd() * 1.4);
      const mx = width * (0.3 + rnd() * 0.4);
      ctx.fillStyle = rgbToCss(adjust(hexToRgb(palette.ground), { darken: 0.5 }));
      ctx.fillRect(mx, horizonY - mh, mw, mh);
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fillRect(mx + mw * 0.6, horizonY - mh, mw * 0.4, mh);
      break;
    }
    case 'beam': {
      // A shaft of light from above.
      const bx = width * (0.3 + rnd() * 0.4);
      const w = width * (0.05 + rnd() * 0.08);
      const g = ctx.createLinearGradient(bx, 0, bx, horizonY);
      g.addColorStop(0, rgbToCss(accent, 0.30));
      g.addColorStop(1, rgbToCss(accent, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(bx - w / 2, 0);
      ctx.lineTo(bx + w / 2, 0);
      ctx.lineTo(bx + w * 1.6, horizonY);
      ctx.lineTo(bx - w * 1.6, horizonY);
      ctx.closePath();
      ctx.fill();
      break;
    }
    default: {
      // Plain: a scatter of low scrub so the ground is not a flat fill.
      ctx.fillStyle = 'rgba(0,0,0,0.20)';
      for (let i = 0; i < 40; i++) {
        const x = rnd() * width;
        const y = horizonY + rnd() * (height - horizonY);
        const s = 2 + rnd() * 7;
        ctx.fillRect(x, y, s, s * 0.5);
      }
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

const MEMO = new Map();

/**
 * The scene for an event, memoised by id+era.
 *
 * Memoised in-process rather than written to the existing `soulcycle_scene_cache`
 * in localStorage: these are ~30-80 KB dataURLs each and a long-running soul would
 * accumulate dozens, which is a poor use of a 5 MB quota that also holds the save
 * state. The deterministic seed means a regenerated scene is identical anyway, so
 * recomputing after a reload costs one paint and loses nothing.
 */
export function getOrRenderScene(event, opts) {
  const key = `${event?.id || 'unknown'}|${event?.era || 'ANCIENT'}`;
  const hit = MEMO.get(key);
  if (hit) return hit;
  const url = renderEventScene(event, opts);
  if (url) MEMO.set(key, url);
  return url;
}

export default getOrRenderScene;
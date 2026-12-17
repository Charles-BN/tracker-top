// 2D map of the site: every pile in plan (design position), coloured by
// survey coverage, survey date, tracker status, reveal, survey − LIDAR, the
// block's installers' file, or the distance from the neighbouring rows. Drawn on a canvas: the 37,000 piles of a site draw
// in a few milliseconds, so panning and zooming stay smooth.
//
// Colours follow the same reference palette as the 3D view (view3d.js):
// categorical slots in fixed order, one-hue sequential ramp, two-hue diverging
// ramp with a grey midpoint, status colours only for states.

const PAL = {
  light: { s1: '#2a78d6', s2: '#eb6834', s3: '#1baf7a', other: '#898781', dim: '#a9a8a1', mid: '#c3c2b7', good: '#0ca30c' },
  dark: { s1: '#3987e5', s2: '#d95926', s3: '#199e70', other: '#898781', dim: '#6b6a65', mid: '#52514e', good: '#0ca30c' },
};
const BLUE = ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf', '#184f95', '#0d366b'];
const DIV_NEG = ['#184f95', '#2a78d6', '#86b6ef'];
const DIV_POS = ['#f0a3a2', '#e34948', '#a32c2b'];
const STATUS = {
  Compliant: ['#0ca30c', 'Compliant'],
  Graded: ['#fab219', 'Graded (cut/fill)'],
  NonCompliant: ['#d03b3b', 'Non-compliant'],
  Skipped: ['#ec835a', 'Skipped (< 3 piles)'],
  InvalidInput: ['#ec835a', 'Invalid input'],
  AwaitingSurvey: ['#898781', 'Awaiting elevations'],
  NotRun: ['#c3c2b7', 'Not optimised yet'],
};
const BUCKETS = 21; // steps of the continuous colour ramps
/** Exported images: this many image pixels per screen pixel of the map. */
const IMAGE_SCALE = 4;

export const MODES = {
  coverage: 'Survey coverage',
  date: 'Survey date',
  status: 'Tracker status',
  reveal: 'Reveal',
  diff: 'Survey − LIDAR',
  installers: "Installers' file",
  colors: 'Pile colours',
  rows: 'Off neighbouring rows (pile)',
  rowsTracker: 'Off neighbouring rows (tracker)',
  site: 'Survey, dispatch & installation',
  steep: 'Tube slope (steep trackers)',
  flood: 'Flood (pile)',
  floodTracker: 'Flood (tracker)',
  angle: 'Angle change between spans',
  value: 'Any value',
};

/**
 * Values the map can colour any pile by ("Any value"): per pile, or per
 * tracker (every pile of it). `signed`: centred on 0 (blue below, red
 * above); else a one-hue scale from the lowest to the highest value.
 */
export const VALUE_FIELDS = {
  rev: { label: 'Reveal / tube height (m)', get: (p, t, i) => p.rev[i] },
  top: { label: 'Top of pile (m)', get: (p, t, i) => p.top[i] },
  line: { label: 'Torque tube elevation (m)', get: (p, t, i) => p.line[i] },
  z: { label: 'Ground in use (m)', get: (p, t, i) => p.z[i] },
  zs: { label: 'Survey ground (m)', get: (p, t, i) => p.zs[i] },
  zl: { label: 'LIDAR ground (m)', get: (p, t, i) => p.zl[i] },
  diff: { label: 'Survey − LIDAR (m)', signed: true, get: (p, t, i) => (p.zs[i] != null && p.zl[i] != null ? p.zs[i] - p.zl[i] : null) },
  cf: { label: 'Cut / fill (m)', signed: true, get: (p, t, i) => p.cf[i] },
  ang: { label: 'Angle change at the pile (°)', signed: true, get: (p, t, i) => p.ang[i] },
  shift: { label: 'Set-out shift along the tracker (m)', signed: true, get: (p, t, i) => p.shift[i] },
  offset: { label: 'Survey point off design position (m)', get: (p, t, i) => p.offset[i] },
  nsurv: { label: 'Number of surveys', get: (p, t, i) => p.nsurv[i] },
  flood: { label: 'Flood value', get: (p, t, i) => p.flood[i] },
  flvl: { label: 'Flood water level (m)', get: (p, t, i) => p.flvl[i] },
  mintop: { label: 'Lowest allowed top, flood (m)', get: (p, t, i) => p.mintop[i] },
  rdev: { label: 'Off neighbouring rows (m)', signed: true, get: (p, t, i) => p.rdev[i] },
  slope: { label: 'Tracker: tube slope (%)', get: (p, t) => t.tube_slope_pct },
  tang: { label: 'Tracker: largest angle change (°)', get: (p, t) => t.max_angle_deg },
  tcf: { label: 'Tracker: largest cut/fill (m)', get: (p, t) => t.max_cut_fill },
  tshift: { label: 'Tracker: largest set-out shift (m)', get: (p, t) => t.max_shift },
  tspan: { label: 'Tracker: span check (mm)', get: (p, t) => (t.span_error == null ? null : t.span_error * 1000) },
  trdev: { label: 'Tracker: off neighbouring rows (m)', get: (p, t) => (t.max_row_dev == null ? null : Math.abs(t.max_row_dev)) },
};

/** Bands of distance from the line through the neighbouring rows (m). */
const ROW_BANDS = [[0.02, 'Within 2 cm'], [0.05, '2 – 5 cm'], [0.10, '5 – 10 cm'], [Infinity, 'Over 10 cm']];

function hexRgb(h) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rampColor(stops, t) {
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  const a = hexRgb(stops[i]), b = hexRgb(stops[i + 1]);
  return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * f)).join(',')})`;
}
/** A CSS colour name or value ("RED", "light blue", "#c00") as #rrggbb, or null. */
let probeCtx = null;
function cssColor(name) {
  const v = String(name || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!v) return null;
  probeCtx ||= document.createElement('canvas').getContext('2d');
  probeCtx.fillStyle = '#010203';
  probeCtx.fillStyle = v;
  const out = probeCtx.fillStyle;
  return (out === '#010203' && v !== '#010203') || !out.startsWith('#') ? null : out;
}
/** Colour `c` moved a fraction `t` of the way to `to` (both #rrggbb). */
function mix(c, to, t) {
  const a = hexRgb(c), b = hexRgb(to);
  return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * t)).join(',')})`;
}
/**
 * Pile classes by the master list's colour of each pile type ("RED",
 * "LIGHT BLUE"...): one class per colour, labelled with its pile types,
 * for the piles whose `cls` is still -1; numbered from `first`. `wash`:
 * [background, fraction] to wash the colours out towards the background.
 */
function colourClasses(p, n, cls, fallback, first = 0, wash = null, prefix = '') {
  const keys = new Map(), classes = [];
  for (let i = 0; i < n; i++) {
    if (cls[i] !== -1) continue; // already classed
    const c = String(p.color[i] || '').trim().toUpperCase();
    let k = keys.get(c);
    if (k === undefined) {
      k = classes.length;
      keys.set(c, k);
      const base = cssColor(c) || fallback;
      classes.push({ label: c || '(no colour)', color: wash ? mix(base, wash[0], wash[1]) : base, types: new Set() });
    }
    classes[k].types.add(p.type[i] || '?');
    cls[i] = first + k;
  }
  for (const c of classes) {
    c.label = `${prefix}${c.label} · ${[...c.types].sort().join(', ')}`;
    delete c.types;
  }
  return classes;
}
/** A pile's distance from the line through its neighbouring rows, in words. */
const rowText = (v) => (Math.abs(v) < 0.005 ? 'in line with the neighbouring rows' : `${Math.round(Math.abs(v) * 100)} cm ${v > 0 ? 'above' : 'below'} the neighbouring rows`);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const dayNumber = (iso) => (iso ? Math.floor(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / 86400000) : NaN);

export class Map2D {
  constructor(host, legend, onPick) {
    this.host = host;
    this.legendEl = legend;
    this.onPick = onPick;
    this.canvas = document.createElement('canvas');
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-label', 'Map of the piles');
    host.prepend(this.canvas);
    this.tip = document.createElement('div');
    this.tip.className = 'tooltip';
    this.tip.hidden = true;
    host.appendChild(this.tip);
    this.ctx = this.canvas.getContext('2d');
    this.mode = 'coverage';
    this.field = 'rev';
    this.opts = { lines: true, labels: true, outlines: true, typeColors: false };
    this.outlines = [];
    this.rawOutlines = [];
    this.hidden = new Set();
    this.selected = -1;
    this.focusBlock = '';
    this.view = { cx: 0, cy: 0, scale: 1 };
    /** Piles selected with Shift + drag (indices), and what to call with them. */
    this.picked = new Set();
    this.onSelect = null;
    this.box = null;
    this.data = null;
    this.frame = 0;
    this.active = false;
    new ResizeObserver(() => this.resize()).observe(host);
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.draw());
    this.bindPointer();
  }

  setActive(on) {
    this.active = on;
    if (on) this.resize();
  }

  // ------------------------------------------------------------------ data

  setData(state, summary) {
    const p = state.piles;
    const n = p.id.length;
    let e0 = Infinity, n0 = Infinity;
    for (let i = 0; i < n; i++) { e0 = Math.min(e0, p.e[i]); n0 = Math.min(n0, p.n[i]); }
    const x = new Float64Array(n), y = new Float64Array(n);
    for (let i = 0; i < n; i++) { x[i] = p.e[i] - e0; y[i] = p.n[i] - n0; }
    // Spatial grid (10 m cells) to find the pile under the pointer.
    const grid = new Map();
    for (let i = 0; i < n; i++) {
      const k = `${Math.floor(x[i] / 10)},${Math.floor(y[i] / 10)}`;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(i);
    }
    // Blocks: bounds and centre, for labels and zooming.
    const blocks = new Map();
    for (let i = 0; i < n; i++) {
      const b = p.block[i];
      let o = blocks.get(b);
      if (!o) blocks.set(b, (o = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, sx: 0, sy: 0, n: 0 }));
      o.x0 = Math.min(o.x0, x[i]); o.y0 = Math.min(o.y0, y[i]);
      o.x1 = Math.max(o.x1, x[i]); o.y1 = Math.max(o.y1, y[i]);
      o.sx += x[i]; o.sy += y[i]; o.n++;
    }
    const trackerOf = new Int32Array(n);
    state.trackers.forEach((t, k) => { for (let i = t.first_pile; i < t.first_pile + t.n_piles; i++) trackerOf[i] = k; });
    const first = !this.data;
    this.state = state;
    this.summary = summary;
    this.data = { n, x, y, grid, blocks, trackerOf, e0, n0 };
    this.setOutlines(this.rawOutlines);
    this.classify();
    if (first) this.fit();
    else this.draw();
  }

  /** Block outlines from the program: [{ block, rings: [[[e, n], ...]] }]. */
  setOutlines(list) {
    this.rawOutlines = list || [];
    if (!this.data) return;
    const { e0, n0 } = this.data;
    this.outlines = this.rawOutlines.map((o) => ({
      block: o.block,
      rings: o.rings.map((r) => r.map(([e, n]) => [e - e0, n - n0])),
    }));
    this.draw();
  }

  /** Name of the colour mode (the reveal is the tube height when heights are on the tube). */
  modeName() {
    if (this.mode === 'value') return (VALUE_FIELDS[this.field] || VALUE_FIELDS.rev).label;
    return this.mode === 'reveal' && this.summary?.settings?.technology === 'tube' ? 'Tube height (TTH)' : MODES[this.mode];
  }

  /** The value shown by the "Any value" mode (a key of VALUE_FIELDS). */
  setField(key) {
    this.field = key;
    if (this.mode === 'value') { this.hidden.clear(); this.classify(); this.draw(); }
  }

  setMode(mode) {
    this.mode = mode;
    this.hidden.clear();
    this.classify();
    this.draw();
  }

  setOptions(o) {
    const recolour = 'typeColors' in o && o.typeColors !== this.opts.typeColors;
    Object.assign(this.opts, o);
    if (recolour && this.mode === 'site') { this.hidden.clear(); this.classify(); }
    this.draw();
  }

  /** Colour class of every pile for the current mode, and the legend. */
  classify() {
    if (!this.data) return;
    const p = this.state.piles, n = this.data.n, s = this.summary.settings;
    const dark = this.isDark();
    const pal = PAL[dark ? 'dark' : 'light'];
    const cls = new Int16Array(n);
    let classes = [];
    let legend = null;
    if (this.mode === 'coverage') {
      classes = [
        { label: 'Surveyed', color: pal.s1 },
        { label: 'Not surveyed (LIDAR / design ground)', color: pal.s2 },
        { label: 'No elevation', color: pal.s3 },
      ];
      for (let i = 0; i < n; i++) cls[i] = p.zs[i] != null ? 0 : p.zl[i] != null || p.z[i] != null ? 1 : 2;
    } else if (this.mode === 'date') {
      const today = Math.floor(Date.now() / 86400000);
      // One hue, the most recent the most visible: darkest on a light
      // surface, lightest on a dark one.
      const steps = dark ? [BLUE[0], BLUE[1], BLUE[3], BLUE[4]] : [BLUE[6], BLUE[5], BLUE[3], BLUE[2]];
      classes = [
        { label: 'Today', color: steps[0] },
        { label: 'Last 7 days', color: steps[1] },
        { label: 'Last 30 days', color: steps[2] },
        { label: 'Earlier', color: steps[3] },
        { label: 'Not surveyed', color: pal.s2 },
      ];
      for (let i = 0; i < n; i++) {
        if (p.zs[i] == null) { cls[i] = 4; continue; }
        const age = today - dayNumber(p.zdate[i]);
        cls[i] = age <= 0 ? 0 : age <= 7 ? 1 : age <= 30 ? 2 : 3;
      }
    } else if (this.mode === 'status') {
      const keys = Object.keys(STATUS);
      classes = keys.map((k) => ({ label: STATUS[k][1], color: STATUS[k][0] }));
      const status = this.state.trackers.map((t) => keys.indexOf(t.status));
      for (let i = 0; i < n; i++) cls[i] = Math.max(0, status[this.data.trackerOf[i]]);
    } else if (this.mode === 'colors') {
      // The master list's colour of each pile type.
      cls.fill(-1);
      classes = colourClasses(p, n, cls, pal.other);
    } else if (this.mode === 'rows' || this.mode === 'rowsTracker') {
      // One hue, the furthest the most visible: darkest on a light surface,
      // lightest on a dark one.
      const steps = dark ? [BLUE[6], BLUE[4], BLUE[2], BLUE[0]] : [BLUE[0], BLUE[2], BLUE[4], BLUE[6]];
      classes = ROW_BANDS.map(([, label], k) => ({ label, color: steps[k] }));
      classes.push({ label: 'No neighbouring row, or no result', color: pal.dim });
      const band = (v) => (v == null ? ROW_BANDS.length : ROW_BANDS.findIndex(([lim]) => Math.abs(v) <= lim));
      const worst = this.mode === 'rowsTracker' ? this.state.trackers.map((t) => t.max_row_dev) : null;
      for (let i = 0; i < n; i++) cls[i] = band(worst ? worst[this.data.trackerOf[i]] : p.rdev[i]);
    } else if (this.mode === 'steep') {
      // Tube slope of each tracker, in bands of the warning threshold.
      const warn = s.slope_warn_pct;
      const steps = dark ? [BLUE[5], BLUE[3], BLUE[1]] : [BLUE[1], BLUE[3], BLUE[5]];
      classes = [
        { label: `Under ${(warn / 2).toFixed(1)} %`, color: steps[0] },
        { label: `${(warn / 2).toFixed(1)} – ${warn.toFixed(1)} %`, color: steps[1] },
        { label: `Steep: over ${warn.toFixed(1)} %`, color: STATUS.Graded[0] },
        { label: 'No result', color: pal.dim },
      ];
      const band = this.state.trackers.map((t) => (t.tube_slope_pct == null ? 3 : t.tube_slope_pct > warn ? 2 : t.tube_slope_pct > warn / 2 ? 1 : 0));
      for (let i = 0; i < n; i++) cls[i] = band[this.data.trackerOf[i]];
    } else if (this.mode === 'flood' || this.mode === 'floodTracker') {
      classes = [
        { label: this.mode === 'flood' ? 'Raised above the flood level' : 'Tracker with piles raised for flood', color: pal.s2 },
        { label: this.mode === 'flood' ? 'Flood value, not raised' : 'Tracker with flood values, none raised', color: pal.s1 },
        { label: 'No flood value', color: pal.dim },
      ];
      if (this.mode === 'flood') {
        for (let i = 0; i < n; i++) cls[i] = p.mta[i] ? 0 : p.flood[i] != null ? 1 : 2;
      } else {
        const band = this.state.trackers.map((t) => (t.n_flood_raised ? 0 : t.n_flood ? 1 : 2));
        for (let i = 0; i < n; i++) cls[i] = band[this.data.trackerOf[i]];
      }
    } else if (this.mode === 'angle') {
      // Angle change at each pile, against the limit.
      const lim = s.max_angle_deg;
      const steps = dark ? [BLUE[5], BLUE[3], BLUE[1]] : [BLUE[1], BLUE[3], BLUE[5]];
      classes = [
        { label: `Under ${(lim / 2).toFixed(2)}°`, color: steps[0] },
        { label: `${(lim / 2).toFixed(2)} – ${(lim * 0.9).toFixed(2)}°`, color: steps[1] },
        { label: `${(lim * 0.9).toFixed(2)} – ${lim.toFixed(2)}° (near the limit)`, color: steps[2] },
        { label: `Over the ${lim.toFixed(2)}° limit`, color: STATUS.NonCompliant[0] },
        { label: 'No result', color: pal.dim },
      ];
      for (let i = 0; i < n; i++) {
        const a = p.ang[i] == null ? null : Math.abs(p.ang[i]);
        cls[i] = a == null ? 4 : a > lim + 0.001 ? 3 : a > lim * 0.9 ? 2 : a > lim / 2 ? 1 : 0;
      }
    } else if (this.mode === 'value') {
      // Any value, on a scale from its spread over the site.
      const f = VALUE_FIELDS[this.field] || VALUE_FIELDS.rev;
      const val = new Float64Array(n).fill(NaN);
      for (let i = 0; i < n; i++) {
        const v = f.get(p, this.state.trackers[this.data.trackerOf[i]], i);
        if (v != null && Number.isFinite(v)) val[i] = v;
      }
      const sorted = [...val].filter((v) => !Number.isNaN(v)).sort((u, v) => u - v);
      const q = (k) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(k * (sorted.length - 1))))];
      let lo, hi, stops;
      if (f.signed) {
        const a = sorted.map(Math.abs).sort((u, v) => u - v);
        const span = a.length ? a[Math.floor(a.length * 0.98)] || a[a.length - 1] || 1 : 1;
        lo = -span; hi = span;
        stops = [DIV_NEG[0], DIV_NEG[1], DIV_NEG[2], pal.mid, DIV_POS[0], DIV_POS[1], DIV_POS[2]];
      } else {
        lo = sorted.length ? q(0.02) : 0; hi = sorted.length ? q(0.98) : 1;
        if (hi - lo < 1e-9) hi = lo + 1;
        stops = dark ? [BLUE[6], BLUE[4], BLUE[2], BLUE[0]] : [BLUE[0], BLUE[2], BLUE[4], BLUE[6]];
      }
      for (let b = 0; b < BUCKETS; b++) classes.push({ color: rampColor(stops, b / (BUCKETS - 1)), ramp: true });
      classes.push({ label: 'No value', color: pal.dim });
      for (let i = 0; i < n; i++) {
        cls[i] = Number.isNaN(val[i]) ? BUCKETS : Math.round(((Math.max(lo, Math.min(hi, val[i])) - lo) / (hi - lo)) * (BUCKETS - 1));
      }
      const mag = Math.max(Math.abs(lo), Math.abs(hi));
      const d = mag >= 100 ? 1 : mag >= 10 ? 2 : 3;
      const fmt = (v) => (f.signed && v > 0 ? '+' : '') + v.toFixed(d).replace(/^-/, '−');
      legend = { stops, lo: fmt(lo), hi: fmt(hi), title: `${f.label}${sorted.length ? `: ${sorted.length.toLocaleString()} piles, ${f.signed ? 'blue below 0, red above' : 'lowest to highest'} (the extreme 2 % at the ends)` : ': no value yet'}` };
    } else if (this.mode === 'site') {
      // The furthest stage each pile has reached: installed, dispatched,
      // surveyed, or none yet (grey, or its pile type's colour washed out).
      classes = [
        { label: 'Installed', color: pal.good },
        { label: 'Dispatched, not installed yet', color: pal.s1 },
        { label: 'Surveyed, not dispatched yet', color: STATUS.NonCompliant[0] },
      ];
      for (let i = 0; i < n; i++) cls[i] = p.inst[i] ? 0 : p.disp[i] ? 1 : p.zs[i] != null ? 2 : -1;
      if (this.opts.typeColors) {
        const surface = cssColor(css('--surface')) || (dark ? '#1a1a19' : '#fcfcfb');
        classes.push(...colourClasses(p, n, cls, pal.dim, 3, [surface, dark ? 0.45 : 0.55], 'Not surveyed: '));
      } else {
        classes.push({ label: 'Not surveyed yet', color: pal.dim });
        for (let i = 0; i < n; i++) if (cls[i] === -1) cls[i] = 3;
      }
    } else if (this.mode === 'installers') {
      const inst = new Map((this.summary.installers || []).map((b) => [b.block, b]));
      classes = [
        { label: 'File sent to the installers', color: pal.good },
        { label: 'Complete, file not sent yet', color: pal.s1 },
        { label: 'Not complete yet', color: pal.dim },
      ];
      for (let i = 0; i < n; i++) {
        const b = inst.get(p.block[i]);
        cls[i] = b?.last_export && !b.needs_export ? 0 : b?.ready ? 1 : 2;
      }
    } else {
      // Continuous: reveal around its nominal value, or survey − LIDAR around 0.
      const reveal = this.mode === 'reveal';
      const val = new Float64Array(n).fill(NaN);
      for (let i = 0; i < n; i++) {
        if (reveal) { if (p.rev[i] != null) val[i] = p.rev[i] - (p.nom[i] ?? s.reveal_nominal); } else if (p.zs[i] != null && p.zl[i] != null) val[i] = p.zs[i] - p.zl[i];
      }
      let span;
      if (reveal) span = Math.max(Math.abs(s.delta_min), Math.abs(s.delta_max));
      else {
        const a = [...val].filter((v) => !Number.isNaN(v)).map(Math.abs).sort((u, v) => u - v);
        span = Math.min(0.5, Math.max(0.05, a.length ? a[Math.floor(a.length * 0.95)] : 0.1));
      }
      const stops = [DIV_NEG[0], DIV_NEG[1], DIV_NEG[2], pal.mid, DIV_POS[0], DIV_POS[1], DIV_POS[2]];
      for (let b = 0; b < BUCKETS; b++) classes.push({ color: rampColor(stops, b / (BUCKETS - 1)), ramp: true });
      classes.push({ label: reveal ? 'No result' : 'Not surveyed', color: pal.dim });
      for (let i = 0; i < n; i++) {
        cls[i] = Number.isNaN(val[i]) ? BUCKETS : Math.round(((Math.max(-span, Math.min(span, val[i])) / span + 1) / 2) * (BUCKETS - 1));
      }
      const f = (v) => v.toFixed(2);
      const word = s.technology === 'tube' ? 'Tube height TTH' : 'Reveal';
      legend = reveal
        ? (p.nom.some((v) => v != null)
          ? { stops, lo: `−${f(span)}`, hi: `+${f(span)}`, title: `${word} minus its row's design height (m)` }
          : { stops, lo: f(s.reveal_nominal - span), hi: f(s.reveal_nominal + span), title: `${word} (m), nominal ${f(s.reveal_nominal)}` })
        : { stops, lo: `−${f(span)}`, hi: `+${f(span)}`, title: 'Survey − LIDAR (m): blue = survey lower, red = survey higher' };
    }
    const members = classes.map(() => []);
    for (let i = 0; i < n; i++) members[cls[i]].push(i);
    classes.forEach((c, k) => { c.count = members[k].length; });
    this.cls = cls;
    this.classes = classes;
    this.members = members;
    this.rampLegend = legend;
    this.renderLegend();
  }

  renderLegend() {
    const n = this.data.n;
    const pct = (c) => (n ? Math.round((100 * c) / n) : 0);
    let html = `<div class="title">${esc(this.modeName())}</div>`;
    if (this.rampLegend) {
      const r = this.rampLegend;
      html += `<div class="ramp" style="background:linear-gradient(90deg,${r.stops.join(',')})"></div><div class="ramp-labels"><span>${esc(r.lo)}</span><span>${esc(r.hi)}</span></div><div class="muted" style="margin:4px 0">${esc(r.title)}</div>`;
    }
    this.classes.forEach((c, k) => {
      if (c.ramp || !c.count) return;
      html += `<div class="item${this.hidden.has(k) ? ' off' : ''}" data-k="${k}" title="Click to hide or show"><span class="sw" style="background:${c.color}"></span>${esc(c.label)} <b class="num">${c.count.toLocaleString()}</b> <span class="muted">${pct(c.count)}%</span></div>`;
    });
    this.legendEl.innerHTML = html;
    this.legendEl.querySelectorAll('[data-k]').forEach((el) => el.addEventListener('click', () => {
      const k = +el.dataset.k;
      if (this.hidden.has(k)) this.hidden.delete(k); else this.hidden.add(k);
      this.renderLegend();
      this.draw();
    }));
  }

  // ------------------------------------------------------------------ view

  isDark() {
    const bg = css('--surface') || '#fcfcfb';
    const [r, g, b] = bg.startsWith('#') ? hexRgb(bg.length === 4 ? `#${[...bg.slice(1)].map((c) => c + c).join('')}` : bg) : [252, 252, 251];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
  }

  resize() {
    const r = this.host.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const dpr = window.devicePixelRatio || 1;
    this.w = r.width;
    this.h = r.height;
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.canvas.style.width = `${r.width}px`;
    this.canvas.style.height = `${r.height}px`;
    this.dpr = dpr;
    this.draw();
  }

  fitBox(x0, y0, x1, y1) {
    if (!this.w) return;
    const pad = 40;
    this.view.cx = (x0 + x1) / 2;
    this.view.cy = (y0 + y1) / 2;
    this.view.scale = Math.min((this.w - 2 * pad) / Math.max(1, x1 - x0), (this.h - 2 * pad) / Math.max(1, y1 - y0));
    this.draw();
  }

  fit() {
    if (!this.data) return;
    if (!this.w) this.resize();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const b of this.data.blocks.values()) { x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1); }
    this.fitBox(x0, y0, x1, y1);
  }

  setBlock(block) {
    this.focusBlock = block;
    const b = block ? this.data?.blocks.get(block) : null;
    if (b) this.fitBox(b.x0 - 20, b.y0 - 20, b.x1 + 20, b.y1 + 20);
    else this.fit();
  }

  /** Zoom to a tracker or a pile by ID; selects its (first) pile. */
  find(text) {
    const q = text.trim().toLowerCase();
    if (!q || !this.data) return false;
    const p = this.state.piles;
    let i = p.id.findIndex((id) => id.toLowerCase() === q);
    if (i < 0) {
      const t = this.state.trackers.find((t) => t.tracker.toLowerCase() === q);
      if (t) i = t.first_pile;
    }
    if (i < 0) return false;
    const t = this.state.trackers[this.data.trackerOf[i]];
    const { x, y } = this.data;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let k = t.first_pile; k < t.first_pile + t.n_piles; k++) { x0 = Math.min(x0, x[k]); y0 = Math.min(y0, y[k]); x1 = Math.max(x1, x[k]); y1 = Math.max(y1, y[k]); }
    this.selected = i;
    this.fitBox(x0 - 60, y0 - 60, x1 + 60, y1 + 60);
    this.onPick(i);
    return true;
  }

  toScreen(x, y) {
    const v = this.view;
    return [(x - v.cx) * v.scale + this.w / 2, this.h / 2 - (y - v.cy) * v.scale];
  }

  toWorld(sx, sy) {
    const v = this.view;
    return [(sx - this.w / 2) / v.scale + v.cx, (this.h / 2 - sy) / v.scale + v.cy];
  }

  draw() {
    if (!this.data || !this.w || !this.active) return;
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.paint());
  }

  paint() {
    const { ctx, data } = this;
    const { x, y } = data;
    const v = this.view;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = css('--surface') || '#fcfcfb';
    ctx.fillRect(0, 0, this.w, this.h);
    const [wx0, wy1] = this.toWorld(-10, -10);
    const [wx1, wy0] = this.toWorld(this.w + 10, this.h + 10);
    const visible = (i) => x[i] >= wx0 && x[i] <= wx1 && y[i] >= wy0 && y[i] <= wy1;
    const focus = this.focusBlock;
    const p = this.state.piles;

    // Tracker lines, once trackers are long enough on screen (faded outside
    // the chosen block).
    if (this.opts.lines && v.scale > 0.6) {
      ctx.strokeStyle = css('--axis') || '#c3c2b7';
      ctx.lineWidth = 1;
      for (const pass of focus ? [false, true] : [true]) {
        ctx.globalAlpha = pass ? 1 : 0.3;
        ctx.beginPath();
        for (const t of this.state.trackers) {
          const a = t.first_pile, b = t.first_pile + t.n_piles - 1;
          if (!(visible(a) || visible(b)) || (focus && (t.block === focus) !== pass)) continue;
          const [x0, y0] = this.toScreen(x[a], y[a]);
          const [x1, y1] = this.toScreen(x[b], y[b]);
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    this.paintPiles(visible, focus);

    // Block outlines, over the piles (the chosen block's stands out).
    if (this.opts.outlines && this.outlines.length) {
      const ink = css('--ink-2') || '#52514e';
      for (const o of this.outlines) {
        const chosen = focus && o.block === focus;
        ctx.strokeStyle = chosen ? css('--ink') || '#0b0b0b' : ink;
        ctx.globalAlpha = focus && !chosen ? 0.35 : 0.85;
        ctx.lineWidth = chosen ? 2.5 : 1.5;
        ctx.beginPath();
        for (const ring of o.rings) {
          ring.forEach(([rx, ry], k) => {
            const [sx, sy] = this.toScreen(rx, ry);
            if (k === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
          });
          ctx.closePath();
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    // Block labels when zoomed out.
    if (this.opts.labels && v.scale < 2.5) {
      ctx.font = '600 13px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 4;
      ctx.strokeStyle = css('--surface') || '#fcfcfb';
      ctx.fillStyle = css('--ink') || '#0b0b0b';
      for (const [name, b] of data.blocks) {
        if (!name) continue;
        const [sx, sy] = this.toScreen(b.sx / b.n, b.sy / b.n);
        if (sx < -50 || sy < -20 || sx > this.w + 50 || sy > this.h + 20) continue;
        ctx.strokeText(name, sx, sy);
        ctx.fillText(name, sx, sy);
      }
    }

    // Selected pile and its tracker.
    if (this.selected >= 0) {
      const t = this.state.trackers[data.trackerOf[this.selected]];
      ctx.strokeStyle = css('--ink') || '#0b0b0b';
      ctx.lineWidth = 2;
      const a = t.first_pile, b = t.first_pile + t.n_piles - 1;
      const [x0, y0] = this.toScreen(x[a], y[a]);
      const [x1, y1] = this.toScreen(x[b], y[b]);
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      const [sx, sy] = this.toScreen(x[this.selected], y[this.selected]);
      ctx.beginPath(); ctx.arc(sx, sy, this.radius() + 4, 0, 2 * Math.PI); ctx.stroke();
    }

    // Piles selected with a box, and the box being drawn.
    if (this.picked.size) {
      ctx.strokeStyle = css('--accent') || '#2a78d6';
      ctx.lineWidth = 2;
      ctx.beginPath();
      const r = this.radius() + 2.5;
      for (const i of this.picked) {
        const [sx, sy] = this.toScreen(x[i], y[i]);
        ctx.moveTo(sx + r, sy);
        ctx.arc(sx, sy, r, 0, 2 * Math.PI);
      }
      ctx.stroke();
    }
    if (this.box) {
      const [a, b] = this.box;
      ctx.fillStyle = 'rgba(42, 120, 214, 0.08)';
      ctx.strokeStyle = css('--accent') || '#2a78d6';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.fillRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
      ctx.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
      ctx.setLineDash([]);
    }

    // Scale bar.
    const target = 120 / v.scale;
    const pow = 10 ** Math.floor(Math.log10(target));
    const len = [1, 2, 5, 10].map((k) => k * pow).filter((m) => m <= target).pop() || pow;
    const px = len * v.scale;
    const bx = this.w - px - 16, by = this.h - 18;
    ctx.strokeStyle = css('--ink-2') || '#52514e';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(bx, by - 4); ctx.lineTo(bx, by); ctx.lineTo(bx + px, by); ctx.lineTo(bx + px, by - 4); ctx.stroke();
    ctx.fillStyle = css('--ink-2') || '#52514e';
    ctx.font = '12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(len >= 1000 ? `${len / 1000} km` : `${len} m`, bx + px / 2, by - 5);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = '600 13px system-ui, sans-serif';
    ctx.fillText('N ↑', 14, 12);
  }

  /** Piles, one batch per colour (faded outside the chosen block). */
  paintPiles(visible, focus) {
    const { ctx } = this;
    const { x, y } = this.data;
    const p = this.state.piles;
    const r = this.radius();
    const round = r >= 2.5;
    this.classes.forEach((c, k) => {
      if (this.hidden.has(k) || !this.members[k].length) return;
      for (const pass of focus ? [false, true] : [true]) {
        ctx.globalAlpha = pass ? 1 : 0.22;
        ctx.fillStyle = c.color;
        ctx.beginPath();
        for (const i of this.members[k]) {
          if (!visible(i) || (focus && (p.block[i] === focus) !== pass)) continue;
          const [sx, sy] = this.toScreen(x[i], y[i]);
          if (round) { ctx.moveTo(sx + r, sy); ctx.arc(sx, sy, r, 0, 2 * Math.PI); } else ctx.rect(sx - r, sy - r, 2 * r, 2 * r);
        }
        ctx.fill();
      }
    });
    ctx.globalAlpha = 1;
  }

  // ------------------------------------------------------------------ pointer

  /** Pile dot radius (px): grows with the zoom, up to a readable size. */
  radius() {
    return Math.min(9, Math.max(1.8, 1.3 * this.view.scale));
  }

  pileAt(sx, sy) {
    if (!this.data) return -1;
    const [wx, wy] = this.toWorld(sx, sy);
    const rad = Math.max(8, this.radius() + 4) / this.view.scale;
    const { x, y, grid } = this.data;
    let best = -1, bd = rad * rad;
    for (let gx = Math.floor((wx - rad) / 10); gx <= Math.floor((wx + rad) / 10); gx++) {
      for (let gy = Math.floor((wy - rad) / 10); gy <= Math.floor((wy + rad) / 10); gy++) {
        for (const i of grid.get(`${gx},${gy}`) || []) {
          if (this.hidden.has(this.cls[i])) continue;
          const d = (x[i] - wx) ** 2 + (y[i] - wy) ** 2;
          if (d < bd) { bd = d; best = i; }
        }
      }
    }
    return best;
  }

  zoomAt(sx, sy, factor) {
    const [wx, wy] = this.toWorld(sx, sy);
    const v = this.view;
    v.scale = Math.min(200, Math.max(0.005, v.scale * factor));
    v.cx = wx - (sx - this.w / 2) / v.scale;
    v.cy = wy + (sy - this.h / 2) / v.scale;
    this.draw();
  }

  zoom(factor) {
    this.zoomAt(this.w / 2, this.h / 2, factor);
  }

  bindPointer() {
    const c = this.canvas;
    const pointers = new Map();
    let moved = 0, pinch = null;
    const local = (e) => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, local(e));
      moved = 0;
      // Shift + drag: select the piles in a box.
      this.box = e.shiftKey && pointers.size === 1 ? [local(e), local(e)] : null;
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]) };
      }
    });
    c.addEventListener('pointermove', (e) => {
      const pos = local(e);
      if (!pointers.has(e.pointerId)) { this.hover(pos); return; }
      const prev = pointers.get(e.pointerId);
      pointers.set(e.pointerId, pos);
      if (pointers.size === 2 && pinch) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        this.zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, d / pinch.d);
        pinch.d = d;
        moved += 10;
        return;
      }
      const dx = pos[0] - prev[0], dy = pos[1] - prev[1];
      moved += Math.abs(dx) + Math.abs(dy);
      if (this.box) {
        this.box[1] = pos;
        this.draw();
        return;
      }
      this.view.cx -= dx / this.view.scale;
      this.view.cy += dy / this.view.scale;
      this.tip.hidden = true;
      this.draw();
    });
    const end = (e) => {
      if (this.box) {
        const [a, b] = this.box;
        this.box = null;
        if (moved >= 5) this.pickBox(a, b, e.ctrlKey || e.metaKey);
        pointers.delete(e.pointerId);
        this.draw();
        return;
      }
      if (pointers.size === 1 && moved < 5 && e.type === 'pointerup') {
        const i = this.pileAt(...local(e));
        this.selected = i;
        this.draw();
        if (i >= 0) this.onPick(i);
      }
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('pointerleave', () => { this.tip.hidden = true; });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoomAt(...local(e), Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)));
    }, { passive: false });
    c.addEventListener('dblclick', (e) => this.zoomAt(...local(e), 2));
  }

  /** Select the shown piles inside the box a-b (screen); with `add`, add to the selection. */
  pickBox(a, b, add) {
    const { x, y } = this.data;
    const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]);
    const y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
    if (!add) this.picked.clear();
    const p = this.state.piles;
    for (let i = 0; i < this.data.n; i++) {
      if (this.hidden.has(this.cls[i])) continue;
      if (this.focusBlock && p.block[i] !== this.focusBlock) continue;
      const [sx, sy] = this.toScreen(x[i], y[i]);
      if (sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1) this.picked.add(i);
    }
    this.onSelect?.([...this.picked]);
  }

  /** Clear the box selection. */
  clearPicked() {
    this.picked.clear();
    this.onSelect?.([]);
    this.draw();
  }

  hover([sx, sy]) {
    const i = this.pileAt(sx, sy);
    this.canvas.style.cursor = i >= 0 ? 'pointer' : 'grab';
    if (i < 0) { this.tip.hidden = true; return; }
    const p = this.state.piles;
    const t = this.state.trackers[this.data.trackerOf[i]];
    const c = this.classes[this.cls[i]];
    const detail = {
      coverage: p.zs[i] != null ? `surveyed ${p.zdate[i] ?? ''}` : c.label,
      date: p.zs[i] != null ? `surveyed ${p.zdate[i] ?? ''}` : 'not surveyed',
      status: STATUS[t.status]?.[1] ?? t.status,
      reveal: p.rev[i] != null ? `${this.summary.settings.technology === 'tube' ? 'tube height' : 'reveal'} ${p.rev[i].toFixed(2)} m${p.nom[i] != null ? ` (row ${p.nom[i].toFixed(2)})` : ''}` : 'no result',
      diff: p.zs[i] != null && p.zl[i] != null ? `survey − LIDAR ${(p.zs[i] - p.zl[i]).toFixed(2)} m` : 'not surveyed',
      installers: c.label,
      colors: `${p.type[i] || '–'} · ${p.color[i] || 'no colour'}`,
      rows: p.rdev[i] == null ? c.label : rowText(p.rdev[i]),
      steep: t.tube_slope_pct == null ? 'no result' : `tube slope ${t.tube_slope_pct.toFixed(2)} %`,
      flood: p.flood[i] == null ? 'no flood value' : `flood ${p.flood[i].toFixed(2)}${p.mta[i] ? ' · raised' : ''}`,
      floodTracker: t.n_flood ? `${t.n_flood_raised} of ${t.n_flood} flood piles raised` : 'no flood value',
      angle: p.ang[i] == null ? 'no result' : `angle change ${p.ang[i].toFixed(3)}°`,
      value: (() => {
        const f = VALUE_FIELDS[this.field] || VALUE_FIELDS.rev;
        const v = f.get(p, t, i);
        return v == null || !Number.isFinite(v) ? `${f.label}: no value` : `${f.label}: ${Math.abs(v) >= 100 ? v.toFixed(2) : v.toFixed(3)}`;
      })(),
      site: p.inst[i] ? `installed ${String(p.inst[i]).slice(0, 10)}` : p.disp[i] ? `dispatched ${String(p.disp[i]).slice(0, 10)}` : p.zs[i] != null ? `surveyed${p.zdate[i] ? ` ${String(p.zdate[i]).slice(0, 10)}` : ''}` : 'not surveyed yet',
      rowsTracker: t.max_row_dev == null ? c.label : `tracker's worst ${Math.round(Math.abs(t.max_row_dev) * 100)} cm${p.rdev[i] == null ? '' : ` · this pile ${rowText(p.rdev[i])}`}`,
    }[this.mode];
    this.tip.innerHTML = `<b>${esc(p.id[i])}</b><div class="row"><span>Tracker</span><span>${esc(t.tracker)}</span></div><div class="row"><span>Block</span><span>${esc(p.block[i] || '–')}</span></div><div class="row"><span><span class="sw-dot" style="display:inline-block;background:${c.color}"></span></span><span>${esc(detail)}</span></div>`;
    this.tip.hidden = false;
    const tw = this.tip.offsetWidth, th = this.tip.offsetHeight;
    this.tip.style.left = `${Math.min(this.w - tw - 8, sx + 14)}px`;
    this.tip.style.top = `${Math.max(8, Math.min(this.h - th - 8, sy + 14))}px`;
  }

  /**
   * The map as a PNG file (Blob), with its title and legend drawn in. The
   * view on screen is drawn again on its own canvas at `IMAGE_SCALE` times
   * its size (within what browsers can hold), so the file stays sharp when
   * zoomed into or printed, whatever the screen's own resolution.
   */
  async image() {
    const MAX_SIDE = 16000, MAX_PIXELS = 64e6;
    const k = Math.max(1, Math.min(IMAGE_SCALE, MAX_SIDE / this.w, MAX_SIDE / this.h, Math.sqrt(MAX_PIXELS / (this.w * this.h))));
    const out = document.createElement('canvas');
    out.width = Math.round(this.w * k);
    out.height = Math.round(this.h * k);
    const g = out.getContext('2d');
    // Draw the map itself into it, at that scale.
    if (this.frame) { cancelAnimationFrame(this.frame); this.frame = 0; }
    const screen = { ctx: this.ctx, dpr: this.dpr };
    this.ctx = g;
    this.dpr = k;
    try { this.paint(); } finally { Object.assign(this, screen); }
    this.draw();

    // Title and legend, in a box sized to its text.
    g.setTransform(k, 0, 0, k, 0, 0);
    const ink = css('--ink') || '#000';
    const muted = css('--muted') || '#666';
    const title = `${this.modeName()}${this.focusBlock ? ` · block ${this.focusBlock}` : ''} · ${new Date().toISOString().slice(0, 10)}`;
    const rows = this.classes.filter((c, n) => !c.ramp && c.count && !this.hidden.has(n));
    const ramp = this.rampLegend;
    g.textBaseline = 'middle';
    g.font = '600 13px system-ui, sans-serif';
    let width = g.measureText(title).width;
    g.font = '12px system-ui, sans-serif';
    const labels = rows.map((c) => `${c.label}: ${c.count.toLocaleString()}`);
    for (const t of labels) width = Math.max(width, 16 + g.measureText(t).width);
    if (ramp) width = Math.max(width, 220, g.measureText(ramp.title || '').width);
    const boxW = Math.ceil(width) + 16;
    const boxH = 28 + 18 * rows.length + (ramp ? 50 : 0);
    g.fillStyle = css('--surface') || '#fff';
    g.globalAlpha = 0.92;
    g.fillRect(8, 8, boxW, boxH);
    g.globalAlpha = 1;
    g.fillStyle = ink;
    g.font = '600 13px system-ui, sans-serif';
    g.fillText(title, 16, 22);
    g.font = '12px system-ui, sans-serif';
    let y = 36;
    if (ramp) {
      // The colour scale of a continuous colouring, with its ends.
      const grad = g.createLinearGradient(16, 0, 16 + 220, 0);
      ramp.stops.forEach((c, n) => grad.addColorStop(n / (ramp.stops.length - 1), c));
      g.fillStyle = grad;
      g.fillRect(16, y, 220, 10);
      g.fillStyle = ink;
      g.textAlign = 'left';
      g.fillText(String(ramp.lo), 16, y + 20);
      g.textAlign = 'right';
      g.fillText(String(ramp.hi), 236, y + 20);
      g.textAlign = 'left';
      if (ramp.title) {
        g.fillStyle = muted;
        g.font = '11px system-ui, sans-serif';
        g.fillText(ramp.title, 16, y + 36);
        g.font = '12px system-ui, sans-serif';
      }
      y += 50;
    }
    rows.forEach((c, n) => {
      g.fillStyle = c.color;
      g.fillRect(16, y + 18 * n, 10, 10);
      g.fillStyle = ink;
      g.fillText(labels[n], 32, y + 5 + 18 * n);
    });
    return new Promise((resolve) => out.toBlob(resolve, 'image/png'));
  }
}

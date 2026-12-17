import { renderProfile, isMotorPile } from './profile.js';
import { createSync, folderAccessSupported } from './sync.js';
import { visibleColumns, headCells, columnsButton } from './columns.js';
import { renderPlots } from './plots.js';
import { driveWatch, initDriveWatch, watchDriveFolder, resumeDriveWatch, stopDriveWatch } from './drivewatch.js';

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (v, d = 3) => {
  if (v == null || Number.isNaN(v)) return '–';
  const s = Number(v).toFixed(d);
  return /^-0\.?0*$/.test(s) ? s.slice(1) : s;
};
const int = (v) => (v ?? 0).toLocaleString();
// Decimals of calculated values (tops, reveal, cut/fill, set-out): 2 when the
// settings round them to the centimetre. Measured ground keeps 3.
const dc = () => ((cache.summary?.settings?.round_step ?? 0) >= 0.0095 ? 2 : 3);
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);

const STATUS = {
  Compliant: ['good', 'Compliant'],
  Graded: ['warning', 'Graded (cut/fill)'],
  NonCompliant: ['critical', 'Non-compliant'],
  Skipped: ['serious', 'Skipped (< 3 piles)'],
  InvalidInput: ['serious', 'Invalid input'],
  AwaitingSurvey: ['neutral', 'Awaiting elevations'],
  NotRun: ['notrun', 'Not optimised'],
};
const STATUS_ORDER = Object.keys(STATUS);
const STATUS_FILL = { good: 'var(--good)', warning: 'var(--warning)', critical: 'var(--critical)', serious: 'var(--serious)', neutral: 'var(--neutral)', notrun: 'var(--notrun)' };
const statusBadge = (k) => {
  const [cls, label] = STATUS[k] ?? ['neutral', k];
  return `<span class="status st-${cls}"><span class="dot"></span>${esc(label)}</span>`;
};
const KIND = { master: 'Master pile list', survey: 'Field survey', lidar: 'LIDAR / design ground', flood: 'Flood values', amend: 'Master list amendment' };
// Site colour of a pile, as a CSS colour (the master list says e.g. "RED", "LIGHT BLUE").
const siteColor = (c) => String(c || '').trim().toLowerCase().replace(/\s+/g, '');
const swatch = (c) => (c ? `<span class="sw-dot" style="background:${esc(siteColor(c))}" title="${esc(c)}"></span>` : '');

// ---------------------------------------------------------------- API

// Browser version: the engine runs in the page (WebAssembly) instead of the
// desktop program; see browser.js. Set by the browser build's index.html.
const BROWSER = !!window.TRACKER_TOP_BROWSER;
const CONFIG = window.TRACKER_TOP_CONFIG || {};
let browser = null;
let sync = null; // shared database (sync.js)

/** API call answering JSON. Changes are passed on to the shared database. */
async function api(method, url, body, raw = false) {
  const data = await apiCall(method, url, body, raw);
  if (method !== 'GET' && !/api\/(sync\/|export\/block_done)/.test(url)) sync?.changed();
  return data;
}

/** API call answering a file: { bytes, filename }. */
async function apiRaw(method, url, body) {
  if (BROWSER) {
    const r = await browser.request(method, url, body, true);
    if (r.status >= 400) {
      let msg = `error ${r.status}`;
      try { msg = JSON.parse(new TextDecoder().decode(r.body)).error ?? msg; } catch { /* not JSON */ }
      throw new Error(msg);
    }
    return { bytes: new Uint8Array(r.body), filename: r.filename };
  }
  const res = await fetch(url, { method, body, headers: body ? { 'Content-Type': 'application/octet-stream' } : {} })
    .catch((e) => { throw unreachable(e); });
  if (!res.ok) {
    const text = await res.text();
    let msg = text || res.statusText;
    try { msg = JSON.parse(text).error ?? msg; } catch { /* not JSON */ }
    throw new Error(msg);
  }
  const cd = res.headers.get('Content-Disposition') || '';
  const m = cd.match(/filename\*=UTF-8''([^;]+)/i) || cd.match(/filename="([^"]+)"/i);
  return { bytes: new Uint8Array(await res.arrayBuffer()), filename: m ? decodeURIComponent(m[1]) : null };
}

/** Desktop program: the page lost its connection to the program. */
function unreachable(e) {
  return new Error(`The tracker-top program on this computer does not answer (${e.message}): is its black window still open? Start tracker-top.exe again, then reload this page.`);
}

/** Download a GET API file (exports). */
async function downloadUrl(url) {
  if (BROWSER) return browser.download(url);
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function apiCall(method, url, body, raw = false) {
  if (BROWSER) {
    const r = await browser.request(method, url, body, raw);
    const text = new TextDecoder().decode(r.body);
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (r.status >= 400) throw new Error((data && data.error) || text || `error ${r.status}`);
    return data;
  }
  const opts = { method, headers: {} };
  if (body !== undefined) {
    opts.body = raw ? body : JSON.stringify(body);
    opts.headers['Content-Type'] = raw ? 'application/octet-stream' : 'application/json';
  }
  const res = await fetch(url, opts).catch((e) => { throw unreachable(e); });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error((data && data.error) || text || res.statusText);
  return data;
}

function toast(msg, err = false) {
  const el = document.createElement('div');
  el.className = 'msg' + (err ? ' err' : '');
  el.textContent = msg;
  $('#toast').appendChild(el);
  setTimeout(() => el.remove(), err ? 9000 : 5000);
}

const cache = { summary: null, state: null };

/** Heights on the torque tube (ATI OmniTrack) rather than the tops of pile. */
const isTube = () => cache.summary?.settings?.technology === 'tube';
/** Words for the height kept in the window: reveal, or torque-tube height. */
const H = () => (isTube()
  ? { short: 'TTH', name: 'Tube height (TTH)', lower: 'tube height', what: 'Torque-tube height above the ground' }
  : { short: 'Reveal', name: 'Reveal', lower: 'reveal', what: 'Pile height above the ground' });
/** Whether a pile type carries the drive: the project's pile types, else its name. */
function isMotor(type) {
  const t = String(type || '').trim().toLowerCase();
  const r = (cache.summary?.settings?.pile_rules || []).find((x) => x.pile_type.trim().toLowerCase() === t);
  return r ? r.motor : isMotorPile(type);
}
async function loadSummary(force = false) {
  if (!cache.summary || force) cache.summary = await api('GET', 'api/summary');
  return cache.summary;
}
async function loadState(force = false) {
  if (!cache.state || force) cache.state = await api('GET', 'api/state');
  return cache.state;
}
async function refresh() {
  cache.state = null;
  await loadSummary(true);
  updateHeader();
  await show(current, true);
}

function runText(run) {
  if (!run) return '';
  if (!run.run_id) return run.message;
  const c = run.counts || {};
  const parts = STATUS_ORDER.filter((k) => c[k]).map((k) => `${c[k]} ${STATUS[k][1].toLowerCase()}`);
  return `${run.trackers_run} tracker${run.trackers_run === 1 ? '' : 's'} optimised${parts.length ? ': ' + parts.join(', ') : ''}.`;
}

function updateHeader() {
  const s = cache.summary;
  if (!s) return;
  $('#btn-gpkg').title = s.settings.epsg
    ? `GeoPackage for ArcGIS / QGIS (EPSG:${s.settings.epsg}): piles and trackers with all results`
    : 'GeoPackage for ArcGIS / QGIS. Set the coordinate system in Settings > Outputs > ArcGIS export first.';
  const stale = s.summary.stale_trackers;
  const badge = $('#stale-count');
  badge.hidden = !stale;
  badge.textContent = stale;
  $('#btn-optimize').title = stale ? `${stale} trackers have newer elevations or settings than their last result. Shift+click re-optimises every tracker.` : 'Everything is up to date. Shift+click re-optimises every tracker.';
}

// ---------------------------------------------------------------- tabs

let current = 'overview';
const renderers = {};

async function show(tab, rerender = false) {
  let scrollTo = null;
  if (tab === 'history') { tab = 'import'; scrollTo = '#history-card'; rerender = true; }
  if (!renderers[tab]) tab = 'overview';
  const changed = tab !== current;
  current = tab;
  if ($('#dialog').open) $('#dialog').close();
  $$('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  $$('.tab').forEach((s) => s.classList.toggle('active', s.id === `tab-${tab}`));
  if (location.hash !== `#${tab}`) history.replaceState(null, '', `#${tab}`);
  view?.setActive(tab === 'view3d');
  map?.setActive(tab === 'map');
  if (changed || rerender) {
    try { await renderers[tab](); } catch (e) { toast(e.message, true); }
  }
  if (scrollTo) $(scrollTo)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Export menu: closes on a choice or a click elsewhere.
const exportMenu = $('#export-menu');
document.addEventListener('click', (e) => { if (exportMenu.open && !exportMenu.contains(e.target)) exportMenu.open = false; });
exportMenu.addEventListener('click', (e) => { if (e.target.closest('[role="menuitem"]')) exportMenu.open = false; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && exportMenu.open) { exportMenu.open = false; exportMenu.querySelector('summary').focus(); } });

$$('.tabs button').forEach((b) => b.addEventListener('click', () => show(b.dataset.tab)));
window.addEventListener('hashchange', () => show(location.hash.slice(1) || 'overview'));

$('#btn-optimize').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    const run = await api('POST', 'api/optimize', { force: e.shiftKey });
    toast(runText(run));
    await refresh();
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

// ---------------------------------------------------------------- overview

function stackBar(counts, total, thin = false) {
  const segs = STATUS_ORDER.filter((k) => counts[k])
    .map((k) => `<span style="flex:${counts[k]};background:${STATUS_FILL[STATUS[k][0]]}" title="${esc(STATUS[k][1])}: ${int(counts[k])}"></span>`)
    .join('');
  return `<div class="stackbar${thin ? ' thin' : ''}" role="img" aria-label="Tracker status breakdown">${segs || ''}</div>`;
}

renderers.overview = async () => {
  const { summary: s, watch: w0, watch_folder: wf, installers } = await loadSummary(true);
  const inst = Object.fromEntries((installers || []).map((b) => [b.block, b]));
  const watch = BROWSER ? browser.watch : w0;
  const watch_folder = BROWSER ? browser.watch.folder : wf;
  const el = $('#tab-overview');
  if (!s.piles) {
    el.innerHTML = `<div class="card empty">
      <h2>Start with the master pile list</h2>
      <p>The database is empty. Load the original pile list once; it becomes the immutable core that every survey is matched against.</p>
      <ol class="steps">
        <li><b>Import the master pile list</b> (pile ID, Easting, Northing, pile type, colour). A ground elevation column such as <i>Z LIDAR</i> is kept as LIDAR ground.</li>
        <li><b>Import daily survey reports</b>, or point the watch folder at your Trimble Connect Sync folder in Settings.</li>
        <li>Trackers are <b>optimised automatically</b> once every pile has an elevation. Read the results, look at the 3D view, export to Excel.</li>
      </ol>
      <button class="btn primary" id="go-import">Go to Import</button>
    </div>`;
    $('#go-import').addEventListener('click', () => show('import'));
    return;
  }
  const st = s.tracker_status;
  const done = (st.Compliant || 0) + (st.Graded || 0);
  const lastRun = s.last_run;
  const ls = s.last_survey;
  const settings = cache.summary.settings;
  const events = (watch.events || []).slice(0, 3).map((e) => `<li>${e.accepted ? '<span class="pill ok">✓</span>' : '<span class="pill bad">✕</span>'} <b>${esc(e.file)}</b> <span class="muted">${esc(e.at)}</span></li>`).join('');
  const metric = (label, value, sub = '', extra = '') => `<div class="metric"${extra}><span class="m-label">${label}</span><span class="m-value">${value}</span>${sub ? `<span class="m-sub">${sub}</span>` : ''}</div>`;
  const alert = (go, label, n, sub, tone) => `<button type="button" class="alert-row${n ? ` tone-${tone}` : ''}" data-go="${go}"${n ? '' : ' disabled'}><span class="a-count">${int(n)}</span><span class="a-text"><b>${label}</b><small>${sub}</small></span>${n ? '<span class="a-go" aria-hidden="true">→</span>' : ''}</button>`;
  const surveyed = pct(s.piles_surveyed, s.piles);
  el.innerHTML = `
    <div class="hero card">
      <div class="hero-main">
        <div class="eyebrow">Trackers with a valid top of pile</div>
        <div class="hero-value">${pct(done, s.trackers)}<span>%</span></div>
        <div class="ink2">${int(done)} of ${int(s.trackers)} trackers · ${int(s.piles)} piles in ${s.blocks.length} block${s.blocks.length === 1 ? '' : 's'}</div>
      </div>
      <div class="hero-bar">
        ${stackBar(st, s.trackers)}
        <div class="legend">${STATUS_ORDER.filter((k) => st[k]).map((k) => `<span class="item"><span class="sw" style="background:${STATUS_FILL[STATUS[k][0]]}"></span>${esc(STATUS[k][1])} <b>${int(st[k])}</b></span>`).join('')}</div>
      </div>
    </div>
    <div class="grid cols-3 groups">
      <div class="card group">
        <h3>Ground elevations</h3>
        <div class="progress-line"><div class="mini-bar"><span style="width:${surveyed}%"></span></div><b>${surveyed}%</b></div>
        <div class="metrics">
          ${metric('Surveyed', int(s.piles_surveyed), 'piles')}
          ${metric('LIDAR only', int(s.piles_lidar_only), 'not surveyed yet')}
          ${s.piles_no_elevation ? metric('No elevation', int(s.piles_no_elevation), 'trackers wait for these') : ''}
        </div>
      </div>
      <div class="card group" title="${isTube() ? 'Torque tube' : 'Top of pile'} above the ground elevation in use, over every pile with a result">
        <h3>${H().name}</h3>
        <div class="big-figure">${s.reveal_mean == null ? '–' : fmt(s.reveal_mean, 3)}<span> m average</span></div>
        <div class="metrics">
          ${s.reveal_mean == null ? '<p class="muted">No results yet.</p>' : `${metric('Range', `${fmt(s.reveal_min, 2)} – ${fmt(s.reveal_max, 2)} m`, `${int(s.piles_with_result)} piles`)}
          ${s.reveal_mean_survey != null && s.reveal_mean_survey !== s.reveal_mean ? metric('Surveyed piles', `${fmt(s.reveal_mean_survey, 3)} m`, 'average') : ''}`}
        </div>
      </div>
      <div class="card group">
        <h3>To look at</h3>
        <div class="alerts">
          ${alert('stale', 'Out of date', s.stale_trackers, s.stale_trackers ? 'click Optimise to update' : 'all results current', 'warn')}
          ${alert('NonCompliant', 'Non-compliant', st.NonCompliant || 0, 'limits cannot be met', 'bad')}
          ${alert('Graded', 'Need cut/fill', st.Graded || 0, 'graded trackers', 'warn')}
          ${alert('steep', 'Steep trackers', s.steep_trackers, `tube slope above ${settings?.slope_warn_pct ?? 6}%`, 'warn')}
          ${s.piles_with_flood ? alert('flood', 'Raised for flood', s.piles_flood_raised, `piles, of ${int(s.piles_with_flood)} with a flood value`, 'info') : ''}
        </div>
      </div>
    </div>
    <div class="card">
      <div class="card-head"><h2>Progress by block</h2><div class="head-tools"><span class="muted">Click a block for its trackers</span><span id="blocks-cols"></span></div></div>
      <div class="table-wrap"><table id="blocks-table"></table></div>
    </div>
    <div class="card activity">
      <div class="act"><div class="act-head"><h3>Last survey import</h3><a href="#history">History</a></div>
        ${ls ? `<p><b>${esc(ls.file_name)}</b></p><p class="ink2">Survey of ${esc(ls.survey_date || '–')} · imported ${esc(ls.imported_at)}<br>${int(ls.rows_used)} piles updated · ${int(ls.rows_rejected)} skipped</p>` : '<p class="muted">No field survey imported yet.</p>'}
      </div>
      <div class="act"><div class="act-head"><h3>Last optimisation</h3></div>
        ${lastRun ? `<p class="ink2">${esc(lastRun.created_at)} · ${esc(lastRun.trigger)}</p><p>${esc(runText(lastRun))}</p>` : '<p class="muted">Not run yet.</p>'}
      </div>
      <div class="act"><div class="act-head"><h3>Shared database</h3><a href="#settings" data-settings="database">Settings</a></div><div id="ov-share"></div></div>
      <div class="act"><div class="act-head"><h3>Watch folder</h3><a href="#settings" data-settings="survey">Settings</a></div>
        ${watch_folder ? `<p class="mono" style="word-break:break-all">${esc(watch_folder)}</p><p class="ink2">${watch.error ? `<span style="color:var(--critical-text)">${esc(watch.error)}</span>` : `Last scan ${esc(watch.last_scan || 'pending')}`}</p>${events ? `<ul class="findings">${events}</ul>` : ''}` : (driveWatch.folder ? '' : '<p class="muted">Off.</p>')}
        ${driveWatch.folder ? `<p><b>Google Drive: ${esc(driveWatch.folder)}</b></p><p class="ink2">${driveWatch.error ? `<span style="color:var(--critical-text)">${esc(driveWatch.error)}</span>` : `Last check ${esc(driveWatch.last_scan || 'pending')}`}</p>` : ''}
      </div>
    </div>`;
  const drawBlocks = () => {
    const cols = visibleColumns('blocks', BLOCK_COLS);
    $('#blocks-table').innerHTML = `<thead><tr>${headCells(cols)}</tr></thead><tbody>${s.blocks.map((b) => `<tr class="clickable" data-block="${esc(b.block)}">${cols.map((c) => `<td class="${c.cls || ''}">${c.cell(b, inst[b.block])}</td>`).join('')}</tr>`).join('')}</tbody>`;
  };
  drawBlocks();
  $('#blocks-cols').appendChild(columnsButton('blocks', BLOCK_COLS, drawBlocks));
  $('#blocks-table').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-block]');
    if (tr && !e.target.closest('a,button,label,input')) openResults({ block: tr.dataset.block });
  });
  $('#blocks-table').addEventListener('change', (e) => {
    const box = e.target.closest('[data-issue]');
    if (!box) return;
    const block = box.dataset.issue;
    if (box.checked) { setIssued(block, true).catch((err) => { box.checked = false; toast(err.message, true); }); return; }
    box.checked = true; // until confirmed
    const aligned = cache.summary?.settings?.align_rows;
    openDialog(`<h2>Untick block ${esc(block)}?</h2><p class="ink2" style="margin-top:8px">Block ${esc(block)} will no longer count as issued to the installers.${aligned ? ' Its tops may then change: they are aligned with the neighbouring rows again.' : ' With neighbouring rows aligned (Settings), its tops could then change.'}</p>`,
      [['Cancel', null], ['Untick', async () => { await setIssued(block, false); }, 'danger']]);
  });
  $$('[data-go]', el).forEach((b) => b.addEventListener('click', () => {
    const g = b.dataset.go;
    openResults(g === 'stale' || g === 'steep' || g === 'flood' ? { [g]: true } : { status: g });
  }));
  $$('[data-settings]', el).forEach((a) => a.addEventListener('click', () => { settingsGroup = a.dataset.settings; }));
  renderShareSummary();
};

/** A block's progress: bar, percentage, and how many piles of how many. */
const progressCell = (n, of, kind) => `<div class="bar-pair" title="${int(n)} of ${int(of)} piles"><div class="mini-bar ${kind}"><span style="width:${pct(n, of)}%"></span></div><span class="num">${pct(n, of)}%</span></div>`;

const BLOCK_COLS = [
  { key: 'block', label: 'Block', fixed: true, cell: (b) => `<b>${esc(b.block || '(none)')}</b>` },
  { key: 'trackers', label: 'Trackers', cls: 'num', cell: (b) => int(b.trackers) },
  { key: 'piles', label: 'Piles', cls: 'num', cell: (b) => int(b.piles) },
  { key: 'surveyed', label: 'Surveyed', cls: 'bar-cell', tip: 'Piles with a field survey', cell: (b) => progressCell(b.surveyed, b.piles, 'survey') },
  { key: 'dispatched', label: 'Dispatched', cls: 'bar-cell', tip: 'Piles ticked as dispatched to the field (Production tab)', cell: (b) => progressCell(b.dispatched, b.piles, 'dispatch') },
  { key: 'installed', label: 'Installed', cls: 'bar-cell', tip: 'Piles ticked as installed (Production tab)', cell: (b) => progressCell(b.installed, b.piles, 'install') },
  { key: 'status', label: 'Status', cls: 'bar-cell', cell: (b) => stackBar(b.counts, b.trackers, true) },
  { key: 'Compliant', label: 'Compliant', cls: 'num', cell: (b) => int(b.counts.Compliant || 0) },
  { key: 'Graded', label: 'Graded', cls: 'num', cell: (b) => int(b.counts.Graded || 0) },
  { key: 'NonCompliant', label: 'Non-compliant', cls: 'num', cell: (b) => (b.counts.NonCompliant ? `<span class="bad-num">${int(b.counts.NonCompliant)}</span>` : '0') },
  { key: 'AwaitingSurvey', label: 'Awaiting', cls: 'num', hidden: true, cell: (b) => int(b.counts.AwaitingSurvey || 0) },
  { key: 'reveal', get label() { return `Avg ${H().lower} (m)`; }, cls: 'num', get tip() { return `Mean ${H().lower} of the block's piles with a result`; }, cell: (b) => (b.reveal_mean == null ? '–' : fmt(b.reveal_mean, 3)) },
  { key: 'installers', label: "Installers' file", tip: 'Excel file for the installers, written to the shared folder once the block is complete', cell: (b, inst) => installerCell(inst) },
  { key: 'issued', label: 'Issued', tip: 'Tick once the block is issued to the installers: its tops then stay as they are when neighbouring rows are aligned', cell: (b, inst) => (inst ? `<label class="issue-tick" title="${inst.issued ? `Issued ${esc(inst.issued.at.slice(0, 10))} by ${esc(inst.issued.by)}` : 'Not issued'}"><input type="checkbox" data-issue="${esc(b.block)}"${inst.issued ? ' checked' : ''} aria-label="Block ${esc(b.block)} issued to the installers">${inst.issued ? `<span class="muted">${esc(inst.issued.at.slice(0, 10))}</span>` : ''}</label>` : '') },
];

/** Tick or untick a block as issued to the installers. */
async function setIssued(block, issued) {
  const by = sync?.state.name || '';
  const run = await api('PUT', 'api/blocks/issued', { block, issued, by });
  toast(issued ? `Block ${block} marked as issued to the installers.` : `Block ${block} is no longer marked as issued.`);
  if (run.run?.run_id) toast(runText(run.run));
  await refresh();
}

/** Results tab with some filters set (from the Overview). */
async function openResults(f) {
  $('#f-search').value = '';
  $('#f-block').value = f.block ?? '';
  $('#f-status').value = f.status ?? '';
  $('#f-stale').checked = !!f.stale;
  $('#f-flood').checked = !!f.flood;
  $('#f-steep').checked = !!f.steep;
  await show('results', true);
  if (f.block != null) $('#f-block').value = f.block;
  if (f.status) $('#f-status').value = f.status;
  rs.limit = 400;
  drawTrackerTable();
}

function installerCell(b) {
  if (!b) return '';
  const last = b.last_export;
  if (b.needs_export) {
    const where = sync?.state.target ? 'written at the next sync' : 'connect a shared folder to send it';
    const settings = cache.summary?.settings;
    return settings && !settings.auto_export
      ? `<span class="muted" title="Turned off in Settings > Installers' files">ready${last ? ` (rev ${b.next_revision})` : ''}</span>`
      : `<span class="pill ok" title="${esc(where)}">ready${last ? ` · rev ${b.next_revision}` : ''}</span>`;
  }
  if (last) return `<span title="${esc(last.file_name)}, ${esc(last.exported_at)} by ${esc(last.exported_by)}">✓ rev ${last.revision} <span class="muted">${esc(last.exported_at.slice(0, 10))}</span></span>`;
  const waiting = b.surveyed < b.piles ? `${int(b.piles - b.surveyed)} piles not surveyed yet`
    : b.current < b.trackers ? `${int(b.trackers - b.current)} trackers to optimise`
      : b.waiting;
  return `<span class="muted"${b.ok < b.trackers ? ` title="${esc(b.waiting)}"` : ''}>${esc(waiting)}</span>`;
}

// ---------------------------------------------------------------- shared database

const utcText = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(+d) ? iso : d.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
};

/** One line on the state of the shared database: [css class, text]. */
function shareState() {
  const st = sync?.state;
  if (!st?.target) return ['off', 'Not shared'];
  if (st.phase === 'needs-permission') return ['warn', st.mode === 'drive' ? 'Sign in to Google Drive' : 'Reconnect the shared folder'];
  if (st.phase === 'conflict') return ['bad', 'Conflict: choose which database to keep'];
  if (st.phase === 'error') return ['bad', 'Sync problem'];
  if (st.phase === 'working') return ['busy', 'Syncing…'];
  if (!st.status) return ['busy', 'Checking…'];
  if (st.status.dirty) return ['warn', 'Changes not in the shared copy yet'];
  return ['ok', 'In step with the shared copy'];
}

function renderSyncChip() {
  const chip = $('#sync-chip');
  const st = sync?.state;
  if (!st?.target) { chip.hidden = true; return; }
  const [cls, text] = shareState();
  chip.hidden = false;
  chip.className = `sync-chip ${cls}`;
  chip.textContent = cls === 'ok' ? '☁ In step' : `☁ ${text}`;
  chip.title = `${st.target.label}${st.lastCheck ? ` · checked ${st.lastCheck.toLocaleTimeString()}` : ''}${st.message ? `\n${st.message}` : ''}`;
}

$('#sync-chip').addEventListener('click', async () => {
  if (sync?.state.phase === 'needs-permission') {
    try { await sync.reconnect(); } catch (e) { toast(e.message, true); }
  } else {
    settingsGroup = 'database';
    await show('settings');
    showSettingsGroup('database');
    $('#share-card')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
});

function renderShareSummary() {
  const el = $('#ov-share');
  if (!el) return;
  const st = sync?.state;
  const [cls, text] = shareState();
  if (!st?.target) {
    el.innerHTML = '<p class="muted">Off. Share one database between computers and the browser version through Google Drive: Settings &gt; Database.</p>';
    return;
  }
  const status = st.status;
  el.innerHTML = `<p><span class="sync-dot ${cls}"></span><b>${esc(text)}</b></p>
    <p class="ink2" style="margin-top:4px">${esc(st.target.label)}<br>${status?.saved_by ? `Last saved by ${esc(status.saved_by)}, ${esc(utcText(status.saved_at))}` : ''}</p>
    ${st.message && cls !== 'ok' ? `<p class="ink2" style="margin-top:4px">${esc(st.message)}</p>` : ''}`;
}

function renderShareCard() {
  const st = sync.state;
  const [cls, text] = shareState();
  $('#share-pill').innerHTML = `<span class="sync-dot ${cls}"></span>${esc(text)}`;
  const body = $('#share-body');
  const nameField = `<label class="field" style="max-width:420px"><span>Name of this computer, shown to the others as who saved</span>
      <input type="text" id="share-name" value="${esc(st.name)}" placeholder="e.g. Site office laptop" maxlength="60"></label>`;
  if (!st.target) {
    const clientId = st.drive.clientId || CONFIG.googleClientId || '';
    body.innerHTML = `
      <p class="ink2">One database for everyone, kept in a shared folder: the desktop program and the browser version, on this computer or any other, all use it. Each computer keeps its own copy and exchanges it with the shared folder after every change, and every minute or so; changes made at the same time on two computers are merged. No server is involved.</p>
      <div style="margin-top:12px">${nameField}</div>
      <div class="grid cols-2" style="margin-top:14px">
        <div class="option">
          <h3>Folder on this computer</h3>
          <p class="ink2">With <b>Google Drive for desktop</b> installed, choose a folder in your Google Drive, for example <span class="mono">G:\My Drive\Tracker-top</span> or a shared drive. Also works with OneDrive or a network drive. Edge or Chrome.</p>
          <button type="button" class="btn primary" id="share-folder"${folderAccessSupported() ? '' : ' disabled title="Needs Microsoft Edge or Google Chrome"'}>Choose the shared folder…</button>
        </div>
        <div class="option">
          <h3>Google Drive online</h3>
          <p class="ink2">Nothing to install: sign in with Google. Paste the link of the shared Drive folder (open the folder in Drive and copy the address).${clientId ? '' : ' Needs a Google “OAuth client ID” for this web address, created once (README, Shared database).'}</p>
          <label class="field"><span>Drive folder link</span><input type="text" id="share-link" placeholder="https://drive.google.com/drive/folders/…" value="${st.drive.folderId ? `https://drive.google.com/drive/folders/${esc(st.drive.folderId)}` : ''}"></label>
          <label class="field"><span>Folder name, as shown here</span><input type="text" id="share-folder-name" placeholder="Tracker-top" value="${esc(st.drive.folderName)}"></label>
          <label class="field"${CONFIG.googleClientId ? ' hidden' : ''}><span>OAuth client ID</span><input type="text" id="share-client" value="${esc(clientId)}" placeholder="….apps.googleusercontent.com"></label>
          <button type="button" class="btn" id="share-drive">Connect to Google Drive</button>
        </div>
      </div>`;
    const name = () => {
      const n = $('#share-name').value.trim();
      if (!n) { $('#share-name').focus(); throw new Error('Give this computer a name first (shown as who saved).'); }
      return n;
    };
    $('#share-folder').addEventListener('click', async () => {
      try {
        await sync.connectFolder(name());
        toast(`Sharing through ${sync.state.target.label}.`);
      } catch (e) { if (e.name !== 'AbortError') toast(e.message, true); }
      renderShareCard();
    });
    $('#share-drive').addEventListener('click', async () => {
      try {
        await sync.connectDrive(name(), $('#share-client').value, $('#share-link').value, $('#share-folder-name').value);
        toast(`Sharing through ${sync.state.target.label}.`);
      } catch (e) { toast(e.message, true); }
      renderShareCard();
    });
    return;
  }
  const status = st.status;
  body.innerHTML = `
    <div class="kv">
      <div><span>Shared copy</span><b>${esc(st.target.label)}</b></div>
      <div><span>This computer</span><b>${esc(st.name || 'unnamed')}</b></div>
      <div><span>Last saved to the shared folder</span><b>${(() => {
        const by = status?.saved_by ?? st.lastReport?.saved_by;
        const at = status?.saved_by ? status.saved_at : st.lastReport?.saved_at;
        return by ? `${esc(by)}, ${esc(utcText(at))}` : '–';
      })()}</b></div>
      <div><span>Last check</span><b>${st.lastCheck ? st.lastCheck.toLocaleTimeString() : '–'}</b></div>
    </div>
    ${st.phase === 'conflict' ? `<div class="conflict">
        <p><b>The shared database and this computer's cannot be merged.</b></p>
        <p class="ink2" style="margin:4px 0 10px">${esc(st.message)}</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn primary" id="share-use">Use the shared database</button>
          <button type="button" class="btn danger" id="share-replace">Replace it with this computer's</button>
        </div>
        <p class="muted" style="margin-top:8px;font-size:12.5px">Either way, the database that is replaced is first kept as a copy in the shared folder.</p>
      </div>` : ''}
    ${st.phase === 'error' ? `<p style="color:var(--critical-text);margin-bottom:8px">${esc(st.message)}</p>` : ''}
    ${st.phase === 'needs-permission' ? `<p class="stale" style="margin-bottom:8px">${st.mode === 'drive' ? 'Sign in to Google Drive to continue (Google asks again after an hour or after a reload).' : 'The browser asks for your permission again before it uses the shared folder after a reload (choose “Allow on every visit” when offered).'}</p>` : ''}
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end">
      ${st.phase === 'needs-permission' ? '<button type="button" class="btn primary" id="share-reconnect">Reconnect</button>' : '<button type="button" class="btn" id="share-now">Sync now</button>'}
      ${nameField}
      <button type="button" class="btn danger" id="share-off">Stop sharing on this computer</button>
    </div>
    <p class="muted" style="margin-top:10px;font-size:12.5px">The shared file is <span class="mono">tracker-top.db</span> in that folder; don't open or edit it there. Google Drive keeps its earlier versions (in Drive: right-click the file &gt; File information &gt; Manage versions).</p>`;
  $('#share-now')?.addEventListener('click', () => sync.sync('manual'));
  $('#share-reconnect')?.addEventListener('click', async () => { try { await sync.reconnect(); } catch (e) { toast(e.message, true); } });
  $('#share-name').addEventListener('change', (e) => sync.rename(e.target.value));
  $('#share-off').addEventListener('click', () => openDialog('<h2>Stop sharing on this computer?</h2><p class="ink2" style="margin-top:8px">This computer keeps its copy of the database and stops exchanging it with the shared folder. The shared copy and the other computers are not affected.</p>',
    [['Cancel', null], ['Stop sharing', async () => { await sync.disconnect(); toast('No longer shared on this computer.'); }, 'danger']]));
  $('#share-use')?.addEventListener('click', () => openDialog('<h2>Use the shared database?</h2><p class="ink2" style="margin-top:8px">This computer\'s database is saved in the shared folder as a copy, then replaced by the shared one.</p>',
    [['Cancel', null], ['Use the shared one', async () => { await sync.useShared(); }, 'danger']]));
  $('#share-replace')?.addEventListener('click', () => openDialog('<h2>Replace the shared database?</h2><p class="ink2" style="margin-top:8px">The shared database is saved in the folder as a copy, then replaced by this computer\'s. The other computers then get this one (a computer with its own unsaved changes will report the same conflict).</p>',
    [['Cancel', null], ['Replace it', async () => { await sync.replaceShared(); toast('The shared database now is this computer\'s.'); }, 'danger']]));
}

// ---------------------------------------------------------------- import

function renderReport(rep, run, head) {
  const ok = rep.accepted;
  const [pillCls, pillText] = head || (ok ? ['ok', '✓ Imported'] : ['bad', '✕ Not imported']);
  const lvl = { error: ['✕', 'lvl-error'], warning: ['!', 'lvl-warning'], info: ['i', 'lvl-info'] };
  const findings = (rep.findings || []).map((f) => {
    const [icon, cls] = lvl[f.level] || ['·', ''];
    const ex = f.examples?.length ? `<details><summary>${f.count > f.examples.length ? `First ${f.examples.length} of ${int(f.count)}` : 'Details'}</summary>${f.examples.map(esc).join('<br>')}</details>` : '';
    return `<li><span class="lvl ${cls}" aria-label="${f.level}">${icon}</span>${esc(f.message)}${f.count > 1 ? ` <span class="muted">× ${int(f.count)}</span>` : ''}${ex}</li>`;
  }).join('');
  const cols = Object.entries(rep.columns || {}).map(([k, v]) => `${esc(k)} ← “${esc(v)}”`).join(' · ');
  return `<div class="report">
    <div class="report-head">
      <span class="pill ${pillCls}">${pillText}</span>
      <b>${esc(rep.file_name)}</b>
      <span class="muted">${esc(KIND[rep.kind] || rep.kind)}${rep.import_id ? ` · import #${rep.import_id}` : ''}${rep.survey_date ? ` · dated ${esc(rep.survey_date)} (${esc(rep.survey_date_source)})` : ''}</span>
    </div>
    ${rep.rows_total ? `<div class="kv"><div><span>Rows read</span><b>${int(rep.rows_total)}</b></div><div><span>Used</span><b>${int(rep.rows_used)}</b></div><div><span>Skipped</span><b>${int(rep.rows_rejected)}</b></div></div>` : ''}
    ${cols ? `<div class="cols">Columns: ${cols}</div>` : ''}
    ${findings ? `<ul class="findings">${findings}</ul>` : ''}
    ${run ? `<p style="margin-top:10px"><b>Optimisation:</b> ${esc(runText(run))}</p>` : ''}
  </div>`;
}

const fileInput = $('#file-input');
let pendingKind = 'survey';
$$('.drop').forEach((d) => {
  const kind = d.dataset.kind;
  const open = () => { pendingKind = kind; fileInput.multiple = kind !== 'master'; fileInput.value = ''; fileInput.click(); };
  d.addEventListener('click', open);
  d.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  d.addEventListener('dragover', (e) => { e.preventDefault(); d.classList.add('over'); });
  d.addEventListener('dragleave', () => d.classList.remove('over'));
  d.addEventListener('drop', (e) => {
    e.preventDefault();
    d.classList.remove('over');
    importFiles(kind, [...e.dataTransfer.files]);
  });
});
fileInput.addEventListener('change', () => importFiles(pendingKind, [...fileInput.files]));

async function importFiles(kind, files) {
  if (!files.length) return;
  const out = $('#import-results');
  const date = kind === 'master' ? '' : $('#survey-date').value;
  for (const file of files) {
    const slot = document.createElement('div');
    slot.className = 'report';
    slot.innerHTML = `<span class="spinner"></span> Importing <b>${esc(file.name)}</b>…`;
    out.prepend(slot);
    try {
      const body = await file.arrayBuffer();
      const q = new URLSearchParams({ kind, name: file.name, date });
      const res = await api('POST', `api/import?${q}`, body, true);
      slot.outerHTML = renderReport(res.report, res.run);
      if (res.report.accepted) toast(`${file.name}: imported. ${runText(res.run)}`);
      else toast(`${file.name}: not imported, see the report.`, true);
    } catch (e) {
      slot.innerHTML = `<span class="pill bad">✕ Failed</span> <b>${esc(file.name)}</b>: ${esc(e.message)}`;
    }
  }
  cache.state = null;
  await loadSummary(true);
  updateHeader();
  renderMasterLock();
}

function renderMasterLock() {
  const s = cache.summary?.summary;
  const el = $('#master-lock');
  if (!s || !s.piles) { el.hidden = true; $('#amend-box').hidden = true; return; }
  el.hidden = false;
  el.innerHTML = `<span aria-hidden="true">🔒</span><div><b>${int(s.piles)} piles loaded</b> in ${int(s.trackers)} trackers. Their positions and trackers cannot be changed; a new file can only add piles that are not in it yet. Pile types and colours can be corrected with an amendment.</div>`;
  $('#amend-box').hidden = false;
  $('#flood-count').textContent = s.piles_with_flood ? `${int(s.piles_with_flood)} piles have a value` : 'not loaded yet';
}

renderers.import = async () => {
  await loadSummary();
  renderMasterLock();
  await Promise.all([renderHistory(), renderAmendments()]);
};

// ---------------------------------------------------------------- master list amendments

/** What an amendment changes: one row per field and change, with its piles. */
function renderChanges(a) {
  if (!a.changes?.length) return '';
  return `<div class="kv"><div><span>Piles changed</span><b>${int(a.piles_changed)}</b></div><div><span>Trackers</span><b>${int(a.trackers_changed)}</b></div><div><span>Re-optimised</span><b>${int(a.trackers_reoptimised)}</b></div></div>
    <div class="table-wrap"><table class="changes"><thead><tr><th>Field</th><th>Change</th><th class="num">Piles</th><th>Which</th></tr></thead><tbody>${a.changes.map((c) => `<tr>
      <td>${esc(c.label)}</td>
      <td>${esc(c.from || '(empty)')} <span class="arrow">→</span> <b>${esc(c.to)}</b></td>
      <td class="num">${int(c.piles)}</td>
      <td><details><summary>${c.piles > c.examples.length ? `First ${c.examples.length}` : 'List'}</summary>${c.examples.map(esc).join(', ')}</details></td>
    </tr>`).join('')}</tbody></table></div>`;
}

$('#amend-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  let body, pre;
  try {
    body = await file.arrayBuffer();
    pre = await api('POST', `api/amend/preview?${new URLSearchParams({ name: file.name })}`, body, true);
  } catch (err) { toast(`${file.name}: ${err.message}`, true); return; }
  const head = pre.can_apply ? ['ok', 'Preview: nothing changed yet'] : ['bad', '✕ Cannot be applied'];
  const html = `<h2>Amend the master list</h2>
    ${renderReport(pre.report, null, head)}
    ${renderChanges(pre)}
    ${pre.can_apply ? `<p class="ink2" style="margin:12px 0 8px">Positions, trackers and blocks stay as they are. Every change is kept with its value before; the amendment can be voided later to bring those values back.</p>
    <label class="field"><span>Reason (kept with the amendment)</span><textarea id="amend-reason" rows="2" style="width:100%"></textarea></label>` : ''}`;
  openDialog(html, pre.can_apply ? [['Cancel', null], ['Apply the amendment', async () => {
    const reason = $('#amend-reason').value.trim();
    if (!reason) { toast('Give a reason.', true); return false; }
    const q = new URLSearchParams({ name: file.name, reason, by: sync?.state.name || '' });
    const res = await api('POST', `api/amend?${q}`, body, true);
    if (!res.amendment.report.accepted) {
      toast(`${file.name}: not applied, see the report.`, true);
      $('#import-results').insertAdjacentHTML('afterbegin', renderReport(res.amendment.report, null, ['bad', '✕ Not applied']));
      return true;
    }
    toast(`Master list amended: ${int(res.amendment.piles_changed)} piles. ${runText(res.run)}`);
    await refresh();
    return true;
  }, 'primary']] : [['Close', null]]);
});

let amendList = [];
async function renderAmendments() {
  amendList = await api('GET', 'api/amendments');
  const card = $('#amend-card');
  card.hidden = !amendList.length;
  if (!amendList.length) return;
  const table = $('#amend-table');
  table.innerHTML = `<thead><tr><th class="num">#</th><th>File</th><th>Applied</th><th>By</th><th>Reason</th><th class="num">Piles</th><th>Status</th><th></th></tr></thead>
    <tbody>${amendList.map((r) => `<tr class="${r.voided_at ? 'void' : ''}">
      <td class="num">${r.amend_id}</td><td>${esc(r.file_name)}</td><td class="muted">${esc(r.amended_at)}</td><td>${esc(r.by)}</td><td>${esc(r.reason)}</td>
      <td class="num">${int(r.piles_changed)}</td>
      <td class="keep">${r.voided_at ? `<span class="pill void" title="${esc(r.void_reason)}">Void · ${esc(r.voided_at.slice(0, 10))}</span>` : '<span class="pill ok">In use</span>'}</td>
      <td class="keep nowrap"><button class="btn small" data-amend="${r.amend_id}">Changes</button>
        ${r.voided_at ? '' : `<button class="btn small danger" data-amend-void="${r.amend_id}">Void…</button>`}</td>
    </tr>`).join('')}</tbody>`;
  $$('[data-amend]', table).forEach((b) => b.addEventListener('click', async () => {
    const r = await api('GET', `api/amendments/${b.dataset.amend}`);
    const d = r.detail;
    openDialog(`<h2>Amendment #${r.amend_id}</h2>
      <p class="ink2" style="margin:6px 0">${esc(r.file_name)} · ${esc(r.amended_at)}${r.by ? ` · ${esc(r.by)}` : ''}<br>Reason: ${esc(r.reason)}</p>
      ${d ? renderChanges(d) : ''}
      ${r.voided_at ? `<p style="margin-top:12px" class="ink2"><b>Voided</b> on ${esc(r.voided_at)}: ${esc(r.void_reason)}</p>` : ''}`, [['Close', null]]);
  }));
  $$('[data-amend-void]', table).forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.amendVoid;
    const row = amendList.find((r) => String(r.amend_id) === id);
    openDialog(`<h2>Void amendment #${id}?</h2>
      <p class="ink2" style="margin:8px 0 12px">${esc(row.file_name)}: its ${int(row.piles_changed)} piles get back the values they had before it (or what a later amendment gives them), and affected trackers are re-optimised. The amendment stays in the history and voiding cannot be undone, but the file can be applied again.</p>
      <label class="field"><span>Reason (kept in the history)</span><textarea id="amend-void-reason" rows="2" style="width:100%"></textarea></label>`,
    [['Cancel', null], ['Void amendment', async () => {
      const reason = $('#amend-void-reason').value.trim();
      if (!reason) { toast('Give a reason.', true); return false; }
      const res = await api('POST', `api/amendments/${id}/void`, { reason });
      toast(`Amendment #${id} voided. ${runText(res.run)}`);
      await refresh();
      return true;
    }, 'danger']]);
  }));
}

// ---------------------------------------------------------------- results

const rs = { sort: 'tracker', dir: 1, limit: 400, selected: null };

function trackerRowsFor(state, t) {
  const p = state.piles;
  const rows = [];
  let s = 0;
  for (let i = t.first_pile; i < t.first_pile + t.n_piles; i++) {
    if (i > t.first_pile) s += Math.hypot(p.e[i] - p.e[i - 1], p.n[i] - p.n[i - 1]);
    rows.push({ i, id: p.id[i], s, z: p.z[i], zs: p.zs[i], zl: p.zl[i], ng: p.ng[i], top: p.top[i], line: p.line[i], nom: p.nom[i], wlo: p.wlo[i], whi: p.whi[i], motor: isMotor(p.type[i]), rev: p.rev[i], ang: p.ang[i], cf: p.cf[i], zsrc: p.zsrc[i], flvl: p.flvl[i], mintop: p.mintop[i], mta: p.mta[i], type: p.type[i], e: p.e[i], n: p.n[i] });
  }
  return rows;
}

function fillSelect(sel, values, allLabel, labels = {}) {
  const prev = sel.value;
  sel.innerHTML = `<option value="">${allLabel}</option>` + values.map(([v, n]) => `<option value="${esc(v)}">${esc(labels[v] ?? v)}${n != null ? ` (${int(n)})` : ''}</option>`).join('');
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
}

const natural = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });

/** The tracker's profile over the whole window, with pile numbers. */
function openProfileFull(t) {
  const settings = cache.summary.settings;
  const rows = trackerRowsFor(cache.state, t);
  const ov = document.createElement('div');
  ov.className = 'profile-full';
  ov.setAttribute('role', 'dialog');
  ov.setAttribute('aria-label', `Profile of ${t.tracker}`);
  ov.innerHTML = `<div class="pf-head"><h2>${esc(t.tracker)}</h2>${statusBadge(t.status)}
      <span class="muted">${t.n_piles} piles · ${esc(t.tracker_type || '')} · max angle change ${fmt(t.max_angle_deg, 3)}° · max cut/fill ${fmt(t.max_cut_fill, dc())} m</span>
      <button class="btn" data-close style="margin-left:auto">Close (Esc)</button></div>
    <div class="pf-body"></div>`;
  document.body.appendChild(ov);
  const body = ov.querySelector('.pf-body');
  const draw = () => renderProfile(body, rows, settings, { height: Math.max(320, body.clientHeight - 40), labels: true });
  const close = () => {
    window.removeEventListener('resize', draw);
    document.removeEventListener('keydown', onKey);
    if (document.fullscreenElement === ov) document.exitFullscreen().catch(() => {});
    ov.remove();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  ov.querySelector('[data-close]').addEventListener('click', close);
  document.addEventListener('keydown', onKey);
  window.addEventListener('resize', draw);
  ov.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) close(); });
  // True full screen where the browser allows it; the window-filling view otherwise.
  ov.requestFullscreen?.().catch(() => {}).finally(draw);
  draw();
}

/** Design heights of the rows from the master list, if it gives them. */
function rowHeights() {
  const nom = cache.state?.piles?.nom;
  if (!nom) return [];
  return [...new Set(nom.filter((v) => v != null).map((v) => Math.round(v * 100) / 100))].sort((a, b) => a - b);
}

/** The design limits from the settings, at the top of the Results tab. */
function renderLimits() {
  const s = cache.summary?.settings;
  if (!s) return;
  const lo = s.reveal_nominal + s.delta_min, hi = s.reveal_nominal + s.delta_max;
  const item = (label, value, tip) => `<div class="limit" title="${esc(tip)}"><span>${label}</span><b>${value}</b></div>`;
  $('#results-limits').innerHTML = [
    item(H().name, `${fmt(lo, 2)} – ${fmt(hi, 2)} m <small>nominal ${fmt(s.reveal_nominal, 2)}${rowHeights().length > 1 ? ` · rows ${rowHeights().map((v) => fmt(v, 2)).join(' / ')}` : ''}</small>`, `${H().what}: lowest, highest and target (Settings > Design limits)${rowHeights().length > 1 ? '. Rows with their own design height in the master list keep the same window around it.' : ''}`),
    item('Angle change', `≤ ${fmt(s.max_angle_deg, 2)}°`, 'Largest change of slope between two consecutive spans'),
    s.max_span_slope_deg > 0 || s.max_tracker_slope_deg > 0 ? item('Tube slope limit', [s.max_span_slope_deg > 0 ? `span ≤ ${fmt(s.max_span_slope_deg, 1)}°` : '', s.max_tracker_slope_deg > 0 ? `tracker ≤ ${fmt(s.max_tracker_slope_deg, 1)}°` : ''].filter(Boolean).join(' · '), 'Steepest slope of one span, and of a whole tracker from its first pile to its last') : '',
    (s.pile_limits || []).length ? item('Pile limits', `${s.pile_limits.length} part${s.pile_limits.length === 1 ? '' : 's'}`, 'Lowest / highest reveal of pile parts (Settings > Design limits > Tracker technology)') : '',
    item('Cut / fill', `≤ ${fmt(s.max_cut_fill, 2)} m`, 'Cap on earthworks at a pile'),
    item('Tube slope', `warn > ${fmt(s.slope_warn_pct, 1)} %`, 'Torque-tube slope: mean of the absolute slopes of the spans between the tops of pile'),
    item('Flood', `level + ${fmt(s.flood_freeboard_m + s.flood_pile_height_m - s.flood_module_clearance_m, 3)} m`, 'Lowest top of pile where there is a flood value (Settings > Design limits > Flood)'),
  ].join('') + '<a href="#settings" class="limit-edit" data-settings="limits">Edit limits</a>';
  $('#results-limits [data-settings]').addEventListener('click', () => { settingsGroup = 'limits'; });
}

renderers.results = async () => {
  await loadSummary();
  renderLimits();
  const state = await loadState();
  const blocks = [...new Set(state.trackers.map((t) => t.block))].sort(natural);
  fillSelect($('#f-block'), blocks.map((b) => [b, state.trackers.filter((t) => t.block === b).length]), 'All blocks', { '': '(no block)' });
  const sc = {};
  state.trackers.forEach((t) => (sc[t.status] = (sc[t.status] || 0) + 1));
  fillSelect($('#f-status'), STATUS_ORDER.filter((k) => sc[k]).map((k) => [k, sc[k]]), 'All statuses', Object.fromEntries(STATUS_ORDER.map((k) => [k, STATUS[k][1]])));
  drawTrackerTable();
  if (rs.selected) {
    const t = state.trackers.find((t) => t.tracker === rs.selected);
    if (t) renderDetail(t);
  }
};

function filteredTrackers() {
  const state = cache.state;
  const q = $('#f-search').value.trim().toLowerCase();
  const block = $('#f-block').value, status = $('#f-status').value, staleOnly = $('#f-stale').checked, floodOnly = $('#f-flood').checked, steepOnly = $('#f-steep').checked;
  let pileTrackers = null;
  if (q) {
    pileTrackers = new Set();
    state.piles.id.forEach((id, i) => { if (id.toLowerCase().includes(q)) pileTrackers.add(state.piles.tracker[i]); });
  }
  const list = state.trackers.filter((t) =>
    (!block || t.block === block) && (!status || t.status === status) && (!staleOnly || t.stale) && (!floodOnly || t.n_flood_raised > 0) && (!steepOnly || t.steep) &&
    (!q || t.tracker.toLowerCase().includes(q) || pileTrackers.has(t.tracker)));
  const key = (TRACKER_COLS.find((c) => c.key === rs.sort) ?? TRACKER_COLS[0]).sort;
  list.sort((a, b) => {
    const ka = key(a), kb = key(b);
    const c = typeof ka === 'number' ? ka - kb : natural(ka, kb);
    return c * rs.dir || natural(a.tracker, b.tracker);
  });
  return list;
}

const TRACKER_COLS = [
  { key: 'tracker', label: 'Tracker', fixed: true, sort: (t) => t.tracker, cell: (t) => `<b>${esc(t.tracker)}</b>` },
  { key: 'block', label: 'Block', sort: (t) => t.block, cell: (t) => esc(t.block) },
  { key: 'section', label: 'Section', hidden: true, sort: (t) => t.section ?? '', cell: (t) => esc(t.section ?? '') },
  { key: 'tracker_type', label: 'Tracker type', hidden: true, sort: (t) => t.tracker_type ?? '', cell: (t) => esc(t.tracker_type ?? '') },
  { key: 'n_piles', label: 'Piles', cls: 'num', hidden: true, sort: (t) => t.n_piles, cell: (t) => t.n_piles },
  { key: 'n_survey', label: 'Surveyed', cls: 'num', sort: (t) => t.n_survey / t.n_piles, cell: (t) => (t.n_survey === t.n_piles ? `<span class="ok-num">${t.n_survey}/${t.n_piles}</span>` : `${t.n_survey}/${t.n_piles}`) },
  { key: 'n_lidar', label: 'LIDAR only', cls: 'num', hidden: true, sort: (t) => t.n_lidar ?? 0, cell: (t) => t.n_lidar ?? 0 },
  { key: 'status', label: 'Status', sort: (t) => STATUS_ORDER.indexOf(t.status), cell: (t) => `${statusBadge(t.status)}${t.stale && t.run_id ? ' <span class="stale" title="Elevations or settings changed since this result">out of date</span>' : ''}` },
  { key: 'max_angle_deg', label: 'Angle (°)', cls: 'num', tip: 'Largest angle change between two spans', sort: (t) => t.max_angle_deg ?? -1, cell: (t) => fmt(t.max_angle_deg, 3) },
  { key: 'max_cut_fill', label: 'Cut/fill (m)', cls: 'num', tip: 'Largest cut or fill at a pile', sort: (t) => t.max_cut_fill ?? -1, cell: (t) => fmt(t.max_cut_fill, dc()) },
  { key: 'tube_slope_pct', label: 'Slope (%)', cls: 'num', tip: 'Torque-tube slope: mean of the absolute slopes of the spans between the tops of pile', sort: (t) => t.tube_slope_pct ?? -1, cell: (t) => (t.steep ? `<span class="warn-num" title="Above ${cache.summary.settings.slope_warn_pct}%">⚠ ${fmt(t.tube_slope_pct, 1)}</span>` : fmt(t.tube_slope_pct, 1)) },
  { key: 'n_flood_raised', label: 'Flood raised', cls: 'num', hidden: true, tip: 'Piles raised to stay above the flood level', sort: (t) => t.n_flood_raised ?? 0, cell: (t) => (t.n_flood ? t.n_flood_raised : '') },
  { key: 'max_shift', label: 'Max shift (m)', cls: 'num', hidden: true, tip: 'Largest set-out move along the tracker', sort: (t) => t.max_shift ?? -1, cell: (t) => (t.max_shift == null ? '' : fmt(t.max_shift, dc())) },
  { key: 'span_error', label: 'Span check (mm)', cls: 'num', hidden: true, tip: 'Largest difference between a span along the tube and its design length', sort: (t) => t.span_error ?? -1, cell: (t) => (t.span_error == null ? '' : (t.span_error * 1000).toFixed(1)) },
  { key: 'max_row_dev', label: 'Off rows (cm)', cls: 'num', get hidden() { return !cache.summary?.settings?.align_rows; }, tip: 'Largest distance of a top from the line through the neighbouring rows (see Settings > Design limits > Neighbouring rows)', sort: (t) => Math.abs(t.max_row_dev ?? -1), cell: (t) => (t.max_row_dev == null ? '' : `${(Math.abs(t.max_row_dev) * 100).toFixed(0)}${t.aligned ? '' : ' <span class="muted" title="Not aligned">·</span>'}`) },
  { key: 'dispatched', label: 'Dispatched', cls: 'num', group: 'Site', hidden: true, tip: 'Piles of the tracker marked dispatched', sort: (t) => siteCount(t, 'disp'), cell: (t) => countCell(siteCount(t, 'disp'), t.n_piles) },
  { key: 'installed', label: 'Installed', cls: 'num', group: 'Site', hidden: true, tip: 'Piles of the tracker marked installed', sort: (t) => siteCount(t, 'inst'), cell: (t) => countCell(siteCount(t, 'inst'), t.n_piles) },
  { key: 'run_at', label: 'Result of', hidden: true, sort: (t) => t.run_at ?? '', cell: (t) => `<span class="muted">${esc(t.run_at?.slice(0, 16) ?? '')}</span>` },
];
let trackerColsButton = false;

/** Piles of tracker `t` marked dispatched (`disp`) or installed (`inst`). */
function siteCount(t, k) {
  const col = cache.state.piles[k];
  let n = 0;
  for (let i = t.first_pile; i < t.first_pile + t.n_piles; i++) if (col[i]) n += 1;
  return n;
}
const countCell = (n, of) => (n === 0 ? '<span class="muted">–</span>' : n === of ? `<span class="ok-num">✓ ${n}</span>` : `${n}/${of}`);

function drawTrackerTable() {
  const list = filteredTrackers();
  $('#f-count').textContent = `${int(list.length)} tracker${list.length === 1 ? '' : 's'}`;
  if (!trackerColsButton) {
    trackerColsButton = true;
    $('#tracker-cols').appendChild(columnsButton('trackers', TRACKER_COLS, drawTrackerTable));
  }
  const cols = visibleColumns('trackers', TRACKER_COLS);
  const rows = list.slice(0, rs.limit).map((t) => `<tr class="clickable${t.tracker === rs.selected ? ' selected' : ''}" data-t="${esc(t.tracker)}">${cols.map((c) => `<td class="${c.cls || ''}">${c.cell(t)}</td>`).join('')}</tr>`).join('');
  const more = list.length > rs.limit ? `<tr><td colspan="${cols.length}" style="text-align:center"><button class="btn small" id="show-more">Show ${int(Math.min(400, list.length - rs.limit))} more</button></td></tr>` : '';
  const table = $('#tracker-table');
  table.innerHTML = `<thead><tr>${headCells(cols, { key: rs.sort, dir: rs.dir })}</tr></thead><tbody>${rows || `<tr><td colspan="${cols.length}" class="muted">No tracker matches these filters.</td></tr>`}${more}</tbody>`;
  $$('th[data-sort]', table).forEach((th) => th.addEventListener('click', () => {
    const k = th.dataset.sort;
    rs.dir = rs.sort === k ? -rs.dir : 1;
    rs.sort = k;
    drawTrackerTable();
  }));
  $$('tr[data-t]', table).forEach((tr) => tr.addEventListener('click', (e) => {
    if (e.target.closest('input, label')) return; // a selection box
    rs.selected = tr.dataset.t;
    $$('tr.selected', table).forEach((r) => r.classList.remove('selected'));
    tr.classList.add('selected');
    renderDetail(cache.state.trackers.find((t) => t.tracker === rs.selected));
  }));
  $('#show-more')?.addEventListener('click', () => { rs.limit += 400; drawTrackerTable(); });
}

['#f-search', '#f-block', '#f-status', '#f-stale', '#f-flood', '#f-steep'].forEach((s) => $(s).addEventListener('input', () => { rs.limit = 400; if (cache.state) drawTrackerTable(); }));

/** Columns of the pile table of tracker `t`. */
function pileCols(t) {
  const p = cache.state.piles, settings = cache.summary.settings;
  const d = dc();
  const hasFlood = t.n_flood > 0;
  const used = (i, k) => (p.zsrc[i] === k ? 'used' : 'muted');
  return [
    { key: 'pile', label: 'Pile', fixed: true, cell: (i) => esc(p.id[i]) },
    { key: 'disp', label: 'Dispatched', group: 'Site', hidden: true, cell: (i) => (p.disp[i] ? `✓ <span class="muted">${esc(String(p.disp[i]).slice(0, 10))}</span>` : '') },
    { key: 'inst', label: 'Installed', group: 'Site', hidden: true, cell: (i) => (p.inst[i] ? `✓ <span class="muted">${esc(String(p.inst[i]).slice(0, 10))}</span>` : '') },
    { key: 'type', label: 'Type', cell: (i) => `<span class="type-cell">${swatch(p.color[i])}${esc(p.type[i])}${isMotor(p.type[i]) ? ' <span class="motor-tag" title="Motor pile">M</span>' : ''}</span>` },
    { key: 'desc', label: 'Description', hidden: true, when: p.desc[t.first_pile] !== '', cell: (i) => esc(p.desc[i]) },
    { key: 'part', label: 'Part number', hidden: true, when: p.part[t.first_pile] !== '', cell: (i) => esc(p.part[i]) },
    { key: 'en', label: 'Easting / Northing', group: 'Position', cls: 'num', hidden: true, cell: (i) => `${fmt(p.e[i], 3)} / ${fmt(p.n[i], 3)}` },
    { key: 'zs', label: 'Survey Z', group: 'Ground', cls: 'num', tip: 'Latest field survey (hover for its date). Bold: the ground in use.', td: (i) => used(i, 'survey'), cell: (i) => `${p.zs[i] == null ? '–' : `<span title="Survey of ${esc(p.sdate[i] ?? '')}">${fmt(p.zs[i])}</span>`}${p.offset[i] != null && p.offset[i] > settings.offset_warn_m ? ` <span class="stale" title="Surveyed position is ${fmt(p.offset[i], 2)} m from design">⚠</span>` : ''}` },
    { key: 'zdate', label: 'Survey date', group: 'Ground', hidden: true, cell: (i) => esc(p.sdate[i] ?? '') },
    { key: 'sven', label: 'Survey E / N', group: 'Position', cls: 'num', hidden: true, tip: 'Where the latest survey point was measured', cell: (i) => (p.sve[i] == null ? '' : `${fmt(p.sve[i], 3)} / ${fmt(p.svn[i], 3)}`) },
    { key: 'lien', label: 'LIDAR E / N', group: 'Position', cls: 'num', hidden: true, tip: 'Position of the LIDAR ground (the design position when the LIDAR file gave none)', cell: (i) => (p.lie[i] == null ? '' : `${fmt(p.lie[i], 3)} / ${fmt(p.lin[i], 3)}`) },
    { key: 'svli', label: 'Survey − LIDAR position', group: 'Position', cls: 'num', hidden: true, tip: 'Horizontal distance between the survey point and the LIDAR point (m)', cell: (i) => (p.sve[i] == null || p.lie[i] == null ? '' : fmt(Math.hypot(p.sve[i] - p.lie[i], p.svn[i] - p.lin[i]), 3)) },
    { key: 'zl', label: 'LIDAR Z', group: 'Ground', cls: 'num', tip: 'LIDAR / design ground. Bold: the ground in use.', td: (i) => used(i, 'lidar'), cell: (i) => fmt(p.zl[i]) },
    { key: 'dz', label: 'Δ', group: 'Ground', cls: 'num', tip: 'Survey minus LIDAR (m)', cell: (i) => (p.zs[i] != null && p.zl[i] != null ? fmt(p.zs[i] - p.zl[i], d) : '') },
    { key: 'ng', label: 'New ground', group: 'Result', cls: 'num', hidden: true, tip: 'Ground after cut/fill', cell: (i) => fmt(p.ng[i], d) },
    { key: 'cf', label: 'Cut/fill', group: 'Result', cls: 'num', cell: (i) => fmt(p.cf[i], d) },
    { key: 'tube', label: 'Tube', group: 'Result', cls: 'num', when: isTube(), tip: 'Torque-tube elevation (the line optimised)', cell: (i) => fmt(p.line[i], d + 1) },
    { key: 'top', label: 'ToP', group: 'Result', cls: 'num', fixed: true, cell: (i) => `<b>${fmt(p.top[i], d)}</b>` },
    { key: 'rev', label: H().short, group: 'Result', cls: 'num', tip: H().what, cell: (i) => fmt(p.rev[i], d) },
    { key: 'nom', label: 'Row height', group: 'Result', cls: 'num', hidden: true, when: p.nom[t.first_pile] != null, tip: "The row's design height from the master list", cell: (i) => fmt(p.nom[i], 2) },
    { key: 'stick', label: 'Stick-up', group: 'Result', cls: 'num', hidden: !isTube(), tip: 'Pile top above the ground after cut/fill', cell: (i) => (p.top[i] == null ? '' : fmt(p.top[i] - p.ng[i], d)) },
    { key: 'ang', label: 'Angle (°)', group: 'Result', cls: 'num', cell: (i) => {
      const over = p.ang[i] != null && Math.abs(p.ang[i]) > settings.max_angle_deg + 0.001;
      return `<span${over ? ' class="bad-num"' : ''}>${fmt(p.ang[i], 3)}</span>${p.outl[i] ? ' <span title="Elevation is an outlier within this tracker">*</span>' : ''}`;
    } },
    { key: 'rdev', label: 'Off rows', group: 'Result', cls: 'num', hidden: !settings.align_rows, tip: 'Top minus the line through the neighbouring rows at this Northing (cm)', cell: (i) => (p.rdev[i] == null ? '' : (p.rdev[i] * 100).toFixed(0)) },
    { key: 'shift', label: 'Shift', group: 'Set-out', cls: 'num', when: p.shift[t.first_pile] != null, tip: 'Move along the tracker from the design position (m), to keep the torque-tube spans at their design length. Hover for the set-out coordinates.', cell: (i) => {
      const sh = p.shift[i];
      const big = sh != null && Math.abs(sh) > settings.shift_warn_m;
      return `<span title="${p.se[i] == null ? '' : `Set-out E ${fmt(p.se[i], d)}  N ${fmt(p.sn[i], d)}`}"${big ? ' class="warn-num"' : ''}>${sh == null ? '–' : fmt(sh, d)}</span>`;
    } },
    { key: 'seten', label: 'Set-out E / N', group: 'Set-out', cls: 'num', hidden: true, when: p.shift[t.first_pile] != null, cell: (i) => (p.se[i] == null ? '' : `${fmt(p.se[i], d)} / ${fmt(p.sn[i], d)}`) },
    { key: 'flood', label: 'Flood', group: 'Flood', cls: 'num', when: hasFlood, tip: 'Flood value (▲: top raised above the flood level)', cell: (i) => (p.flood[i] == null ? '–' : `${fmt(p.flood[i], 2)}${p.mta[i] ? ' <span class="raised" title="Top raised to stay above the flood level">▲</span>' : ''}`) },
    { key: 'mintop', label: 'Lowest top', group: 'Flood', cls: 'num', hidden: true, when: hasFlood, tip: 'Lowest allowed top of pile from the flood rule', cell: (i) => fmt(p.mintop[i], d) },
  ];
}
let pileColsFor = null;
const pileColsButton = columnsButton('piles', () => pileCols(pileColsFor), () => drawPileTable(pileColsFor));

function drawPileTable(t) {
  const cols = visibleColumns('piles', pileCols(t));
  const ids = Array.from({ length: t.n_piles }, (_, k) => t.first_pile + k);
  $('#pile-table').innerHTML = `<thead><tr>${headCells(cols)}</tr></thead><tbody>${ids.map((i) => `<tr>${cols.map((c) => `<td class="${c.cls || ''} ${c.td ? c.td(i) : ''}">${c.cell(i)}</td>`).join('')}</tr>`).join('')}</tbody>`;

}

function renderDetail(t) {
  const state = cache.state, settings = cache.summary.settings;
  const rows = trackerRowsFor(state, t);
  const el = $('#tracker-detail');
  const kv = (label, value, extra = '') => `<div${extra}><span>${label}</span><b>${value}</b></div>`;
  const spanOk = t.span_error != null && t.span_error <= (settings.round_step || 0) + 0.0005;
  el.innerHTML = `
    <div class="card-head detail-head">
      <div><h2>${esc(t.tracker)}</h2><div class="muted">Block ${esc(t.block || '–')} · section ${esc(t.section || '–')}${t.tracker_type ? ` · ${esc(t.tracker_type)}` : ''}</div></div>
      <div class="detail-tools">${statusBadge(t.status)}<button class="btn small" id="profile-full" title="Show the profile on the whole screen, with pile numbers (Esc to close)">Full screen</button><button class="btn small" id="detail-3d">Show in 3D</button></div>
    </div>
    ${t.stale && t.run_id ? '<p class="notice warn">Out of date: elevations or settings changed since this result. Click Optimise.</p>' : ''}
    ${t.n_missing ? `<p class="notice">${t.n_missing} pile${t.n_missing === 1 ? ' has' : 's have'} no elevation yet; the tracker is optimised once every pile has one.</p>` : ''}
    <div id="profile"></div>
    <div class="kv-groups">
      <div class="kv-group"><h4>Ground</h4><div class="kv">
        ${kv('Surveyed', `${t.n_survey} of ${t.n_piles}`)}
        ${t.n_lidar ? kv('LIDAR only', t.n_lidar) : ''}
        ${t.n_flood ? kv('Flood values', `${t.n_flood} · ${t.n_flood_raised} raised`) : ''}
      </div></div>
      <div class="kv-group"><h4>Result</h4><div class="kv">
        ${kv('Max angle change', `${fmt(t.max_angle_deg, 3)}°`)}
        ${kv('Max cut/fill', `${fmt(t.max_cut_fill, dc())} m`)}
        ${kv('Tube slope', `${t.steep ? '⚠ ' : ''}${fmt(t.tube_slope_pct, 2)} %`, t.steep ? ` class="warn-num" title="Above ${settings.slope_warn_pct}%: mean of the absolute slopes of the spans"` : ' title="Mean of the absolute slopes of the spans between the tops of pile"')}
        ${t.max_row_dev != null ? kv('Off neighbouring rows', `${(Math.abs(t.max_row_dev) * 100).toFixed(0)} cm${t.aligned ? ' · aligned' : ''}`, ' title="Largest distance of a top from the line through the neighbouring rows"') : ''}
        ${kv('Result of', esc(t.run_at?.slice(0, 16) ?? '–'))}
      </div></div>
      ${t.anchor_pile ? `<div class="kv-group"><h4>Set-out</h4><div class="kv">
        ${kv('Fixed pile', `${esc(t.anchor_pile.split(/[.\-_ ]/).pop())}${t.anchor_motor ? ' · motor' : ' · middle'}`)}
        ${kv('Largest shift', `${fmt(t.max_shift ?? 0, dc())} m`)}
        ${kv('Span check', `${spanOk ? '✓ ' : ''}${((t.span_error ?? 0) * 1000).toFixed(1)} mm`, ' title="Largest difference between a span\'s length along the tube and its design length"')}
      </div></div>` : ''}
    </div>
    <div class="sub-head"><h3>Piles</h3><span id="pile-cols"></span></div>
    <div class="table-wrap"><table id="pile-table"></table></div>`;
  pileColsFor = t;
  $('#pile-cols').appendChild(pileColsButton);
  drawPileTable(t);
  renderProfile($('#profile', el), rows, settings);
  $('#profile-full').addEventListener('click', () => openProfileFull(t));
  $('#detail-3d').addEventListener('click', async () => {
    await show('view3d');
    if (view?.focusTracker(t.tracker)) $('#v3-find').value = t.tracker;
  });
}

// ---------------------------------------------------------------- 3D

let view = null;
let View3DClass = null;

/** The colour list's reveal entry, worded for the project (reveal or tube height). */
function nameHeightModes() {
  for (const sel of ['#m2-mode', '#v3-color']) {
    const o = document.querySelector(`${sel} option[value="reveal"]`);
    if (o) o.textContent = H().name;
  }
}

renderers.view3d = async () => {
  const [state, sum] = await Promise.all([loadState(), loadSummary()]);
  nameHeightModes();
  if (!View3DClass) View3DClass = (await import('./view3d.js')).View3D;
  if (!view) {
    view = new View3DClass($('#v3-main'), $('#v3-legend'), showPileInfo);
    $('#v3-color').addEventListener('change', (e) => view.setOptions({ colorBy: e.target.value }));
    $('#v3-ground').addEventListener('change', (e) => view.setOptions({ ground: e.target.value }));
    $('#v3-wire').addEventListener('change', (e) => view.setOptions({ wire: e.target.checked }));
    $('#v3-water').addEventListener('change', (e) => view.setOptions({ water: e.target.checked }));
    $('#v3-ex').addEventListener('input', (e) => { $('#v3-ex-label').textContent = `${e.target.value}×`; });
    $('#v3-ex').addEventListener('change', (e) => { view.setOptions({ ex: +e.target.value }); view.fit(); });
    $('#v3-block').addEventListener('change', (e) => view.setOptions({ block: e.target.value }));
    $('#v3-fit').addEventListener('click', () => view.fit());
    $('#v3-find').addEventListener('change', (e) => { if (e.target.value && !view.focusTracker(e.target.value.trim())) toast(`Tracker "${e.target.value}" not found.`, true); });
    view.setActive(current === 'view3d');
  }
  const blocks = [...new Set(state.piles.block)].sort(natural);
  fillSelect($('#v3-block'), blocks.map((b) => [b, null]), 'All blocks', { '': '(no block)' });
  $('#v3-trackers').innerHTML = state.trackers.map((t) => `<option value="${esc(t.tracker)}">`).join('');
  if (!state.piles.id.length) { $('#v3-legend').innerHTML = '<span class="muted">No piles yet: import the master pile list.</span>'; return; }
  if (view.data !== state) view.setData(state, sum.settings);
};

/** Details of pile i, in the floating panel of the 3D view or the map. */
function showPileInfo(i, panel = '#v3-info') {
  const st = cache.state, p = st.piles, s = cache.summary.settings;
  const t = st.trackers.find((t) => i >= t.first_pile && i < t.first_pile + t.n_piles);
  const d = dc();
  const row = (k, v) => `<div class="row"><span>${k}</span><span class="num">${v}</span></div>`;
  const el = $(panel);
  const inUse = (k) => (p.zsrc[i] === k ? ' <span class="muted">in use</span>' : '');
  const diff = p.zs[i] != null && p.zl[i] != null ? p.zs[i] - p.zl[i] : null;
  el.hidden = false;
  el.innerHTML = `<div style="display:flex;justify-content:space-between;gap:12px;align-items:baseline"><b>${esc(p.id[i])}</b><button class="btn small" data-close aria-label="Close">✕</button></div>
    <div style="margin:6px 0">${statusBadge(t?.status)}</div>
    ${row('Tracker', esc(p.tracker[i]))}
    ${row('Block', esc(p.block[i] || '–'))}
    ${row('Pile type', `<span class="type-cell">${swatch(p.color[i])}${esc(p.type[i] || '–')}</span>`)}
    ${p.ttype[i] ? row('Tracker type', esc(p.ttype[i])) : ''}
    ${row('Easting', fmt(p.e[i], 3))}
    ${row('Northing', fmt(p.n[i], 3))}
    ${p.se[i] != null ? row('Set-out E / N', `${fmt(p.se[i], d)} / ${fmt(p.sn[i], d)}`) + row('Shift along tracker', `${fmt(p.shift[i], d)} m`) : ''}
    ${row('Survey Z', p.zs[i] == null ? '<span class="muted">not surveyed</span>' : `${fmt(p.zs[i])} <span class="muted">${esc(p.sdate[i] ?? '')}</span>${inUse('survey')}`)}
    ${row('LIDAR Z', `${fmt(p.zl[i])}${inUse('lidar')}`)}
    ${diff != null ? row('Survey − LIDAR', `${fmt(diff, d)} m`) : ''}
    ${row('Cut / fill', fmt(p.cf[i], d))}
    ${isTube() ? row('Torque tube', fmt(p.line[i], d + 1)) : ''}
    ${row('Top of pile', `<b>${fmt(p.top[i], d)}</b>`)}
    ${row(H().name, `${fmt(p.rev[i], d)}${p.nom[i] != null ? ` <span class="muted">row ${fmt(p.nom[i], 2)}</span>` : ''}`)}
    ${p.part[i] ? row('Part number', esc(p.part[i])) : ''}
    ${p.flood[i] != null ? row('Flood water level', `${fmt(p.flvl[i], d)} <span class="muted">value ${fmt(p.flood[i], 2)}</span>`) + row('Lowest allowed top', `${fmt(p.mintop[i], d)}${p.mta[i] ? ' <span class="muted">raised</span>' : ''}`) : ''}
    ${row('Angle change', `${fmt(p.ang[i], 3)}° <span class="muted">/ ${s.max_angle_deg}°</span>`)}
    <div class="row"><span>Dispatched</span><span><input type="checkbox" data-status="dispatched" data-i="${i}"${p.disp[i] ? ' checked' : ''} aria-label="Dispatched"> <span class="muted">${p.disp[i] ? esc(String(p.disp[i]).slice(0, 10)) : ''}</span></span></div>
    <div class="row"><span>Installed</span><span><input type="checkbox" data-status="installed" data-i="${i}"${p.inst[i] ? ' checked' : ''} aria-label="Installed"> <span class="muted">${p.inst[i] ? esc(String(p.inst[i]).slice(0, 10)) : ''}</span></span></div>
    ${p.sve[i] != null ? row('Survey point E / N', `${fmt(p.sve[i], 3)} / ${fmt(p.svn[i], 3)}`) : ''}
    ${p.rdev[i] != null ? row('Off neighbouring rows', `${(p.rdev[i] * 100).toFixed(0)} cm <span class="muted">${p.rdev[i] > 0 ? 'above' : p.rdev[i] < 0 ? 'below' : ''}</span>`) : ''}
    <div style="display:flex;gap:6px;margin-top:8px">
      <button class="btn small" data-open style="flex:1">Open in Results</button>
      ${panel === '#v3-info' ? '' : '<button class="btn small" data-3d style="flex:1">Show in 3D</button>'}
    </div>`;
  el.querySelector('[data-close]').addEventListener('click', () => { el.hidden = true; });
  el.querySelector('[data-open]').addEventListener('click', async () => {
    rs.selected = p.tracker[i];
    $('#f-search').value = p.tracker[i];
    await show('results');
    renderDetail(t);
  });
  el.querySelector('[data-3d]')?.addEventListener('click', async () => {
    await show('view3d');
    if (view?.focusTracker(p.tracker[i])) $('#v3-find').value = p.tracker[i];
  });
}

// ---------------------------------------------------------------- map

let map = null;

renderers.plots = async () => {
  const data = await api('GET', 'api/progress');
  plots?.dispose();
  plots = renderPlots($('#tab-plots'), data);
};
let plots = null;

renderers.map = async () => {
  const [state, sum] = await Promise.all([loadState(), loadSummary()]);
  nameHeightModes();
  if (!map) {
    const { Map2D, VALUE_FIELDS } = await import('./map2d.js');
    map = new Map2D($('#m2-main'), $('#m2-legend'), (i) => showPileInfo(i, '#m2-info'));
    $('#m2-field').innerHTML = Object.entries(VALUE_FIELDS).map(([k, f]) => `<option value="${k}">${esc(f.label)}</option>`).join('');
    $('#m2-field').addEventListener('change', (e) => map.setField(e.target.value));
    $('#m2-mode').addEventListener('change', (e) => {
      $('#m2-field-wrap').hidden = e.target.value !== 'value';
      $('#m2-typecol-wrap').hidden = e.target.value !== 'site';
      map.setMode(e.target.value);
    });
    let typeCol = false;
    try { typeCol = localStorage.getItem('tracker-top-map-typecol') === '1'; } catch { /* not kept */ }
    $('#m2-typecol').checked = typeCol;
    map.setOptions({ typeColors: typeCol });
    $('#m2-typecol').addEventListener('change', (e) => {
      try { localStorage.setItem('tracker-top-map-typecol', e.target.checked ? '1' : '0'); } catch { /* not kept */ }
      map.setOptions({ typeColors: e.target.checked });
    });
    map.onSelect = (idx) => bulkBar($('#m2-bulk'), idx, `${int(idx.length)} pile${idx.length === 1 ? '' : 's'} selected`, () => map.clearPicked());
    $('#m2-block').addEventListener('change', (e) => map.setBlock(e.target.value));
    $('#m2-lines').addEventListener('change', (e) => map.setOptions({ lines: e.target.checked }));
    $('#m2-labels').addEventListener('change', (e) => map.setOptions({ labels: e.target.checked }));
    $('#m2-outlines').addEventListener('change', (e) => map.setOptions({ outlines: e.target.checked }));
    $('#m2-in').addEventListener('click', () => map.zoom(1.6));
    $('#m2-out').addEventListener('click', () => map.zoom(1 / 1.6));
    $('#m2-fit').addEventListener('click', () => { $('#m2-block').value = ''; map.setBlock(''); });
    $('#m2-find').addEventListener('change', (e) => { if (e.target.value && !map.find(e.target.value)) toast(`"${e.target.value}" not found.`, true); });
    $('#m2-save').addEventListener('click', async () => {
      const blob = await map.image();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `tracker-top map ${$('#m2-mode').selectedOptions[0].text} ${new Date().toISOString().slice(0, 10)}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    });
  }
  map.setActive(current === 'map');
  const blocks = [...new Set(state.piles.block)].sort(natural);
  fillSelect($('#m2-block'), blocks.map((b) => [b, null]), 'All blocks', { '': '(no block)' });
  $('#v3-trackers').innerHTML = state.trackers.map((t) => `<option value="${esc(t.tracker)}">`).join('');
  if (!state.piles.id.length) { $('#m2-legend').innerHTML = '<span class="muted">No piles yet: import the master pile list.</span>'; return; }
  if (map.state !== state || map.summary !== sum) map.setData(state, sum);
  // Outlines depend only on the master list: fetched again when it grows.
  if (cache.outlinesFor !== sum.summary.piles) {
    cache.outlinesFor = sum.summary.piles;
    map.setOutlines(await api('GET', 'api/blocks/outlines'));
  }
};

// ---------------------------------------------------------------- history

const HISTORY_COLS = [
  { key: 'id', label: '#', cls: 'num', cell: (r) => r.import_id },
  { key: 'kind', label: 'Type', cell: (r) => esc(KIND[r.kind] || r.kind) },
  { key: 'file', label: 'File', fixed: true, cell: (r) => esc(r.file_name) },
  { key: 'date', label: 'Survey date', cell: (r) => esc(r.survey_date || '') },
  { key: 'imported', label: 'Imported', cls: 'muted', cell: (r) => esc(r.imported_at) },
  { key: 'origin', label: 'Origin', cls: 'muted', hidden: true, cell: (r) => esc(r.origin) },
  { key: 'rows', label: 'Rows', cls: 'num', hidden: true, cell: (r) => int(r.rows_total) },
  { key: 'used', label: 'Used', cls: 'num', cell: (r) => int(r.rows_used) },
  { key: 'skipped', label: 'Skipped', cls: 'num', cell: (r) => int(r.rows_rejected) },
  { key: 'status', label: 'Status', cls: 'keep', cell: (r) => (r.voided_at ? `<span class="pill void" title="${esc(r.void_reason)}">Void · ${esc(r.voided_at.slice(0, 10))}</span>` : '<span class="pill ok">Active</span>') },
  { key: 'actions', label: '', fixed: true, cls: 'keep nowrap', cell: (r) => `<button class="btn small" data-report="${r.import_id}">Report</button>
      ${r.kind !== 'master' && !r.voided_at ? `<button class="btn small danger" data-void="${r.import_id}">Void…</button>` : ''}` },
];
let historyList = [];
$('#history-cols').appendChild(columnsButton('history', HISTORY_COLS, () => drawHistory()));

async function renderHistory() {
  historyList = await api('GET', 'api/imports');
  drawHistory();
}

function drawHistory() {
  const list = historyList;
  const cols = visibleColumns('history', HISTORY_COLS);
  const table = $('#imports-table');
  table.innerHTML = `<thead><tr>${headCells(cols)}</tr></thead>
    <tbody>${list.map((r) => `<tr class="${r.voided_at ? 'void' : ''}">${cols.map((c) => `<td class="${c.cls || ''}">${c.cell(r)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${cols.length}" class="muted">Nothing imported yet.</td></tr>`}</tbody>`;
  $$('[data-report]', table).forEach((b) => b.addEventListener('click', async () => {
    const r = await api('GET', `api/imports/${b.dataset.report}`);
    const rep = r.report || { file_name: r.file_name, kind: r.kind, accepted: true, findings: [] };
    rep.import_id = r.import_id;
    openDialog(`${renderReport(rep)}${r.voided_at ? `<p style="margin-top:12px" class="ink2"><b>Voided</b> on ${esc(r.voided_at)}: ${esc(r.void_reason)}</p>` : ''}`, [['Close', null]]);
  }));
  $$('[data-void]', table).forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.void;
    const row = list.find((r) => String(r.import_id) === id);
    openDialog(`<h2>Void import #${id}?</h2>
      <p class="ink2" style="margin:8px 0 12px">${esc(row.file_name)}: its ${int(row.rows_used)} elevations stop being used (the previous survey or LIDAR value comes back) and affected trackers are re-optimised. The file stays in the history and the action cannot be undone, but the file can be imported again.</p>
      <label class="field"><span>Reason (kept in the history)</span><textarea id="void-reason" rows="2" style="width:100%"></textarea></label>`,
    [['Cancel', null], ['Void import', async () => {
      const reason = $('#void-reason').value.trim();
      if (!reason) { toast('Give a reason.', true); return false; }
      const res = await api('POST', `api/imports/${id}/void`, { reason });
      toast(`Import #${id} voided. ${runText(res.run)}`);
      await refresh();
      return true;
    }, 'danger']]);
  }));
};

function openDialog(html, buttons) {
  const d = $('#dialog');
  $('#dialog-body').innerHTML = html;
  const actions = $('#dialog-actions');
  actions.innerHTML = '';
  for (const [label, fn, cls] of buttons) {
    const b = document.createElement('button');
    b.className = `btn ${cls === 'danger' || cls === 'primary' ? 'primary' : ''}`;
    if (cls === 'danger') b.style.background = 'var(--critical)';
    if (cls === 'danger') b.style.borderColor = 'var(--critical)';
    b.textContent = label;
    b.addEventListener('click', async () => {
      if (!fn) return d.close();
      try { if ((await fn()) !== false) d.close(); } catch (e) { toast(e.message, true); }
    });
    actions.appendChild(b);
  }
  d.showModal();
}

// ---------------------------------------------------------------- custom export

const SHEET_LABEL = { piles: 'Piles', trackers: 'Trackers', imports: 'Imports', settings: 'Settings' };
let exportChoice = null;
try { exportChoice = JSON.parse(localStorage.getItem('tracker-top-export') || 'null'); } catch { /* not kept */ }

async function openExportDialog() {
  const opt = await api('GET', 'api/export/options');
  const keys = opt.columns.map((c) => c.key);
  const blocks = opt.blocks.map((b) => b.block);
  let profiles = opt.profiles;
  const ch = {
    profile: 'Full', columns: keys, blocks, sheets: [...opt.sheets], format: 'xlsx',
    ...(exportChoice || {}),
  };
  ch.columns = ch.columns.filter((k) => keys.includes(k));
  ch.blocks = ch.blocks.filter((b) => blocks.includes(b));
  if (exportChoice && !exportChoice.blocks?.length) ch.blocks = blocks;
  const groups = [...new Set(opt.columns.map((c) => c.group))];
  const box = (name, value, label, checked, extra = '') => `<label class="check"><input type="checkbox" name="${name}" value="${esc(value)}"${checked ? ' checked' : ''}> ${label}${extra}</label>`;
  openDialog(`
    <h2>Custom export</h2>
    <div class="ex-top">
      <label class="field"><span>Profile (a saved choice of columns and sheets, shared)</span>
        <select id="ex-profile">${profiles.map((p) => `<option${p.name === ch.profile ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}<option value="">(custom)</option></select></label>
      <button type="button" class="btn small" id="ex-save">Save as profile…</button>
      <button type="button" class="btn small danger" id="ex-delete">Delete profile</button>
      <span id="ex-save-row" hidden style="display:inline-flex;gap:6px;align-items:center"><input type="text" id="ex-name" placeholder="Profile name" maxlength="40"><button type="button" class="btn small primary" id="ex-save-ok">Save</button></span>
    </div>
    <div class="ex-grid">
      <section>
        <div class="ex-head"><h3>Columns <span class="muted" id="ex-ncols"></span></h3><span><a href="#" data-set="col:all">All</a> · <a href="#" data-set="col:none">None</a></span></div>
        <div class="ex-cols">${groups.map((g) => `<fieldset><legend>${esc(g)}</legend>${opt.columns.filter((c) => c.group === g).map((c) => box('col', c.key, esc(c.header), ch.columns.includes(c.key))).join('')}</fieldset>`).join('')}</div>
      </section>
      <section>
        <div class="ex-head"><h3>Blocks <span class="muted" id="ex-nblocks"></span></h3><span><a href="#" data-set="blk:all">All</a> · <a href="#" data-set="blk:none">None</a></span></div>
        <div class="ex-blocks">${opt.blocks.map((b) => box('blk', b.block, esc(b.block || '(no block)'), ch.blocks.includes(b.block), ` <span class="muted">${int(b.piles)} piles · ${pct(b.surveyed, b.piles)}% surveyed</span>`)).join('')}</div>
      </section>
      <section>
        <h3>Sheets</h3>
        <div class="ex-list">${opt.sheets.map((sh) => box('sheet', sh, SHEET_LABEL[sh] || sh, ch.sheets.includes(sh))).join('')}</div>
        <h3 style="margin-top:14px">Format</h3>
        <div class="ex-list">
          <label class="check"><input type="radio" name="ex-format" value="xlsx"${ch.format !== 'csv' ? ' checked' : ''}> Excel (.xlsx)</label>
          <label class="check"><input type="radio" name="ex-format" value="csv"${ch.format === 'csv' ? ' checked' : ''}> CSV, piles only</label>
        </div>
      </section>
    </div>`, [['Cancel', null], ['Export', () => runExport(opt), 'primary']]);

  const d = $('#dialog');
  const checked = (name) => $$(`input[name="${name}"]`, d).filter((i) => i.checked).map((i) => i.value);
  const count = () => {
    $('#ex-ncols').textContent = `${checked('col').length} of ${keys.length}`;
    $('#ex-nblocks').textContent = `${checked('blk').length} of ${blocks.length}`;
  };
  const applyProfile = (name) => {
    const p = profiles.find((x) => x.name === name);
    if (!p) return;
    const cols = p.columns.length ? p.columns : keys;
    const sheets = p.sheets.length ? p.sheets : opt.sheets;
    $$('input[name="col"]', d).forEach((i) => { i.checked = cols.includes(i.value); });
    $$('input[name="sheet"]', d).forEach((i) => { i.checked = sheets.includes(i.value); });
    count();
  };
  $('#ex-profile').addEventListener('change', (e) => applyProfile(e.target.value));
  d.querySelectorAll('input[name="col"], input[name="sheet"]').forEach((i) => i.addEventListener('change', () => { $('#ex-profile').value = ''; count(); }));
  d.querySelectorAll('input[name="blk"]').forEach((i) => i.addEventListener('change', count));
  d.querySelectorAll('[data-set]').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    const [name, what] = a.dataset.set.split(':');
    $$(`input[name="${name}"]`, d).forEach((i) => { i.checked = what === 'all'; });
    if (name === 'col') $('#ex-profile').value = '';
    count();
  }));
  const saveProfiles = async (next) => {
    const res = await api('PUT', 'api/export/profiles', next);
    profiles = res.profiles;
    opt.profiles = profiles;
    $('#ex-profile').innerHTML = profiles.map((p) => `<option>${esc(p.name)}</option>`).join('') + '<option value="">(custom)</option>';
  };
  $('#ex-save').addEventListener('click', () => { $('#ex-save-row').hidden = false; $('#ex-name').value = $('#ex-profile').value; $('#ex-name').focus(); });
  $('#ex-save-ok').addEventListener('click', async () => {
    const name = $('#ex-name').value.trim();
    if (!name) return;
    const p = { name, columns: orderedColumns(profiles, $('#ex-profile').value, checked('col'), keys), sheets: checked('sheet') };
    try {
      await saveProfiles([...profiles.filter((x) => x.name.toLowerCase() !== name.toLowerCase()), p]);
      $('#ex-profile').value = name;
      $('#ex-save-row').hidden = true;
      toast(`Profile “${name}” saved.`);
    } catch (e) { toast(e.message, true); }
  });
  $('#ex-delete').addEventListener('click', async () => {
    const name = $('#ex-profile').value;
    if (!name) return;
    try {
      await saveProfiles(profiles.filter((x) => x.name !== name));
      $('#ex-profile').value = '';
      toast(`Profile “${name}” deleted.`);
    } catch (e) { toast(e.message, true); }
  });
  count();
}

/** Columns in the profile's order, then the other ticked ones in the usual order. */
function orderedColumns(profiles, profileName, ticked, keys) {
  const p = profiles.find((x) => x.name === profileName);
  const base = (p?.columns.length ? p.columns : keys).filter((k) => ticked.includes(k));
  return [...base, ...keys.filter((k) => ticked.includes(k) && !base.includes(k))];
}

async function runExport(opt) {
  const d = $('#dialog');
  const checked = (name) => $$(`input[name="${name}"]`, d).filter((i) => i.checked).map((i) => i.value);
  const keys = opt.columns.map((c) => c.key);
  const profile = $('#ex-profile').value;
  const cols = orderedColumns(opt.profiles, profile, checked('col'), keys);
  const blks = checked('blk');
  const sheets = checked('sheet');
  const format = d.querySelector('input[name="ex-format"]:checked').value;
  if (!cols.length) { toast('Choose at least one column.', true); return false; }
  if (!blks.length) { toast('Choose at least one block.', true); return false; }
  if (format === 'xlsx' && !sheets.length) { toast('Choose at least one sheet.', true); return false; }
  exportChoice = { profile, columns: cols, blocks: blks.length === opt.blocks.length ? [] : blks, sheets, format };
  try { localStorage.setItem('tracker-top-export', JSON.stringify(exportChoice)); } catch { /* not kept */ }
  const spec = {
    columns: cols.length === keys.length && cols.every((k, i) => k === keys[i]) ? [] : cols,
    blocks: blks.length === opt.blocks.length ? [] : blks,
    sheets: sheets.length === opt.sheets.length ? [] : sheets,
  };
  toast('Preparing the download…');
  await downloadUrl(`api/export.${format}?spec=${encodeURIComponent(JSON.stringify(spec))}`);
  return true;
}

$('#btn-custom').addEventListener('click', () => openExportDialog().catch((e) => toast(e.message, true)));

// ---------------------------------------------------------------- settings

const OPT_FIELDS = [
  ['reveal_nominal', 'Nominal reveal', 'm', 'Target height of the top of pile above ground.'],
  ['delta_min', 'Lowest reveal, offset from nominal', 'm', 'Negative. Lowest reveal = nominal + this.'],
  ['delta_max', 'Highest reveal, offset from nominal', 'm', 'Highest reveal = nominal + this.'],
  ['max_angle_deg', 'Max angle change between spans', '°', 'The NX Horizon XTR limit is 0.75°; 0.70° keeps a margin. Use the tracker maker\'s limit.'],
  ['max_span_slope_deg', 'Max slope of one span', '°', '0 = no limit. ATI: local torque-tube slope (LTTS) < 15°.'],
  ['max_tracker_slope_deg', 'Max slope of a whole tracker', '°', '0 = no limit. First pile to last. ATI: average torque-tube slope (ATTS) < 8.5°.'],
  ['max_cut_fill', 'Max cut/fill at a pile', 'm', 'Grading is never larger than this.'],
  ['grading_threshold', 'Grading counted above', 'm', 'A tracker needing more cut/fill than this is "Graded".'],
  ['slope_warn_pct', 'Warn when the torque-tube slope is above', '%', 'Mean of the absolute slopes of a tracker\'s spans, between its tops of pile.'],
  ['round_step', 'Round tops, cut/fill and set-out to', 'm', '0.01 = the centimetre; 0 = exact values. Every limit is checked on the rounded values.'],
];
const MATCH_FIELDS = [
  ['match_radius_m', 'Match by position within', 'm', 'A survey point with an unknown ID is matched to the nearest pile within this distance.'],
  ['offset_warn_m', 'Warn if off design position by more than', 'm', 'The point is kept and flagged in the import report.'],
  ['offset_reject_m', 'Reject if off design position by more than', 'm', 'Almost always a wrong point ID.'],
  ['jump_warn_m', 'Warn if the elevation changed by more than', 'm', 'Compared with the previous survey of the same pile.'],
];

/** The window and angle fields, worded for where heights are given. */
function optFields(technology) {
  if (technology !== 'tube') return OPT_FIELDS;
  const words = {
    reveal_nominal: ['Nominal torque-tube height (TTH)', 'Tube above the ground. Rows with their own design height in the master list (Row TTH) use theirs.'],
    delta_min: ['Lowest tube height, offset from nominal', 'Negative. Lowest TTH = design height + this.'],
    delta_max: ['Highest tube height, offset from nominal', 'Highest TTH = design height + this.'],
  };
  return OPT_FIELDS.map(([k, label, unit, help]) => (words[k] ? [k, words[k][0], unit, words[k][1]] : [k, label, unit, help]));
}

/** Tracker technology and the pile types of the master list. */
function renderTechnology(settings) {
  const sel = $('[name="technology"]');
  sel.value = settings.technology || 'top';
  const counts = new Map();
  for (const t of cache.state?.piles?.type ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
  for (const r of settings.pile_rules || []) if (!counts.has(r.pile_type)) counts.set(r.pile_type, 0);
  const rule = (t) => (settings.pile_rules || []).find((r) => r.pile_type.trim().toLowerCase() === String(t).trim().toLowerCase());
  const types = [...counts.keys()].sort((a, b) => (counts.get(b) - counts.get(a)) || String(a).localeCompare(b));
  const draw = () => {
    const tube = sel.value === 'tube';
    $('#tech-help').textContent = tube
      ? 'The window is the torque-tube height above the ground (TTH); each pile type sits its drop below the tube.'
      : 'The window is the reveal: the top of pile above the ground. Every pile ends at the tube.';
    $('#pile-rules').innerHTML = types.length
      ? `<thead><tr><th>Pile type</th><th class="num">Piles</th>${tube ? '<th>Top below the tube (m)</th>' : ''}<th>Motor / drive</th></tr></thead><tbody>${types.map((t, k) => {
        const r = rule(t);
        return `<tr data-type="${esc(t)}"><td><b>${esc(t || '(none)')}</b></td><td class="num">${int(counts.get(t))}</td>${tube ? `<td><input type="number" step="0.001" min="0" max="5" data-drop value="${r ? r.drop_m : 0}" aria-label="Drop of ${esc(t)}"></td>` : `<td hidden><input type="number" data-drop value="${r ? r.drop_m : 0}"></td>`}<td><label class="check"><input type="checkbox" data-motor${(r ? r.motor : isMotorPile(t)) ? ' checked' : ''}> carries the drive</label></td></tr>`;
      }).join('')}</tbody>`
      : '<tbody><tr><td class="muted">Import the master pile list to see its pile types.</td></tr></tbody>';
    drawLimits(settings.pile_limits || []);
    $('#opt-title').innerHTML = tube ? 'Tracker &amp; tube height' : 'Tracker &amp; reveal';
    const cur = Object.fromEntries(OPT_FIELDS.map(([k]) => [k, $(`[name="${k}"]`)?.value ?? settings[k]]));
    $('#settings-opt').innerHTML = settingsInputs(optFields(sel.value), cur);
  };
  sel.onchange = () => { const keep = readPileLimits(); draw(); drawLimits(keep); floodRule(); };
  $('#limits-file').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) {
      try { await loadLimitsFile(f); } catch (err) { toast(err.message, true); }
    }
  };
  draw();
}

/** Pile limits table: one row per part (Description) of the master list, else per pile type. */
function drawLimits(limits) {
  const p = cache.state?.piles;
  const rows = new Map();
  if (p) {
    const byDesc = p.desc.some((d) => d);
    for (let i = 0; i < p.id.length; i++) {
      const key = byDesc && p.desc[i] ? p.desc[i] : p.type[i];
      const r = rows.get(key) ?? { key, n: 0 };
      r.n += 1;
      rows.set(key, r);
    }
  }
  for (const l of limits) {
    if (![...rows.keys()].some((k) => k.trim().toLowerCase() === l.key.trim().toLowerCase())) rows.set(l.key, { key: l.key, n: 0 });
  }
  const lim = (k) => limits.find((l) => l.key.trim().toLowerCase() === String(k).trim().toLowerCase());
  const list = [...rows.values()].sort((a, b) => natural(a.key, b.key));
  const val = (v) => (v == null ? '' : v);
  $('#pile-limits').innerHTML = list.length
    ? `<thead><tr><th>Part / type</th><th class="num">Piles</th><th>Lowest reveal (m)</th><th>Highest reveal (m)</th></tr></thead><tbody>${list.map((r) => {
      const l = lim(r.key);
      return `<tr data-key="${esc(r.key)}"><td><b>${esc(r.key || '(none)')}</b></td><td class="num">${int(r.n)}</td><td><input type="number" step="0.001" min="0" max="10" data-min value="${val(l?.min_reveal_m)}" aria-label="Lowest reveal of ${esc(r.key)}"></td><td><input type="number" step="0.001" min="0" max="10" data-max value="${val(l?.max_reveal_m)}" aria-label="Highest reveal of ${esc(r.key)}"></td></tr>`;
    }).join('')}</tbody>`
    : '<tbody><tr><td class="muted">Import the master pile list to see its parts.</td></tr></tbody>';
}

/** Pile limits from the table: the rows with a value. */
function readPileLimits() {
  const num = (el) => (el.value.trim() === '' ? null : Number(el.value));
  return [...document.querySelectorAll('#pile-limits tr[data-key]')].map((tr) => ({
    key: tr.dataset.key,
    min_reveal_m: num(tr.querySelector('[data-min]')),
    max_reveal_m: num(tr.querySelector('[data-max]')),
  })).filter((l) => l.min_reveal_m != null || l.max_reveal_m != null);
}

/** Pile limits from a CSV file: part (or pile type); lowest reveal; highest reveal. */
async function loadLimitsFile(file) {
  const text = await file.text();
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) throw new Error('The file is empty.');
  const sep = (lines[0].match(/;/g) || []).length >= (lines[0].match(/,/g) || []).length ? ';' : ',';
  const num = (s) => {
    const t = String(s ?? '').trim().replace(',', '.');
    const v = Number(t);
    return t === '' || !Number.isFinite(v) ? null : v;
  };
  const out = [];
  for (const line of lines) {
    const f = line.split(sep).map((x) => x.trim().replace(/^"|"$/g, ''));
    if (!f[0] || (num(f[1]) == null && num(f[2]) == null)) continue; // header or empty
    out.push({ key: f[0], min_reveal_m: num(f[1]), max_reveal_m: num(f[2]) });
  }
  if (!out.length) throw new Error('No limits found: one line per part or pile type, then the lowest and highest reveal (m).');
  const known = new Set([...document.querySelectorAll('#pile-limits tr[data-key]')].map((tr) => tr.dataset.key.trim().toLowerCase()));
  const keep = readPileLimits().filter((l) => !out.some((o) => o.key.toLowerCase() === l.key.toLowerCase()));
  drawLimits([...keep, ...out]);
  const unknown = out.filter((o) => !known.has(o.key.trim().toLowerCase())).length;
  toast(`${out.length} pile limits loaded${unknown ? ` (${unknown} for parts not in the master list)` : ''}. Save settings to use them.`);
}

/** Pile type rules from the table: only those that say more than the type's name. */
function readPileRules() {
  return $$('#pile-rules tr[data-type]').map((tr) => ({
    pile_type: tr.dataset.type,
    drop_m: Number(tr.querySelector('[data-drop]').value) || 0,
    motor: tr.querySelector('[data-motor]').checked,
  })).filter((r) => r.drop_m !== 0 || r.motor !== isMotorPile(r.pile_type) || (cache.summary?.settings?.pile_rules || []).some((x) => x.pile_type === r.pile_type));
}

function settingsInputs(fields, values) {
  return fields.map(([k, label, unit, help]) => `<label class="field"><span>${label} (${unit})</span>
    <input type="number" step="any" name="${k}" value="${values[k]}" required><small>${help}</small></label>`).join('');
}

function renderDatabaseCard(sum) {
  if (BROWSER) {
    $('#db-where').textContent = 'Stored in this browser';
    $('#db-help').textContent = 'Everything is stored in this browser, on this computer only: nothing is sent to a server. Download a copy regularly as a backup. Clearing this site\'s data in the browser, or using another browser or computer, starts from an empty database. A copy can be opened here (Open a database file) or in the desktop program (save it as tracker-top.db next to tracker-top.exe).';
  } else {
    $('#db-where').textContent = sum.summary.db_path;
    $('#db-help').textContent = 'Everything is in this one file. Download a copy as a backup (or copy the file while the program is closed). A copy can also be opened in the browser version (Settings > Database > Open a database file).';
  }
}

// ---------------------------------------------------------------- dispatch / installation

/** Today on this computer's clock, as YYYY-MM-DD. */
function localDay(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Ask the day piles were dispatched or installed: the date, or null if cancelled. */
function askStatusDay(kind, count) {
  const word = kind === 'dispatched' ? 'dispatched' : 'installed';
  const today = localDay();
  return new Promise((resolve) => {
    const d = $('#dialog');
    let answer = null;
    d.addEventListener('close', () => resolve(answer), { once: true });
    openDialog(`<h2>${count === 1 ? 'Pile' : `${int(count)} piles`} ${word}</h2>
      <p class="ink2" style="margin:8px 0 12px">On which day ${count === 1 ? 'was it' : 'were they'} ${word}? The day is kept with the tick and goes to the exports (${kind === 'dispatched' ? 'Dispatched On' : 'Installed On'}).</p>
      <label class="field"><span>${word === 'dispatched' ? 'Dispatch' : 'Installation'} date</span><input type="date" id="status-day" value="${today}" max="${today}"></label>`,
    [['Cancel', null], [`Mark ${word}`, () => {
      const v = $('#status-day').value;
      if (!v) { toast('Choose a date.', true); return false; }
      if (v > today) { toast('The date cannot be in the future.', true); return false; }
      answer = v;
      return true;
    }, 'primary']]);
    setTimeout(() => $('#status-day')?.focus(), 0);
  });
}

/**
 * Tick (`on`) or untick piles (indices) as dispatched or installed. Ticking
 * asks the day it happened; returns false if that was cancelled.
 */
async function setPileStatus(idx, kind, on) {
  const p = cache.state?.piles;
  if (!p || !idx.length) return true;
  const col = kind === 'dispatched' ? p.disp : p.inst;
  const todo = on ? idx.filter((i) => !col[i]).length : idx.length;
  let date = null;
  if (on && todo) {
    date = await askStatusDay(kind, todo);
    if (!date) return false;
  }
  const by = sync?.state.name || '';
  const r = await api('PUT', 'api/piles/status', { piles: idx.map((i) => p.id[i]), kind, on, by, date });
  for (const i of idx) col[i] = on ? (col[i] || date) : null;
  const word = kind === 'dispatched' ? 'dispatched' : 'installed';
  toast(r.changed ? `${int(r.changed)} pile${r.changed === 1 ? '' : 's'} ${on ? `marked ${word} on ${date}` : `no longer marked ${word}`}.` : `Nothing to change: already ${on ? '' : 'not '}${word}.`);
  afterStatusChange();
  return true;
}

function afterStatusChange() {
  if (current === 'production') drawProduction();
  if (current === 'results') {
    drawTrackerTable();
    if (pileColsFor) drawPileTable(pileColsFor);
  }
  if (map && map.mode === 'site') { map.classify(); map.draw(); }
}

/** The bar of actions on selected piles. `onClear` empties the selection. */
function bulkBar(el, idx, label, onClear) {
  el.hidden = !idx.length;
  if (!idx.length) { el.innerHTML = ''; return; }
  el.innerHTML = `<b>${label}</b>
    <button type="button" class="btn small" data-act="dispatched:1">Mark dispatched</button>
    <button type="button" class="btn small" data-act="installed:1">Mark installed</button>
    <button type="button" class="btn small ghost" data-act="dispatched:0">Undo dispatched</button>
    <button type="button" class="btn small ghost" data-act="installed:0">Undo installed</button>
    <button type="button" class="linkish" data-act="clear">Clear selection</button>`;
  el.onclick = async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    if (act === 'clear') { onClear(); return; }
    const [kind, on] = act.split(':');
    try { await setPileStatus(idx, kind, on === '1'); } catch (err) { toast(err.message, true); }
  };
}

/** Production tab: piles (indices) and trackers (names) selected for a change. */
const prodSel = new Set();
const prodTrk = new Set();
const ps = { limit: 300 };

function trackerPiles(names) {
  const out = [];
  for (const t of cache.state.trackers) if (names.has(t.tracker)) for (let i = t.first_pile; i < t.first_pile + t.n_piles; i++) out.push(i);
  return out;
}

/** Trackers of the Production list, with the piles shown for each. */
function prodRows() {
  const p = cache.state.piles;
  const q = $('#p-search').value.trim().toLowerCase();
  const block = $('#p-block').value;
  const want = $('#p-state').value;
  const keep = (i) => (want === 'todo' ? !p.disp[i] && !p.inst[i] : want === 'disp' ? !!p.disp[i] && !p.inst[i] : want === 'inst' ? !!p.inst[i] : true);
  const out = [];
  for (const t of cache.state.trackers) {
    if (block && t.block !== block) continue;
    const trackerHit = !q || t.tracker.toLowerCase().includes(q);
    const piles = [];
    for (let i = t.first_pile; i < t.first_pile + t.n_piles; i++) {
      if (keep(i) && (trackerHit || p.id[i].toLowerCase().includes(q))) piles.push(i);
    }
    if (piles.length) out.push([t, piles]);
  }
  return out;
}

function drawProduction() {
  const p = cache.state.piles;
  const n = p.id.length;
  let disp = 0, inst = 0;
  for (let i = 0; i < n; i++) { if (p.disp[i]) disp += 1; if (p.inst[i]) inst += 1; }
  const pct = (a) => (n ? `${((100 * a) / n).toFixed(1)} %` : '');
  $('#prod-stats').innerHTML = `<div class="stat"><b>${int(n)}</b><span>piles</span></div>
    <div class="stat"><b>${int(disp)}</b><span>dispatched · ${pct(disp)}</span></div>
    <div class="stat"><b>${int(inst)}</b><span>installed · ${pct(inst)}</span></div>
    <div class="stat"><b>${int(n - disp)}</b><span>not dispatched yet</span></div>`;
  const rows = prodRows();
  const piles = rows.reduce((a, [, ps]) => a + ps.length, 0);
  $('#p-count').textContent = `${int(rows.length)} tracker${rows.length === 1 ? '' : 's'} · ${int(piles)} pile${piles === 1 ? '' : 's'}`;
  const tick = (kind, i, on) => `<input type="checkbox" data-status="${kind}" data-i="${i}"${on ? ' checked' : ''} aria-label="${esc(p.id[i])} ${kind}">${on ? ` <span class="day">${esc(String(on).slice(0, 10))}</span>` : ''}`;
  const html = [];
  for (const [t, list] of rows.slice(0, ps.limit)) {
    const all = (col) => list.every((i) => col[i]);
    const count = (col) => list.filter((i) => col[i]).length;
    html.push(`<tr class="trk"><td class="sel-cell"><input type="checkbox" data-ptrk="${esc(t.tracker)}"${prodTrk.has(t.tracker) ? ' checked' : ''} aria-label="Select tracker ${esc(t.tracker)}"></td>
      <td>${esc(t.tracker)}</td><td></td><td>${esc(t.block)}</td>
      <td class="tick"><span class="count">${count(p.sdate)}/${list.length}</span></td>
      <td class="tick"><input type="checkbox" data-trk-status="dispatched" data-t="${esc(t.tracker)}"${all(p.disp) ? ' checked' : ''} aria-label="All of ${esc(t.tracker)} dispatched"> <span class="count">${count(p.disp)}/${list.length}</span></td>
      <td class="tick"><input type="checkbox" data-trk-status="installed" data-t="${esc(t.tracker)}"${all(p.inst) ? ' checked' : ''} aria-label="All of ${esc(t.tracker)} installed"> <span class="count">${count(p.inst)}/${list.length}</span></td></tr>`);
    for (const i of list) {
      html.push(`<tr><td class="sel-cell"><input type="checkbox" data-psel="${i}"${prodSel.has(i) ? ' checked' : ''} aria-label="Select ${esc(p.id[i])}"></td>
        <td class="pile">${esc(p.id[i])}</td><td class="muted">${esc(t.tracker)}</td><td class="muted">${esc(t.block)}</td>
        <td class="tick">${p.sdate[i] ? `<span class="day">${esc(p.sdate[i])}</span>` : '<span class="muted">–</span>'}</td>
        <td class="tick">${tick('dispatched', i, p.disp[i])}</td><td class="tick">${tick('installed', i, p.inst[i])}</td></tr>`);
    }
  }
  const more = rows.length > ps.limit ? `<tr><td colspan="7" style="text-align:center"><button class="btn small" id="p-more">Show ${int(Math.min(300, rows.length - ps.limit))} more trackers</button></td></tr>` : '';
  $('#prod-table').innerHTML = `<thead><tr><th class="sel-cell"></th><th>Pile ID</th><th>Tracker</th><th>Block</th><th class="tick" title="Day of the latest field survey (from the survey file's name)">Surveyed</th><th class="tick">Dispatched</th><th class="tick">Installed</th></tr></thead><tbody>${html.join('') || '<tr><td colspan="7" class="muted">No pile matches these filters.</td></tr>'}${more}</tbody>`;
  $('#p-more')?.addEventListener('click', () => { ps.limit += 300; drawProduction(); });
  drawProdBulk();
}

function drawProdBulk() {
  const idx = [...new Set([...prodSel, ...trackerPiles(prodTrk)])];
  const parts = [prodTrk.size ? `${int(prodTrk.size)} tracker${prodTrk.size === 1 ? '' : 's'}` : '', prodSel.size ? `${int(prodSel.size)} pile${prodSel.size === 1 ? '' : 's'}` : ''].filter(Boolean);
  bulkBar($('#prod-bulk'), idx, `${parts.join(' + ')} selected (${int(idx.length)} piles)`, () => { prodSel.clear(); prodTrk.clear(); drawProduction(); });
}

renderers.production = async () => {
  await Promise.all([loadState(), loadSummary()]);
  const blocks = [...new Set(cache.state.trackers.map((t) => t.block))].sort(natural);
  fillSelect($('#p-block'), blocks.map((b) => [b, null]), 'All blocks', Object.fromEntries(blocks.map((b) => [b, `Block ${b}`])));
  drawProduction();
};
['#p-search', '#p-block', '#p-state'].forEach((sel) => $(sel).addEventListener('input', () => { ps.limit = 300; if (cache.state) drawProduction(); }));

// Ticks and selection boxes (the list is redrawn, so listen on the page).
document.addEventListener('change', async (e) => {
  const box = e.target;
  if (!(box instanceof HTMLInputElement)) return;
  if (box.dataset.status != null) {
    const i = Number(box.dataset.i);
    try { if (!(await setPileStatus([i], box.dataset.status, box.checked))) box.checked = !box.checked; } catch (err) { box.checked = !box.checked; toast(err.message, true); }
  } else if (box.dataset.trkStatus != null) {
    // A tracker's line: every pile of it shown in the list.
    const row = prodRows().find(([t]) => t.tracker === box.dataset.t);
    try { if (!(await setPileStatus(row ? row[1] : [], box.dataset.trkStatus, box.checked))) box.checked = !box.checked; } catch (err) { box.checked = !box.checked; toast(err.message, true); }
  } else if (box.dataset.psel != null) {
    const i = Number(box.dataset.psel);
    if (box.checked) prodSel.add(i); else prodSel.delete(i);
    drawProdBulk();
  } else if (box.dataset.ptrk != null) {
    if (box.checked) prodTrk.add(box.dataset.ptrk); else prodTrk.delete(box.dataset.ptrk);
    drawProdBulk();
  }
});

/** Google OAuth client ID: the shared database's, else the site's. */
const driveClientId = () => sync?.state?.drive?.clientId || CONFIG.googleClientId || '';

/** The Google Drive folder watch in Settings > Survey import. */
function renderDriveWatch() {
  const w = driveWatch;
  $('#dwatch-link').value = w.link || $('#dwatch-link').value;
  $('#dwatch-start').textContent = w.folder ? 'Watch another folder' : 'Watch this folder';
  $('#dwatch-resume').hidden = !w.needs_signin;
  $('#dwatch-stop').hidden = !w.folder;
  const events = w.events.map((e) => `<tr><td class="muted">${esc(e.at)}</td><td>${esc(e.file)}</td><td>${e.accepted ? '<span class="pill ok">✓ Imported</span>' : '<span class="pill bad">✕ Not imported</span>'}</td><td class="ink2">${esc(e.message)}</td></tr>`).join('');
  $('#dwatch-status').innerHTML = w.folder
    ? `<p class="ink2">Watching <b>${esc(w.folder)}</b> · ${w.error ? `<span style="color:var(--critical-text)">${esc(w.error)}</span>` : `last check ${esc(w.last_scan || 'pending')} · ${int(w.files_seen)} files checked`}</p>
       ${events ? `<div class="table-wrap" style="margin-top:8px"><table><thead><tr><th>Time</th><th>File</th><th>Result</th><th>Details</th></tr></thead><tbody>${events}</tbody></table></div>` : '<p class="muted" style="margin-top:6px">No new file seen yet.</p>'}`
    : (driveClientId() ? '' : '<p class="muted">Needs the Google OAuth client ID: Settings > Database > Shared database.</p>');
}

$('#dwatch-start').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    await watchDriveFolder($('#dwatch-link').value, driveClientId());
    toast(`Watching the Google Drive folder ${driveWatch.folder}.`);
  } catch (err) { toast(err.message, true); }
  btn.disabled = false;
  renderDriveWatch();
});
$('#dwatch-resume').addEventListener('click', async () => {
  try { await resumeDriveWatch(); } catch (err) { toast(err.message, true); }
  renderDriveWatch();
});
$('#dwatch-stop').addEventListener('click', () => { stopDriveWatch(); renderDriveWatch(); toast('No longer watching the Google Drive folder.'); });

function renderBrowserWatch() {
  const w = browser.watch;
  const supported = browser.folderAccessSupported();
  $('#watch-choose').disabled = !supported;
  $('#watch-choose').textContent = w.folder ? 'Choose another folder…' : 'Choose a folder…';
  $('#watch-resume').hidden = !w.needs_permission;
  $('#watch-stop').hidden = !w.folder;
}

if (BROWSER) {
  $('#watch-choose').addEventListener('click', async () => {
    try { await browser.chooseFolder(); toast(`Watching ${browser.watch.folder}.`); } catch (e) { if (e.name !== 'AbortError') toast(e.message, true); }
    await renderers.settings();
  });
  $('#watch-resume').addEventListener('click', async () => { await browser.resumeWatching(); await renderers.settings(); });
  $('#watch-stop').addEventListener('click', async () => { await browser.stopWatching(); await renderers.settings(); });
  $('#db-open').addEventListener('click', () => { $('#db-file').value = ''; $('#db-file').click(); });
  $('#db-file').addEventListener('change', () => {
    const file = $('#db-file').files[0];
    if (!file) return;
    openDialog(`<h2>Open ${esc(file.name)}?</h2><p class="ink2" style="margin-top:8px">It replaces the database stored in this browser. Download a copy of the current one first if you may need it.</p>`,
      [['Cancel', null], ['Open it', async () => {
        await browser.restore(file);
        toast(`${file.name} opened.`);
        await refresh();
      }, 'danger']]);
  });
  $('#db-reset').addEventListener('click', () => {
    openDialog('<h2>Start a new, empty database?</h2><p class="ink2" style="margin-top:8px">Everything stored in this browser (master list, surveys, results) is deleted. Download a copy first if you may need it.</p>',
      [['Cancel', null], ['Delete and start again', async () => {
        await browser.reset();
        toast('Empty database started.');
        await refresh();
      }, 'danger']]);
  });
}
document.querySelectorAll('.browser-only').forEach((el) => { el.hidden = !BROWSER; });
document.querySelectorAll('.desktop-only').forEach((el) => { el.hidden = BROWSER; });

let settingsGroup = (() => { try { return localStorage.getItem('tracker-top.settings-group') || 'limits'; } catch { return 'limits'; } })();
function showSettingsGroup(g) {
  settingsGroup = g;
  try { localStorage.setItem('tracker-top.settings-group', g); } catch { /* not kept */ }
  $$('#tab-settings .settings-nav button').forEach((b) => b.setAttribute('aria-current', String(b.dataset.group === g)));
  $$('#tab-settings .settings-body [data-group]').forEach((el) => { el.hidden = !el.dataset.group.split(' ').includes(g); });
}
$$('#tab-settings .settings-nav button').forEach((b) => b.addEventListener('click', () => showSettingsGroup(b.dataset.group)));

renderers.settings = async () => {
  showSettingsGroup(settingsGroup);
  const [{ settings, defaults, watch_folder }, sum, opts] = await Promise.all([api('GET', 'api/settings'), loadSummary(true), api('GET', 'api/export/options')]);
  const profileSelect = $('[name="auto_export_profile"]');
  const names = [...new Set([...opts.profiles.map((p) => p.name), settings.auto_export_profile])];
  profileSelect.innerHTML = names.map((n) => `<option>${esc(n)}</option>`).join('');
  $('#settings-opt').innerHTML = settingsInputs(optFields(settings.technology), settings);
  renderTechnology(settings);
  // Pile type counts come with the pile list: fill them in once it is loaded,
  // without holding up the rest of the form.
  if (!cache.state) loadState().then(() => { if (current === 'settings') renderTechnology({ ...settings, technology: $('[name="technology"]').value, pile_rules: readPileRules(), pile_limits: readPileLimits() }); }).catch(() => {});
  $('#settings-match').innerHTML = settingsInputs(MATCH_FIELDS, settings);
  const setFlood = (v) => {
    $('[name="flood_mode"]').value = v.flood_mode;
    $('[name="flood_pile_height_m"]').value = v.flood_pile_height_m;
    $('[name="flood_module_clearance_m"]').value = v.flood_module_clearance_m;
    $('[name="flood_freeboard_m"]').value = v.flood_freeboard_m;
    floodRule();
    $('[name="epsg"]').value = v.epsg ?? '';
    $('[name="fixed_spans"]').checked = !!v.fixed_spans;
    $('[name="align_rows"]').checked = !!v.align_rows;
    $('[name="shift_warn_m"]').value = v.shift_warn_m;
    $('[name="auto_export"]').checked = !!v.auto_export;
    $('[name="auto_export_folder"]').value = v.auto_export_folder;
    $('[name="auto_export_profile"]').value = v.auto_export_profile;
    $('[name="auto_export_require_ok"]').checked = !!v.auto_export_require_ok;
  };
  setFlood(settings);
  $('#watch-folder').value = watch_folder || '';
  renderDatabaseCard(sum);
  renderShareCard();
  $('#settings-defaults').onclick = () => {
    $('#settings-opt').innerHTML = settingsInputs(optFields(defaults.technology), defaults);
    renderTechnology(defaults);
    $('#settings-match').innerHTML = settingsInputs(MATCH_FIELDS, defaults);
    setFlood(defaults);
    toast('Defaults restored in the form. Click Save settings to apply them.');
  };
  const w = BROWSER ? browser.watch : sum.watch;
  if (BROWSER) renderBrowserWatch();
  renderDriveWatch();
  const events = (w.events || []).map((e) => `<tr><td class="muted">${esc(e.at)}</td><td>${esc(e.file)}</td><td>${e.accepted ? '<span class="pill ok">✓ Imported</span>' : '<span class="pill bad">✕ Not imported</span>'}</td><td class="ink2">${esc(e.message)}</td></tr>`).join('');
  $('#watch-status').innerHTML = (BROWSER ? w.folder : watch_folder)
    ? `<p class="ink2">${w.error ? `<span style="color:var(--critical-text)">${esc(w.error)}</span>` : `Last scan: ${esc(w.last_scan || 'pending')} · ${int(w.files_seen)} files checked`}</p>
       ${events ? `<div class="table-wrap" style="margin-top:8px"><table><thead><tr><th>Time</th><th>File</th><th>Result</th><th>Details</th></tr></thead><tbody>${events}</tbody></table></div>` : `<p class="muted" style="margin-top:6px">No new file seen since ${BROWSER ? 'the page was opened' : 'the program started'}.</p>`}`
    : (BROWSER && !browser.folderAccessSupported()
      ? '<p class="muted">This browser cannot read folders: use Microsoft Edge or Google Chrome for the watch folder. Files can always be dropped on the Import page.</p>'
      : '');
};

$('#settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const settings = {};
  for (const [k] of [...OPT_FIELDS, ...MATCH_FIELDS]) settings[k] = Number($(`[name="${k}"]`).value);
  settings.technology = $('[name="technology"]').value;
  settings.pile_rules = readPileRules();
  settings.pile_limits = readPileLimits();
  settings.flood_mode = $('[name="flood_mode"]').value;
  for (const k of ['flood_pile_height_m', 'flood_module_clearance_m', 'flood_freeboard_m']) settings[k] = Number($(`[name="${k}"]`).value);
  const epsg = $('[name="epsg"]').value.trim();
  settings.epsg = epsg ? Number(epsg) : null;
  settings.fixed_spans = $('[name="fixed_spans"]').checked;
  settings.align_rows = $('[name="align_rows"]').checked;
  settings.shift_warn_m = Number($('[name="shift_warn_m"]').value);
  settings.auto_export = $('[name="auto_export"]').checked;
  settings.auto_export_folder = $('[name="auto_export_folder"]').value.trim();
  settings.auto_export_profile = $('[name="auto_export_profile"]').value;
  settings.auto_export_require_ok = $('[name="auto_export_require_ok"]').checked;
  const btn = e.submitter;
  if (btn) btn.disabled = true;
  try {
    const res = await api('PUT', 'api/settings', { settings, watch_folder: BROWSER ? null : ($('#watch-folder').value.trim() || null) });
    toast(`Settings saved. ${runText(res.run)}`);
    await refresh();
  } catch (err) {
    toast(err.message, true);
  } finally {
    if (btn) btn.disabled = false;
  }
});

// ---------------------------------------------------------------- updates

// Browser version: browsers and company proxies may keep the old site's files
// for a while after an update. version.json is read past every cache; when it
// names another build, offer to reload. The new address (?v=...) makes sure the
// page itself is fetched again.
let updateOffered = false;
async function checkForUpdate() {
  if (updateOffered) return;
  try {
    const res = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return;
    const { build } = await res.json();
    if (!build || build === window.TRACKER_TOP_BUILD) return;
    updateOffered = true;
    const bar = document.createElement('div');
    bar.className = 'update-bar';
    bar.innerHTML = '<span>A new version of tracker-top is available.</span> <button class="btn small primary" type="button">Reload now</button>';
    bar.querySelector('button').addEventListener('click', () => {
      location.replace(`${location.pathname}?v=${encodeURIComponent(build)}${location.hash}`);
    });
    document.body.prepend(bar);
  } catch { /* offline: try again later */ }
}

/** The flood rule in words, from the three flood inputs. */
function floodRule() {
  const n = (k) => Number($(`[name="${k}"]`).value);
  const h = n('flood_pile_height_m'), c = n('flood_module_clearance_m'), f = n('flood_freeboard_m');
  if (![h, c, f].every(Number.isFinite)) return;
  const clear = f + h - c, free = c - f;
  const level = $('[name="flood_mode"]').value === 'elevation';
  // With heights on the torque tube the rule holds for the tube: the
  // reference height is then the tube's above the ground.
  const tube = $('[name="technology"]')?.value === 'tube';
  const what = tube ? 'torque tube' : 'top of pile';
  const ref = tube ? 'tube height' : 'pile';
  $('#flood-rule').innerHTML = `Rule: <b>${what} ≥ flood ${level ? 'level' : 'water level (ground + depth)'} + ${clear.toFixed(3)} m</b> (${f.toFixed(2)} m freeboard + ${(h - c).toFixed(3)} m from the ${what} to the lowest module edge). With a ${h.toFixed(3)} m ${ref}, water up to ${free.toFixed(2)} m deep needs no raise; deeper, the ${tube ? 'tube' : 'pile'} is raised by depth − ${free.toFixed(2)} m (e.g. 0.45 m of water: +${Math.max(0, 0.45 - free).toFixed(2)} m, ${ref} ${(h + Math.max(0, 0.45 - free)).toFixed(3)} m). The optimiser raises ${tube ? 'the tube' : 'a pile'} only when it would otherwise be lower.${tube ? ' Set the reference height and module clearance for the tube.' : ''}`;
}
['flood_mode', 'flood_pile_height_m', 'flood_module_clearance_m', 'flood_freeboard_m'].forEach((k) => $(`[name="${k}"]`).addEventListener('input', floodRule));

// ---------------------------------------------------------------- start

async function poll() {
  // Pick up watch-folder imports made in the background.
  try {
    const before = cache.summary;
    const after = await api('GET', 'api/summary');
    const sig = (s) => s && `${s.summary.imports}/${s.summary.last_run?.run_id}`;
    if (before && sig(before) !== sig(after)) {
      sync?.changed();
      cache.summary = after;
      cache.state = null;
      updateHeader();
      const ev = (BROWSER ? browser.watch : after.watch).events?.[0];
      if (ev) toast(`Watch folder: ${ev.file}: ${ev.message}`, !ev.accepted);
      if (current !== 'import') await show(current, true);
    }
  } catch { /* server stopped */ }
}

(async () => {
  if (BROWSER) {
    document.body.classList.add('browser-mode');
    browser = await import('./browser.js');
    browser.keepStorage();
    browser.onWatchEvent(() => poll(true));
    await browser.restoreWatch();
    // Exports and the database copy are generated in the page, then saved.
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[href^="api/"]');
      if (!a) return;
      e.preventDefault();
      a.setAttribute('aria-busy', 'true');
      browser.download(a.getAttribute('href'))
        .catch((err) => toast(err.message, true))
        .finally(() => a.removeAttribute('aria-busy'));
      toast('Preparing the download…');
    });
  }
  try {
    await loadSummary();
    updateHeader();
    if (BROWSER) {
      const n = await browser.notice();
      if (n) toast(n, true);
    }
  } catch (e) {
    toast(`Cannot reach the program: ${e.message}`, true);
  }
  sync = createSync({
    json: apiCall,
    bytes: apiRaw,
    changed: async (rep) => {
      const who = rep.saved_by ? ` (saved by ${rep.saved_by}, ${utcText(rep.saved_at)})` : '';
      if (rep.action === 'adopted') toast(rep.message && !rep.saved_by ? rep.message : `Updated from the shared database${who}.`);
      else if (rep.action === 'merged') toast(`Merged with the shared database${who}: ${rep.imports_added} import${rep.imports_added === 1 ? '' : 's'} from this computer added${rep.voids_applied ? `, ${rep.voids_applied} voided` : ''}.`);
      else if (rep.message) toast(rep.message);
      await refresh();
    },
    exported: (text) => toast(text),
  });
  let shownError = '';
  sync.onUpdate((st) => {
    // A new sync problem: say why at once (the chip only says "Sync problem").
    if (st.phase === 'error' && st.message && st.message !== shownError) toast(`Shared database: ${st.message}`, true);
    if (st.phase === 'error') shownError = st.message; else if (st.phase === 'idle') shownError = '';
    renderSyncChip();
    renderShareSummary();
    if (current === 'settings') renderShareCard();
  });
  await show(location.hash.slice(1) || 'overview', true);
  sync.load().catch((e) => toast(`Shared database: ${e.message}`, true)).finally(() => {
    // The Google Drive folder watch of this browser, if any.
    initDriveWatch({
      api,
      imported: async () => {
        const ev = driveWatch.events[0];
        if (ev) toast(`Google Drive: ${ev.file}: ${ev.message}`, !ev.accepted);
        await refresh();
      },
    }, driveClientId());
    // Its status follows each check.
    setInterval(() => { if (current === 'settings') renderDriveWatch(); }, 5000);
  });
  setInterval(poll, 15000);
  if (window.TRACKER_TOP_BUILD) {
    checkForUpdate();
    setInterval(checkForUpdate, 5 * 60_000);
    window.addEventListener('focus', checkForUpdate);
  }
})();

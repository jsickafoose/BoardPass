/* ---------- utilities ---------- */
'use strict';

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
      else e.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const k of kids.flat()) {
    if (k === null || k === undefined || k === false) continue;
    e.appendChild(typeof k === 'string' || typeof k === 'number' ? document.createTextNode(String(k)) : k);
  }
  return e;
}

const SVGNS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs) {
  const e = document.createElementNS(SVGNS, tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/* KiCad text markup -> plain text (~{overbar}, _{sub}, ^{sup}, {slash}) */
function kiText(s) {
  if (!s) return '';
  let prev;
  do { prev = s; s = s.replace(/[~_^]\{([^{}]*)\}/g, '$1'); } while (s !== prev);
  return s.replace(/\{slash\}/g, '/').replace(/\{backslash\}/g, '\\').replace(/\{dblquote\}/g, '"')
    .replace(/\{colon\}/g, ':').replace(/\{lt\}/g, '<').replace(/\{gt\}/g, '>');
}

/* Puts `text` on the clipboard. Resolves true on success. Falls back to the
 * older copy command where the Clipboard API is unavailable or refused. */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) { /* fall back below */ }
  const ta = el('textarea', { style: { position: 'fixed', left: '-9999px', top: '0', opacity: '0' } });
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
  ta.remove();
  return ok;
}

function naturalCompare(a, b) {
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

/* ---------- compressed blob decoding (gzip + base64 in <script> tags) ---------- */
async function readBlob(id, kind) {
  const node = document.getElementById('blob-' + id);
  if (!node) return null;
  const b64 = node.textContent.trim();
  let bytes;
  try {
    const res = await fetch('data:application/octet-stream;base64,' + b64);
    bytes = res.body;
  } catch (e) {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    bytes = new Blob([arr]).stream();
  }
  const out = new Response(bytes.pipeThrough(new DecompressionStream('gzip')));
  if (kind === 'json') return out.json();
  if (kind === 'text') return out.text();
  return out.arrayBuffer();
}

/* ---------- units ---------- */
const Units = {
  mode: 'mm',
  fmt(mm, digits) {
    if (mm === undefined || mm === null || isNaN(mm)) return '';
    if (this.mode === 'mil') return (mm / 0.0254).toFixed(digits === undefined ? 1 : Math.max(0, digits - 2)) + ' mil';
    return mm.toFixed(digits === undefined ? 3 : digits) + ' mm';
  },
  fmtPt(p) { return this.fmt(p[0], 3).replace(/ (mm|mil)$/, '') + ', ' + this.fmt(p[1], 3); },
};

/* ---------- view settings ----------
 * Built-in values < defaults embedded in the file (#bp-settings, written by
 * the generator or by "Save view as default") < changes made in this browser,
 * which are kept per file so a regenerated file starts from its own defaults. */
const PRISTINE = (() => {
  // The app script runs before anything touches the DOM, so this is the markup
  // as shipped; it's used to write the file back out with new defaults.
  const app = document.getElementById('app'), tip = document.getElementById('tooltip');
  return {
    head: document.head.outerHTML,
    app: app ? app.outerHTML : '', tooltip: tip ? tip.outerHTML : '',
    nodes: Array.from(document.body.children),
  };
})();

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

const Settings = {
  file: {}, prefs: {}, key: '',
  PREFS_KEY: 'bp-prefs', MAX_FILES: 20,

  init(meta) {
    const node = document.getElementById('bp-settings');
    const text = node ? node.textContent : '';
    try { this.file = JSON.parse(text || '{}') || {}; } catch (e) { this.file = {}; }
    this.key = location.pathname + '|' + (meta.generated || '') + '|' + hashStr(text);
    try {
      const all = JSON.parse(localStorage.getItem(this.PREFS_KEY) || '{}');
      this.prefs = (all[this.key] && all[this.key].v) || {};
    } catch (e) { this.prefs = {}; }
  },
  get(k, def) {
    if (Object.prototype.hasOwnProperty.call(this.prefs, k)) return this.prefs[k];
    if (Object.prototype.hasOwnProperty.call(this.file, k)) return this.file[k];
    return def;
  },
  set(k, v) { this.prefs[k] = v; this.persist(); },
  persist: debounce(function () {
    const S = Settings;
    try {
      const all = JSON.parse(localStorage.getItem(S.PREFS_KEY) || '{}');
      all[S.key] = { t: Date.now(), v: S.prefs };
      const keys = Object.keys(all).sort((a, b) => all[b].t - all[a].t);
      for (const k of keys.slice(S.MAX_FILES)) delete all[k];
      localStorage.setItem(S.PREFS_KEY, JSON.stringify(all));
    } catch (e) { /* storage unavailable */ }
  }, 250),

  /* This page as an HTML file with `settings` embedded as its defaults. */
  buildFile(settings) {
    const tag = '<script type="application/json" id="bp-settings">' +
      JSON.stringify(settings).replace(/</g, '\\u003c') + '</script>';
    const parts = ['<!DOCTYPE html>\n<html lang="en">\n', PRISTINE.head, '\n<body>\n'];
    let placed = false;
    for (const n of PRISTINE.nodes) {
      if (n.id === 'app') parts.push(PRISTINE.app);
      else if (n.id === 'tooltip') parts.push(PRISTINE.tooltip);
      else if (n.id === 'bp-settings') { parts.push(tag); placed = true; }
      else {
        if (!placed && n.tagName === 'SCRIPT') { parts.push(tag, '\n'); placed = true; }
        parts.push(n.outerHTML);
      }
      parts.push('\n');
    }
    parts.push('</body>\n</html>\n');
    return new Blob(parts, { type: 'text/html' });
  },

  /* Returns 'picker' (written where the user chose), 'download', or false if cancelled. */
  async saveFile(blob) {
    const name = decodeURIComponent(location.pathname.split('/').pop() || '') || 'viewer.html';
    if (window.showSaveFilePicker) {
      let handle;
      try {
        handle = await window.showSaveFilePicker({
          suggestedName: name, types: [{ description: 'HTML file', accept: { 'text/html': ['.html', '.htm'] } }],
        });
      } catch (e) {
        if (e && e.name === 'AbortError') return false;
        handle = null;
      }
      if (handle) {
        const w = await handle.createWritable();
        await w.write(blob);
        await w.close();
        return 'picker';
      }
    }
    const a = el('a', { href: URL.createObjectURL(blob), download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    return 'download';
  },
};

/* ---------- geometry ---------- */
function distToSeg(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const qx = x1 + t * dx - px, qy = y1 + t * dy - py;
  return Math.sqrt(qx * qx + qy * qy);
}

function pointInRing(px, py, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inBox(px, py, b, m) {
  m = m || 0;
  return px >= b[0] - m && px <= b[2] + m && py >= b[1] - m && py <= b[3] + m;
}

function boxArea(b) { return Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]); }

function boxUnion(a, b) {
  if (!a) return b ? b.slice() : null;
  if (!b) return a.slice();
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

function boxAddPt(b, x, y, r) {
  r = r || 0;
  if (!b) return [x - r, y - r, x + r, y + r];
  b[0] = Math.min(b[0], x - r); b[1] = Math.min(b[1], y - r);
  b[2] = Math.max(b[2], x + r); b[3] = Math.max(b[3], y + r);
  return b;
}

function rotPt(x, y, deg) {
  const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return [x * c - y * s, x * s + y * c];
}

function wildcardRegex(q) {
  const s = q.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(q.includes('*') || q.includes('?') ? '^' + s + '$' : s, 'i');
}

function debounce(fn, ms) {
  let t = null;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

const Tooltip = {
  node: null,
  show(x, y, html) {
    this.node = this.node || $('#tooltip');
    this.node.innerHTML = html;
    this.node.classList.remove('hidden');
    const w = this.node.offsetWidth, h = this.node.offsetHeight;
    let left = x + 14, top = y + 16;
    if (left + w > window.innerWidth - 4) left = x - w - 10;
    if (top + h > window.innerHeight - 4) top = y - h - 10;
    this.node.style.left = left + 'px';
    this.node.style.top = top + 'px';
  },
  hide() { (this.node || $('#tooltip')).classList.add('hidden'); },
};

/* Pan/zoom helper shared by the 2D views. Transform maps world (mm) -> CSS px. */
class PanZoom {
  constructor(opts) {
    this.s = 1; this.tx = 0; this.ty = 0;
    this.flipX = false;
    this.minS = opts.minS || 0.05;
    this.maxS = opts.maxS || 400;
    this.onChange = opts.onChange;
  }
  toScreen(x, y) { return [(this.flipX ? -x : x) * this.s + this.tx, y * this.s + this.ty]; }
  toWorld(sx, sy) {
    const x = (sx - this.tx) / this.s;
    return [this.flipX ? -x : x, (sy - this.ty) / this.s];
  }
  fit(box, w, h, pad) {
    pad = pad === undefined ? 0.06 : pad;
    const bw = Math.max(1e-3, box[2] - box[0]), bh = Math.max(1e-3, box[3] - box[1]);
    this.s = Math.min(w / (bw * (1 + 2 * pad)), h / (bh * (1 + 2 * pad)));
    this.s = Math.max(this.minS, Math.min(this.maxS, this.s));
    const cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2;
    this.tx = w / 2 - (this.flipX ? -cx : cx) * this.s;
    this.ty = h / 2 - cy * this.s;
  }
  zoomAt(sx, sy, factor) {
    const ns = Math.max(this.minS, Math.min(this.maxS, this.s * factor));
    const f = ns / this.s;
    this.tx = sx - (sx - this.tx) * f;
    this.ty = sy - (sy - this.ty) * f;
    this.s = ns;
  }
}

/* Mouse interaction: left-drag or right-drag pans, wheel zooms, click selects. */
function attachPanZoom(target, pz, cb) {
  let drag = null;
  let lastClick = { t: 0, x: 0, y: 0 };
  target.addEventListener('contextmenu', e => e.preventDefault());
  target.addEventListener('pointerdown', e => {
    if (cb.beforeDown && cb.beforeDown(e)) return;
    drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: 0, button: e.button, id: e.pointerId };
    target.setPointerCapture(e.pointerId);
  });
  target.addEventListener('pointermove', e => {
    const r = target.getBoundingClientRect();
    if (drag && drag.id === e.pointerId) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      if (drag.moved > 4) {
        if (!drag.panning) { drag.panning = true; cb.panStart && cb.panStart(); }
        pz.tx += dx; pz.ty += dy;
        cb.changed();
      }
      drag.x = e.clientX; drag.y = e.clientY;
    } else if (cb.hover) {
      cb.hover(e.clientX - r.left, e.clientY - r.top, e);
    }
  });
  const end = e => {
    if (!drag || drag.id !== e.pointerId) return;
    const r = target.getBoundingClientRect();
    if (drag.panning) cb.panEnd && cb.panEnd();
    else if (drag.moved <= 4) {
      const now = performance.now();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      const dbl = now - lastClick.t < 380 && Math.abs(x - lastClick.x) < 5 && Math.abs(y - lastClick.y) < 5;
      lastClick = { t: dbl ? 0 : now, x, y };
      if (drag.button === 0) cb.click && cb.click(x, y, e, dbl);
      else if (drag.button === 2) cb.rightClick && cb.rightClick(x, y, e);
    }
    drag = null;
  };
  target.addEventListener('pointerup', end);
  target.addEventListener('pointercancel', end);
  target.addEventListener('pointerleave', () => { cb.leave && cb.leave(); });
  target.addEventListener('wheel', e => {
    e.preventDefault();
    const r = target.getBoundingClientRect();
    let d = e.deltaY;
    if (e.deltaMode === 1) d *= 30; else if (e.deltaMode === 2) d *= 300;
    const f = Math.pow(1.0015, -d);
    pz.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.max(0.5, Math.min(2, f)));
    cb.changed(true);
  }, { passive: false });
}

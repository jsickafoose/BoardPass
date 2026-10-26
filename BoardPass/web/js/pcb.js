/* ---------- PCB 2D view ----------
 *
 * The pad-outline geometry (chamferedRectPath, polysPath, padLocalPath) is
 * adapted from InteractiveHtmlBom's render.js,
 * https://github.com/openscopeproject/InteractiveHtmlBom
 * Copyright (c) 2018 qu1ck, MIT License. The full notice is in NOTICE.
 */

const MULTI = 'Multi-Layer';
const GROUP_ORDER = ['Copper', 'Solder Mask', 'Paste Mask', 'Silkscreen', 'Mechanical', 'Other'];
const PCB_COLORS = { bg: '#1f2125', board: '#000000', hole: '#2b2b2b', multi: '#C0C0C0', dim: 'rgba(0,0,0,0.74)' };

function chamferedRectPath(size, radius, chamfpos, chamfratio) {
  const path = new Path2D();
  const w = size[0], h = size[1], x = -w / 2, y = -h / 2;
  const c = Math.min(w, h) * (chamfratio || 0);
  radius = Math.max(0, Math.min(radius || 0, Math.min(w, h) / 2));
  path.moveTo(x, 0);
  if (chamfpos & 4) { path.lineTo(x, y + h - c); path.lineTo(x + c, y + h); path.lineTo(0, y + h); }
  else path.arcTo(x, y + h, x + w, y + h, radius);
  if (chamfpos & 8) { path.lineTo(x + w - c, y + h); path.lineTo(x + w, y + h - c); path.lineTo(x + w, 0); }
  else path.arcTo(x + w, y + h, x + w, y, radius);
  if (chamfpos & 2) { path.lineTo(x + w, y + c); path.lineTo(x + w - c, y); path.lineTo(0, y); }
  else path.arcTo(x + w, y, x, y, radius);
  if (chamfpos & 1) { path.lineTo(x + c, y); path.lineTo(x, y + c); path.lineTo(x, 0); }
  else path.arcTo(x, y, x, y + h, radius);
  path.closePath();
  return path;
}

function polysPath(polys, path) {
  path = path || new Path2D();
  for (const poly of polys) {
    if (!poly.length) continue;
    path.moveTo(poly[0][0], poly[0][1]);
    for (let i = 1; i < poly.length; i++) path.lineTo(poly[i][0], poly[i][1]);
    path.closePath();
  }
  return path;
}

function padLocalPath(shape) {
  if (shape._p) return shape._p;
  let p;
  const s = shape.size;
  if (shape.shape === 'rect') { p = new Path2D(); p.rect(-s[0] / 2, -s[1] / 2, s[0], s[1]); }
  else if (shape.shape === 'oval') p = chamferedRectPath(s, Math.min(s[0], s[1]) / 2, 0, 0);
  else if (shape.shape === 'circle') { p = new Path2D(); p.arc(0, 0, s[0] / 2, 0, 2 * Math.PI); }
  else if (shape.shape === 'roundrect') p = chamferedRectPath(s, shape.radius, 0, 0);
  else if (shape.shape === 'chamfrect') p = chamferedRectPath(s, shape.radius, shape.chamfpos, shape.chamfratio);
  else if (shape.polys) p = polysPath(shape.polys);
  else { p = new Path2D(); p.rect(-s[0] / 2, -s[1] / 2, s[0], s[1]); }
  shape._p = p;
  return p;
}

function padMatrix(pad, shape) {
  const m = new DOMMatrix().translateSelf(pad.pos[0], pad.pos[1]).rotateSelf(-pad.angle);
  if (shape.offset) m.translateSelf(shape.offset[0], shape.offset[1]);
  return m;
}

function padShapeOn(pad, layer) {
  return (pad.per_layer && pad.per_layer[layer]) || pad;
}

function drillPath(pad) {
  const d = pad.drill;
  const m = new DOMMatrix().translateSelf(pad.pos[0], pad.pos[1]).rotateSelf(-pad.angle);
  const local = d.shape === 'oblong' ? chamferedRectPath(d.size, Math.min(d.size[0], d.size[1]) / 2, 0, 0)
    : (() => { const p = new Path2D(); p.arc(0, 0, d.size[0] / 2, 0, 2 * Math.PI); return p; })();
  const out = new Path2D();
  out.addPath(local, m);
  return out;
}

function ptsBox(pts, b) {
  for (const q of pts) b = boxAddPt(b, q[0], q[1]);
  return b;
}

function shapeBox(s) {
  if (s.bb) return s.bb;
  let b = null;
  if (s.t === 'text') {
    const n = s.path.match(/-?[\d.]+(?:e-?\d+)?/g) || [];
    for (let i = 0; i + 1 < n.length; i += 2) b = boxAddPt(b, +n[i], +n[i + 1]);
  } else if (s.t === 'poly') for (const poly of s.p) b = ptsBox(poly, b);
  else if (s.t === 'circle' || s.t === 'arc') b = boxAddPt(null, s.c[0], s.c[1], s.r);
  else if (s.t === 'seg') b = ptsBox([s.s, s.e], null);
  else if (s.t === 'curve') b = ptsBox([s.s, s.c1, s.c2, s.e], null);
  b = b || [0, 0, 0, 0];
  const m = (s.w || 0) / 2;
  s.bb = [b[0] - m, b[1] - m, b[2] + m, b[3] + m];
  return s.bb;
}

function trackBox(t) {
  if (t.c) return boxAddPt(null, t.c[0], t.c[1], t.r + t.w / 2);
  const b = ptsBox([t.s, t.e], null);
  return [b[0] - t.w / 2, b[1] - t.w / 2, b[2] + t.w / 2, b[3] + t.w / 2];
}

function padBox(pad, shape) {
  const r = Math.hypot(shape.size[0], shape.size[1]) / 2 + (shape.offset ? Math.hypot(shape.offset[0], shape.offset[1]) : 0);
  return boxAddPt(null, pad.pos[0], pad.pos[1], r);
}

function boxesTouch(a, b) {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

/* Batched geometry for one layer (or for a selection subset). Items are binned
 * into square cells by their center so drawing can skip off-screen cells. */
class Batch {
  constructor(cellSize) {
    this.cellSize = cellSize || 0;
    this.cells = new Map();
    this.zones = [];           // { p: Path2D, bb }
    this.empty = true;
  }
  cell(bb) {
    const cs = this.cellSize;
    const key = cs ? Math.floor((bb[0] + bb[2]) / 2 / cs) * 100003 + Math.floor((bb[1] + bb[3]) / 2 / cs) : 0;
    let c = this.cells.get(key);
    if (!c) {
      c = { bb: null, tracks: new Map(), pads: null, vias: null, holes: null, gfxStroke: new Map(), gfxFill: null, text: new Map() };
      this.cells.set(key, c);
    }
    c.bb = boxUnion(c.bb, bb);
    this.empty = false;
    return c;
  }
  visibleCells(view) {
    const out = [];
    for (const c of this.cells.values()) if (!view || boxesTouch(c.bb, view)) out.push(c);
    return out;
  }
  static stroke(map, w) {
    let p = map.get(w);
    if (!p) { p = new Path2D(); map.set(w, p); }
    return p;
  }
  addTrack(t) {
    const p = Batch.stroke(this.cell(trackBox(t)).tracks, t.w);
    if (t.c) {
      p.moveTo(t.c[0] + t.r * Math.cos(t.a1 * Math.PI / 180), t.c[1] + t.r * Math.sin(t.a1 * Math.PI / 180));
      p.arc(t.c[0], t.c[1], t.r, t.a1 * Math.PI / 180, t.a2 * Math.PI / 180);
    } else { p.moveTo(t.s[0], t.s[1]); p.lineTo(t.e[0], t.e[1]); }
  }
  addZone(z) {
    if (!z._p) z._p = polysPath(z.p);
    this.zones.push({ p: z._p, bb: z.bb });
    this.empty = false;
  }
  addPad(pad, layer) {
    const sh = padShapeOn(pad, layer);
    const c = this.cell(padBox(pad, sh));
    if (!c.pads) c.pads = new Path2D();
    c.pads.addPath(padLocalPath(sh), padMatrix(pad, sh));
  }
  addVia(v) {
    const c = this.cell(boxAddPt(null, v.p[0], v.p[1], v.d / 2));
    if (!c.vias) c.vias = new Path2D();
    c.vias.moveTo(v.p[0] + v.d / 2, v.p[1]);
    c.vias.arc(v.p[0], v.p[1], v.d / 2, 0, 2 * Math.PI);
  }
  addViaHole(v) {
    const c = this.cell(boxAddPt(null, v.p[0], v.p[1], v.d / 2));
    if (!c.holes) c.holes = new Path2D();
    c.holes.moveTo(v.p[0] + v.dr / 2, v.p[1]);
    c.holes.arc(v.p[0], v.p[1], v.dr / 2, 0, 2 * Math.PI);
  }
  addDrill(pad) {
    const c = this.cell(boxAddPt(null, pad.pos[0], pad.pos[1], Math.max(pad.drill.size[0], pad.drill.size[1]) / 2));
    if (!c.holes) c.holes = new Path2D();
    c.holes.addPath(drillPath(pad));
  }
  addShape(s) {
    const c = this.cell(shapeBox(s));
    if (s.t === 'text') {
      if (!s._p) s._p = new Path2D(s.path);
      Batch.stroke(c.text, s.w).addPath(s._p);
      return;
    }
    if (s.t === 'poly') {
      if (!s._p) s._p = polysPath(s.p);
      if (s.f) { if (!c.gfxFill) c.gfxFill = new Path2D(); c.gfxFill.addPath(s._p); }
      if (!s.f || s.w > 0) Batch.stroke(c.gfxStroke, s.w).addPath(s._p);
      return;
    }
    if (s.t === 'circle') {
      const p = new Path2D();
      p.arc(s.c[0], s.c[1], s.r, 0, 2 * Math.PI);
      if (s.f) { if (!c.gfxFill) c.gfxFill = new Path2D(); c.gfxFill.addPath(p); }
      if (!s.f || s.w > 0) Batch.stroke(c.gfxStroke, s.w).addPath(p);
      return;
    }
    const p = Batch.stroke(c.gfxStroke, s.w);
    if (s.t === 'seg') { p.moveTo(s.s[0], s.s[1]); p.lineTo(s.e[0], s.e[1]); }
    else if (s.t === 'arc') {
      p.moveTo(s.c[0] + s.r * Math.cos(s.a1 * Math.PI / 180), s.c[1] + s.r * Math.sin(s.a1 * Math.PI / 180));
      p.arc(s.c[0], s.c[1], s.r, s.a1 * Math.PI / 180, s.a2 * Math.PI / 180);
    } else if (s.t === 'curve') {
      p.moveTo(s.s[0], s.s[1]); p.bezierCurveTo(s.c1[0], s.c1[1], s.c2[0], s.c2[1], s.e[0], s.e[1]);
    }
  }
}

const PcbView = {
  m: null, pcb: null,
  layers: [], layerByKey: {},
  visible: new Set(),
  objects: { tracks: true, pads: true, vias: true, zones: true, text: true, graphics: true },
  current: 'F.Cu',
  bottom: false,
  single: null,         // saved visibility while in single-layer mode
  batches: {},
  multi: null,
  selBatches: null,
  sel: null, hover: null, pendingZoom: false,
  measure: { on: false, p1: null, p2: null, cur: null, history: [] },
  lastClick: null,

  init(m) {
    this.m = m;
    this.pcb = m.pcb;
    if (!this.pcb) { $('#viewtabs button[data-view="pcb"]').disabled = true; return; }
    const pcb = this.pcb;
    this.layers = pcb.layers.slice();
    this.layers.push({ key: MULTI, name: 'Multi-Layer', kicad: 'TH pads & vias', color: PCB_COLORS.multi, group: 'Other', kind: 'multi', side: '' });
    for (const L of this.layers) this.layerByKey[L.key] = L;
    this.visible = this.presetLayers(Settings.get('layerPreset', 'default'), Settings.get('layers', null));
    this.defaultVisible = new Set(this.visible);
    this.dnpMark = Settings.get('dnpMark', true) !== false;
    const objs = Settings.get('objects', null);
    if (objs) for (const k in this.objects) if (typeof objs[k] === 'boolean') this.objects[k] = objs[k];
    this.bottom = Settings.get('side', 'top') === 'bottom';
    this.current = (this.bottom ? pcb.copper[pcb.copper.length - 1] : pcb.copper[0]) || 'F.Cu';
    this.index();
    this.canvas = $('#pcb-canvas');
    this.ctx = this.canvas.getContext('2d');
    this.selCanvas = $('#pcb-sel');
    this.sctx = this.selCanvas.getContext('2d');
    this.overlay = $('#pcb-overlay');
    this.octx = this.overlay.getContext('2d');
    this.baseDirty = true;
    this.selDirty = true;
    this.segments = [];
    this.loadOpacity();
    this.pz = new PanZoom({ minS: 0.2, maxS: 3000 });
    this.pz.flipX = this.bottom;
    $$('#side-seg button').forEach(x => x.classList.toggle('on', (x.dataset.side === 'bottom') === this.bottom));
    // The overlay takes input because the canvases below it may be moved by
    // a CSS transform while a slow redraw is pending.
    attachPanZoom(this.overlay, this.pz, {
      changed: () => this.viewChanged(),
      hover: (x, y, e) => this.onHover(x, y, e),
      leave: () => { this.armZone(null); this.setHover(null); Tooltip.hide(); },
      click: (x, y, e, dbl) => this.onClick(x, y, e, dbl),
      rightClick: () => { if (this.measure.on) { this.measure.p1 = this.measure.p2 = null; this.redraw(true); } },
      panStart: () => { this.armZone(null); this.setHover(null); Tooltip.hide(); },
    });
    $$('#view-pcb [data-act]').forEach(b => b.addEventListener('click', () => {
      const r = this.overlay.getBoundingClientRect();
      if (b.dataset.act === 'fit') this.resetView();
      else { this.pz.zoomAt(r.width / 2, r.height / 2, b.dataset.act === 'zoom-in' ? 1.4 : 1 / 1.4); this.redraw(); }
    }));
    $$('#side-seg button').forEach(b => b.addEventListener('click', () => this.setBottom(b.dataset.side === 'bottom')));
    $('#layers-btn').addEventListener('click', () => this.toggleLayerPop());
    $('#measure-btn').addEventListener('click', () => this.toggleMeasure());
    this.buildTabs();
  },

  layerName(k) { const L = this.layerByKey[k]; return L ? L.name : k; },

  /* Visible layer set for a preset: 'default' | 'copper' | 'all', or an
   * explicit list ('kicad' / 'custom'). */
  presetLayers(preset, list) {
    const out = new Set();
    if (Array.isArray(list) && (preset === 'kicad' || preset === 'custom')) {
      for (const k of list) if (this.layerByKey[k]) out.add(k);
      if (preset === 'kicad' && this.layers.some(L => L.kind === 'copper' && out.has(L.key))) out.add(MULTI);
      if (out.size) return out;
    }
    for (const L of this.layers) {
      const k = L.key;
      const on = preset === 'all' ? true
        : preset === 'copper' ? L.kind === 'copper' || L.kind === 'multi' || k === 'Edge.Cuts'
        : L.kind === 'copper' || L.kind === 'silk' || L.kind === 'multi' || k === 'Edge.Cuts';
      if (on) out.add(k);
    }
    return out;
  },

  loadOpacity() {
    const z = Settings.get('zoneOpacity', 0.2);
    this.zoneOpacity = typeof z === 'number' ? Math.max(0, Math.min(1, z)) : 0.2;
    this.layerOpacity = Object.assign({}, Settings.get('layerOpacity', {}));
  },
  saveOpacity() {
    Settings.set('zoneOpacity', this.zoneOpacity);
    Settings.set('layerOpacity', this.layerOpacity);
  },

  /* Settings to embed with "Save view as default". */
  viewSettings() {
    return {
      side: this.bottom ? 'bottom' : 'top', layerPreset: 'custom',
      layers: Array.from(this.single || this.visible), zoneOpacity: this.zoneOpacity,
      layerOpacity: this.layerOpacity, objects: Object.assign({}, this.objects), dnpMark: this.dnpMark,
    };
  },

  setDnpMark(on) {
    this.dnpMark = on;
    Settings.set('dnpMark', on);
    this.refreshLayerPop();
    this.redraw();
  },
  alphaOf(k) { const v = this.layerOpacity[k]; return v === undefined ? 1 : v; },

  /* ---- indexing ---- */
  index() {
    const pcb = this.pcb;
    this.byNet = new Map();
    const net = n => { let e = this.byNet.get(n); if (!e) { e = { tracks: [], vias: [], pads: [], zones: [] }; this.byNet.set(n, e); } return e; };
    pcb.tracks.forEach((t, i) => net(t.n).tracks.push(i));
    pcb.vias.forEach((v, i) => net(v.n).vias.push(i));
    pcb.pads.forEach((p, i) => net(p.net).pads.push(i));
    pcb.zones.forEach((z, i) => {
      net(z.n).zones.push(i);
      let b = null;
      for (const poly of z.p) for (const q of poly) b = boxAddPt(b, q[0], q[1]);
      z.bb = b;
    });
    this.fpByRef = {};
    pcb.footprints.forEach((f, i) => { this.fpByRef[f.ref] = i; f.shapes = []; });
    for (const [k, shapes] of Object.entries(pcb.drawings)) {
      for (const s of shapes) if (s.fp !== undefined) pcb.footprints[s.fp].shapes.push([k, s]);
    }
    // per-layer batches, binned into roughly 48 cells across the board
    const [bx0, by0, bx1, by1] = pcb.bbox;
    this.cellSize = Math.max(5, Math.sqrt(Math.max(1, (bx1 - bx0) * (by1 - by0)) / 48));
    for (const L of this.layers) this.batches[L.key] = new Batch(this.cellSize);
    for (const t of pcb.tracks) if (this.batches[t.l]) this.batches[t.l].addTrack(t);
    for (const z of pcb.zones) if (this.batches[z.l]) this.batches[z.l].addZone(z);
    for (const p of pcb.pads) {
      for (const k of p.layers) if (this.batches[k]) this.batches[k].addPad(p, k);
      for (const k of p.other) if (this.batches[k] && /Mask|Paste/.test(k)) this.batches[k].addPad(p, k);
    }
    for (const v of pcb.vias) for (const k of v.l) if (this.batches[k]) this.batches[k].addVia(v);
    for (const [k, shapes] of Object.entries(pcb.drawings)) {
      const b = this.batches[k];
      if (!b) continue;
      for (const s of shapes) b.addShape(s);
    }
    this.multi = this.multiBatch(pcb.pads.filter(p => p.type === 'th'), pcb.vias, pcb.pads.filter(p => p.drill));
    this.boardPath = new Path2D();
    for (const o of pcb.outline) { polysPath([o.outer], this.boardPath); polysPath(o.holes, this.boardPath); }
    this.buildGrid();
  },

  cellKey(x, y) { return (Math.floor(x / 5) * 73856093) ^ (Math.floor(y / 5) * 19349663); },

  gridAdd(x, y, item) {
    const k = this.cellKey(x, y);
    let a = this.grid.get(k);
    if (!a) { a = []; this.grid.set(k, a); }
    a.push(item);
  },

  buildGrid() {
    const pcb = this.pcb;
    this.grid = new Map();
    this.zonesByLayer = {};
    pcb.tracks.forEach((t, i) => {
      const item = { kind: 'track', idx: i, layer: t.l };
      const steps = Math.max(1, Math.ceil((t.len || 0) / 5));
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        this.gridAdd(t.s[0] + (t.e[0] - t.s[0]) * u, t.s[1] + (t.e[1] - t.s[1]) * u, item);
      }
    });
    pcb.vias.forEach((v, i) => {
      const item = { kind: 'via', idx: i };
      this.gridAdd(v.p[0], v.p[1], item);
    });
    pcb.pads.forEach((p, i) => this.gridAdd(p.pos[0], p.pos[1], { kind: 'pad', idx: i }));
    pcb.zones.forEach((z, i) => {
      (this.zonesByLayer[z.l] = this.zonesByLayer[z.l] || []).push(i);
    });
  },

  nearby(x, y) {
    const out = [];
    const seen = new Set();
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const a = this.grid.get(this.cellKey(x + dx * 5, y + dy * 5));
      if (!a) continue;
      for (const item of a) {
        const id = item.kind + item.idx;
        if (seen.has(id)) continue;
        seen.add(id);
        out.push(item);
      }
    }
    return out;
  },

  multiBatch(thPads, vias, drilled) {
    const b = new Batch(this.cellSize);
    for (const p of thPads) {
      const c = b.cell(padBox(p, p));
      if (!c.pads) c.pads = new Path2D();
      c.pads.addPath(padLocalPath(p), padMatrix(p, p));
    }
    for (const v of vias) { b.addVia(v); b.addViaHole(v); }
    for (const p of drilled) b.addDrill(p);
    return b;
  },

  buildSelBatches(sel) {
    this.selBatches = null;
    if (!sel || !this.pcb) return;
    const pcb = this.pcb;
    const out = {};
    for (const L of this.layers) out[L.key] = new Batch(this.cellSize);
    let thPads = [], vias = [], drilled = [];
    if (sel.type === 'net') {
      const e = this.byNet.get(sel.net);
      if (!e) { this.selBatches = { layers: out, multi: this.multiBatch([], [], []) }; return; }
      for (const i of e.tracks) { const t = pcb.tracks[i]; out[t.l] && out[t.l].addTrack(t); }
      for (const i of e.zones) { const z = pcb.zones[i]; out[z.l] && out[z.l].addZone(z); }
      for (const i of e.pads) {
        const p = pcb.pads[i];
        for (const k of p.layers) out[k] && out[k].addPad(p, k);
        if (p.type === 'th') thPads.push(p);
        if (p.drill) drilled.push(p);
      }
      for (const i of e.vias) { const v = pcb.vias[i]; vias.push(v); for (const k of v.l) out[k] && out[k].addVia(v); }
    } else if (sel.type === 'comp') {
      const fi = this.fpByRef[sel.ref];
      if (fi === undefined) return;
      const fp = pcb.footprints[fi];
      for (const pi of fp.pads) {
        const p = pcb.pads[pi];
        for (const k of p.layers) out[k] && out[k].addPad(p, k);
        for (const k of p.other) if (out[k] && /Mask|Paste/.test(k)) out[k].addPad(p, k);
        if (p.type === 'th') thPads.push(p);
        if (p.drill) drilled.push(p);
      }
      for (const [k, s] of fp.shapes) out[k] && out[k].addShape(s);
    }
    this.selBatches = { layers: out, multi: this.multiBatch(thPads, vias, drilled) };
  },

  /* ---- layer state ---- */
  drawOrder() {
    const pcb = this.pcb;
    const copperBottomUp = pcb.copper.slice().reverse();
    const nonCu = this.layers.filter(L => L.kind !== 'copper' && L.kind !== 'multi');
    const rank = { mech: 0, paste: 1, mask: 2, silk: 3, other: 0 };
    const sideLayers = s => nonCu.filter(L => L.side === s).sort((a, b) =>
      (s === 'B' ? -1 : 1) * ((rank[a.kind] || 0) - (rank[b.kind] || 0))).map(L => L.key);
    let order = [...sideLayers('B'), ...copperBottomUp, MULTI, ...sideLayers('F'),
      ...nonCu.filter(L => !L.side).map(L => L.key)];
    if (this.bottom) {
      const neutral = nonCu.filter(L => !L.side).map(L => L.key);
      order = order.filter(k => !neutral.includes(k)).reverse();
      const mi = order.indexOf(MULTI);
      order.splice(mi, 1);
      const lastCu = Math.max(...order.map((k, i) => (this.layerByKey[k].kind === 'copper' ? i : -1)));
      order.splice(lastCu + 1, 0, MULTI);
      order.push(...neutral);
    }
    // current layer is drawn on top of its peers (copper stays below Multi-Layer)
    const cur = this.current;
    if (order.includes(cur) && cur !== MULTI) {
      order.splice(order.indexOf(cur), 1);
      if (this.layerByKey[cur].kind === 'copper') order.splice(order.indexOf(MULTI), 0, cur);
      else order.push(cur);
    }
    return order;
  },

  setCurrentLayer(k) {
    if (!this.layerByKey[k]) return;
    this.current = k;
    if (this.single) this.applySingle();
    else this.visible.add(k);
    this.buildTabs();
    this.refreshLayerPop();
    this.redraw();
  },

  toggleLayer(k) {
    if (this.visible.has(k)) this.visible.delete(k); else this.visible.add(k);
    this.single = null;
    this.buildTabs(); this.refreshLayerPop(); this.redraw();
  },

  onlyLayers(keys) {
    const same = keys.length === this.visible.size && keys.every(k => this.visible.has(k));
    if (same && this.preOnly) { this.visible = new Set(this.preOnly); this.preOnly = null; }
    else {
      this.preOnly = new Set(this.visible);
      this.visible = new Set(keys);
      if (keys.some(k => ['copper', 'mask'].includes(this.layerByKey[k].kind))) this.visible.add(MULTI);
    }
    if (keys.length === 1 && keys[0] !== MULTI) this.current = keys[0];
    this.single = null;
    this.buildTabs(); this.refreshLayerPop(); this.redraw();
  },

  toggleSingle() {
    if (this.single) { this.visible = this.single; this.single = null; }
    else { this.single = new Set(this.visible); this.applySingle(); }
    this.buildTabs(); this.refreshLayerPop(); this.redraw();
  },
  applySingle() {
    this.visible = new Set([this.current]);
    if (this.layerByKey[this.current].kind === 'copper') this.visible.add(MULTI);
  },

  setBottom(b) {
    if (b === this.bottom) return;
    const r = this.overlay.getBoundingClientRect();
    const [cx] = this.pz.toWorld(r.width / 2, r.height / 2);
    this.bottom = b;
    this.pz.flipX = b;
    this.pz.tx = r.width / 2 - (b ? -cx : cx) * this.pz.s;
    $$('#side-seg button').forEach(x => x.classList.toggle('on', (x.dataset.side === 'bottom') === b));
    if (b && this.current === this.pcb.copper[0]) this.current = this.pcb.copper[this.pcb.copper.length - 1];
    else if (!b && this.current === this.pcb.copper[this.pcb.copper.length - 1]) this.current = this.pcb.copper[0];
    this.buildTabs();
    this.refreshLayerPop();
    this.redraw();
  },

  stepLayer(d) {
    const tabs = this.tabOrder().filter(k => this.single || this.visible.has(k));
    if (!tabs.length) return;
    let i = tabs.indexOf(this.current);
    i = (i + d + tabs.length) % tabs.length;
    this.setCurrentLayer(tabs[i]);
  },

  tabOrder() {
    const pcb = this.pcb;
    const cu = this.bottom ? pcb.copper.slice().reverse() : pcb.copper.slice();
    const others = this.layers.filter(L => L.kind !== 'copper').sort((a, b) =>
      GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group)).map(L => L.key);
    return [...cu, ...others];
  },

  buildTabs() {
    const bar = $('#layer-tabs');
    bar.innerHTML = '';
    const ls = el('div', { class: 'ls' + (this.single ? ' on' : ''), text: 'Single layer', title: 'Show only the current layer (Shift+S)' });
    ls.addEventListener('click', () => this.toggleSingle());
    bar.appendChild(ls);
    const keys = this.tabOrder().filter(k => (this.single ? this.single : this.visible).has(k) || k === this.current);
    for (const k of keys) {
      const L = this.layerByKey[k];
      const t = el('div', { class: 'tab' + (k === this.current ? ' cur' : ''), title: L.kicad },
        el('span', { class: 'sw', style: { background: L.color } }), L.name);
      t.addEventListener('click', () => this.setCurrentLayer(k));
      bar.appendChild(t);
    }
  },

  toggleLayerPop() {
    const pop = $('#layers-pop');
    if (!pop.classList.contains('hidden')) { pop.classList.add('hidden'); return; }
    this.popTab = this.popTab || 'layers';
    pop.classList.remove('hidden');
    this.refreshLayerPop();
  },

  refreshLayerPop() {
    const pop = $('#layers-pop');
    if (!pop || pop.classList.contains('hidden')) return;
    pop.innerHTML = '';
    const tabs = el('div', { class: 'seg lyr-tabs' });
    for (const [k, label] of [['layers', 'Layers'], ['objects', 'Objects']]) {
      const b = el('button', { text: label, class: this.popTab === k ? 'on' : '' });
      b.addEventListener('click', () => { this.popTab = k; this.refreshLayerPop(); });
      tabs.appendChild(b);
    }
    pop.appendChild(tabs);
    if (this.popTab === 'objects') return this.objectsPop(pop);
    const top = el('div', { class: 'lyr-top' });
    const side = el('div', { class: 'seg' });
    for (const [k, label] of [[false, 'Top View'], [true, 'Bottom View']]) {
      const b = el('button', { text: label, class: this.bottom === k ? 'on' : '' });
      b.addEventListener('click', () => this.setBottom(k));
      side.appendChild(b);
    }
    top.appendChild(side);
    top.appendChild(el('button', { class: 'btn', text: 'Reset', style: { marginLeft: 'auto', height: '24px' },
      onclick: () => { this.visible = new Set(this.defaultVisible); this.single = null; this.buildTabs(); this.refreshLayerPop(); this.redraw(); } }));
    pop.appendChild(top);
    pop.appendChild(this.opacityRow('Pours', this.zoneOpacity, v => { this.zoneOpacity = v; this.saveOpacity(); this.redraw(); }));
    for (const g of GROUP_ORDER) {
      const keys = this.tabOrder().filter(k => this.layerByKey[k].group === g);
      if (!keys.length) continue;
      const box = el('div', { class: 'lyr-group' });
      const anyOn = keys.some(k => this.visible.has(k));
      const gh = el('div', { class: 'lyr-row g' + (anyOn ? '' : ' off') }, el('span', { class: 'nm', text: g }),
        el('span', { class: 'only', text: 'Only', onclick: e => { e.stopPropagation(); this.onlyLayers(keys); } }),
        el('span', { class: 'eye', text: anyOn ? 'Hide' : 'Show' }));
      gh.addEventListener('click', () => {
        for (const k of keys) { if (anyOn) this.visible.delete(k); else this.visible.add(k); }
        this.single = null; this.buildTabs(); this.refreshLayerPop(); this.redraw();
      });
      box.appendChild(gh);
      for (const k of keys) {
        const L = this.layerByKey[k];
        const row = el('div', { class: 'lyr-row' + (this.visible.has(k) ? '' : ' off') + (k === this.current ? ' cur' : '') },
          el('span', { class: 'sw', style: { background: L.color } }), el('span', { class: 'nm', text: L.name }),
          el('span', { class: 'kn', text: L.kicad !== L.name ? L.kicad : '' }),
          this.opacityRange(this.alphaOf(k), v => { this.layerOpacity[k] = v; this.saveOpacity(); this.redraw(); }),
          el('span', { class: 'only', text: 'Only', onclick: e => { e.stopPropagation(); this.onlyLayers([k]); } }));
        row.addEventListener('click', () => this.toggleLayer(k));
        row.addEventListener('dblclick', () => this.setCurrentLayer(k));
        box.appendChild(row);
      }
      pop.appendChild(box);
    }
  },

  opacityRow(label, value, on) {
    return el('div', { class: 'op-row' }, el('span', { text: label, style: { width: '48px' } }), this.opacityRange(value, on));
  },
  opacityRange(value, on) {
    const range = el('input', { type: 'range', min: '0', max: '1', step: '0.05', value: String(value), title: 'Opacity' });
    const readout = el('span', { class: 'op-readout hidden', text: Math.round(value * 100) + '%' });
    const wrap = el('span', { class: 'op-slider' }, range, readout);
    const fill = () => wrap.style.setProperty('--f', range.value);
    const show = () => { fill(); readout.textContent = Math.round(+range.value * 100) + '%'; readout.classList.remove('hidden'); };
    const hide = () => readout.classList.add('hidden');
    fill();
    range.addEventListener('click', e => e.stopPropagation());
    range.addEventListener('dblclick', e => e.stopPropagation());
    range.addEventListener('pointerdown', e => { e.stopPropagation(); range.setPointerCapture(e.pointerId); show(); });
    range.addEventListener('input', e => { e.stopPropagation(); show(); on(+e.target.value); });
    range.addEventListener('pointerup', hide);
    range.addEventListener('lostpointercapture', hide);
    return wrap;
  },

  objectsPop(pop) {
    const names = { tracks: 'Tracks & Arcs', pads: 'Pads', vias: 'Vias', zones: 'Polygons (Zones)', text: 'Texts', graphics: 'Graphics & Outlines' };
    for (const [k, label] of Object.entries(names)) {
      const row = el('div', { class: 'lyr-row' + (this.objects[k] ? '' : ' off') }, el('span', { class: 'nm', text: label }),
        el('span', { class: 'only', text: 'Only', onclick: e => {
          e.stopPropagation();
          for (const o of Object.keys(this.objects)) this.objects[o] = o === k;
          this.refreshLayerPop(); this.redraw();
        } }));
      row.addEventListener('click', () => { this.objects[k] = !this.objects[k]; this.refreshLayerPop(); this.redraw(); });
      pop.appendChild(row);
    }
    const dnp = el('div', { class: 'lyr-row' + (this.dnpMark ? '' : ' off'), title: 'Dim and cross out parts that are not fitted' },
      el('span', { class: 'nm', text: 'DNP markers' }));
    dnp.addEventListener('click', () => this.setDnpMark(!this.dnpMark));
    pop.appendChild(dnp);
    pop.appendChild(el('div', { class: 'lyr-top', style: { paddingTop: '8px' } }, el('button', { class: 'btn', text: 'Reset', style: { height: '24px' },
      onclick: () => { for (const o of Object.keys(this.objects)) this.objects[o] = true; this.refreshLayerPop(); this.redraw(); } })));
  },

  /* ---- view lifecycle ---- */
  show() {
    this.resize(true);
    if (!this.fitted) { this.resetView(); this.fitted = true; }
  },
  hide() { this.armZone(null); Tooltip.hide(); $('#layers-pop').classList.add('hidden'); },
  resize(force) {
    if (!this.canvas || (App.cur !== 'pcb' && !force)) return;
    const r = this.overlay.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(r.width * dpr));
    const h = Math.max(1, Math.round(r.height * dpr));
    for (const c of [this.canvas, this.selCanvas, this.overlay]) { c.width = w; c.height = h; }
    this.redraw();
  },
  resetView() {
    const r = this.overlay.getBoundingClientRect();
    this.pz.fit(this.pcb.bbox, r.width, r.height, 0.04);
    this.redraw();
  },

  /* level: undefined redraws everything, 'sel' the selection and overlay,
   * true only the hover/measure overlay. */
  redraw(level) {
    if (!this.pcb || App.cur !== 'pcb') return;
    if (!level) this.baseDirty = this.selDirty = true;
    else if (level === 'sel') this.selDirty = true;
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = null; this.draw(); });
  },

  worldTransform(ctx) {
    const pz = this.pz, dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr * pz.s * (pz.flipX ? -1 : 1), 0, 0, dpr * pz.s, dpr * pz.tx, dpr * pz.ty);
  },

  /* World-space rectangle currently on screen, used to skip off-screen cells. */
  viewBox() {
    const r = this.overlay.getBoundingClientRect();
    const [ax, ay] = this.pz.toWorld(0, 0), [bx, by] = this.pz.toWorld(r.width, r.height);
    return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
  },

  /* Pan/zoom gestures. When full redraws are slow (large boards, high-DPI
   * screens) the last frame is moved with a CSS transform while the gesture
   * runs, and redrawn once it settles. */
  viewChanged() {
    const d = this.drawnPz;
    if (!d || !(this.drawCost > 40)) return this.redraw();
    const pz = this.pz, k = pz.s / d.s;
    this.canvas.style.transform = this.selCanvas.style.transform =
      `translate(${pz.tx - k * d.tx}px, ${pz.ty - k * d.ty}px) scale(${k})`;
    this.previewing = true;
    this.redraw(true);
    clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => this.redraw(), 120);
  },

  /* ---- rendering ---- */
  draw() {
    this.view = this.viewBox();
    if (this.previewing && (this.baseDirty || this.selDirty)) this.baseDirty = this.selDirty = true;
    const full = this.baseDirty, t0 = performance.now();
    if (this.baseDirty) {
      this.drawBase();
      this.baseDirty = false;
      this.drawnPz = { s: this.pz.s, tx: this.pz.tx, ty: this.pz.ty };
    }
    if (this.selDirty) { this.drawSel(); this.selDirty = false; }
    if (full && this.previewing) {
      this.previewing = false;
      clearTimeout(this.settleTimer);
      this.canvas.style.transform = this.selCanvas.style.transform = '';
    }
    this.drawOverlay();
    // Canvas work is rasterized after this task, so the gap to the next frame
    // is the real cost of a full redraw.
    if (full) requestAnimationFrame(() => {
      const dt = performance.now() - t0;
      if (dt < 1000) this.drawCost = this.drawCost === undefined ? dt : this.drawCost * 0.5 + dt * 0.5;
    });
  },

  prepCtx(ctx, clearTo) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (clearTo) { ctx.fillStyle = clearTo; ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height); }
    else ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    this.worldTransform(ctx);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  },

  drawBase() {
    const ctx = this.ctx;
    this.prepCtx(ctx, PCB_COLORS.bg);
    ctx.fillStyle = PCB_COLORS.board;
    ctx.fill(this.boardPath, 'evenodd');
    this.drawLayers(ctx, this.drawOrder(), this.batches, this.multi, true);
    if (this.dnpMark) this.drawDnp(ctx);
  },

  isDnp(fp) {
    const c = this.m.comps[fp.ref];
    return !!(fp.dnp || (c && c.dnp));
  },

  /* Not-fitted parts: dimmed with a cross on the side being viewed, just the
   * crossed outline for parts on the far side. */
  drawDnp(ctx) {
    if (!this.dnpFps) this.dnpFps = this.pcb.footprints.filter(f => this.isDnp(f));
    if (!this.dnpFps.length) return;
    const lw = 1.2 / this.pz.s;
    ctx.save();
    ctx.lineWidth = lw;
    for (const fp of this.dnpFps) {
      const near = (fp.side === 'B') === this.bottom;
      const pts = fp.crtyd && fp.crtyd.length ? fp.crtyd[0] : this.fpCorners(fp);
      const b = ptsBox(pts, null);
      if (this.view && !boxesTouch(b, this.view)) continue;
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (const p of pts.slice(1)) ctx.lineTo(p[0], p[1]);
      ctx.closePath();
      if (near) { ctx.fillStyle = 'rgba(24,26,30,0.66)'; ctx.fill(); }
      ctx.strokeStyle = near ? 'rgba(255,110,90,0.75)' : 'rgba(255,110,90,0.35)';
      ctx.setLineDash(near ? [] : [4 * lw, 3 * lw]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(b[0], b[1]); ctx.lineTo(b[2], b[3]);
      ctx.moveTo(b[2], b[1]); ctx.lineTo(b[0], b[3]);
      ctx.stroke();
    }
    ctx.restore();
  },

  drawSel() {
    const ctx = this.sctx;
    this.prepCtx(ctx);
    const segs = this.segments.length > 0;
    const masked = !!(this.sel && this.selBatches && !segs);
    this.canvas.classList.toggle('masked', masked || segs);
    this.drawCtx = ctx;
    if (masked) {
      this.drawLayers(ctx, this.drawOrder(), this.selBatches.layers, this.selBatches.multi, false);
      if (this.sel.type === 'comp') this.drawFpOutline(this.sel.ref, 'rgba(255,255,255,0.9)', 0);
      if (this.sel.type === 'net' && this.sel.prim) this.drawPrimOutline(this.sel.prim, '#ffffff');
    }
    if (segs) this.drawSegments(ctx);
    this.drawCtx = null;
  },

  drawOverlay() {
    const ctx = this.octx;
    this.prepCtx(ctx);
    this.drawCtx = ctx;
    const h = this.hover;
    if (h && h.type === 'comp' && !(this.sel && this.sel.type === 'comp' && this.sel.ref === h.ref)) {
      this.drawFpOutline(h.ref, 'rgba(120,180,255,0.9)', 0.12);
    } else if (h && h.type === 'net' && h.prim) {
      this.drawPrimHover(h.prim);
    }
    if (this.measure.on) this.drawMeasure();
    this.drawCtx = null;
  },

  drawSegments(ctx) {
    const s = this.pz.s;
    for (const seg of this.segments) {
      const t = this.pcb.tracks[seg.idx];
      const L = this.layerByKey[t.l];
      ctx.strokeStyle = L ? L.color : '#ffffff';
      ctx.lineWidth = Math.max(t.w, 1.5 / s) + 1.2 / s;
      ctx.beginPath();
      if (t.c) ctx.arc(t.c[0], t.c[1], t.r, t.a1 * Math.PI / 180, t.a2 * Math.PI / 180);
      else { ctx.moveTo(t.s[0], t.s[1]); ctx.lineTo(t.e[0], t.e[1]); }
      ctx.stroke();
    }
  },

  /* Base layers use the layer and pour opacity settings. The selection layer
   * draws its pours half transparent with a solid edge, so traces on other
   * nets stay visible through a selected pour. */
  drawLayers(ctx, order, batches, multi, useOpacity) {
    const minW = 1 / this.pz.s;
    const ob = this.objects;
    const view = this.view;
    for (const k of order) {
      if (!this.visible.has(k)) continue;
      const L = this.layerByKey[k];
      const layerA = useOpacity ? this.alphaOf(k) : 1;
      if (layerA <= 0) continue;
      ctx.save();
      ctx.globalAlpha = layerA;
      if (k === MULTI) {
        if (!multi.empty) {
          const cells = multi.visibleCells(view);
          ctx.fillStyle = PCB_COLORS.multi;
          for (const c of cells) {
            if (ob.pads && c.pads) ctx.fill(c.pads);
            if (ob.vias && c.vias) ctx.fill(c.vias);
          }
          ctx.fillStyle = PCB_COLORS.hole;
          for (const c of cells) if (c.holes) ctx.fill(c.holes);
        }
        ctx.restore();
        continue;
      }
      const b = batches[k];
      if (!b || b.empty) { ctx.restore(); continue; }
      ctx.fillStyle = L.color;
      ctx.strokeStyle = L.color;
      if (ob.zones && b.zones.length) {
        const zones = b.zones.filter(z => !view || !z.bb || boxesTouch(z.bb, view));
        ctx.globalAlpha = layerA * (useOpacity ? this.zoneOpacity : this.selZoneAlpha());
        for (const z of zones) ctx.fill(z.p, 'evenodd');
        if (!useOpacity && zones.length) this.hairline(ctx, zones.map(z => z.p), L.color);
        ctx.globalAlpha = layerA;
      }
      for (const c of b.visibleCells(view)) {
        if (ob.tracks) for (const [w, p] of c.tracks) { ctx.lineWidth = Math.max(w, minW); ctx.stroke(p); }
        if (ob.pads && c.pads) ctx.fill(c.pads);
        if (ob.vias && c.vias) ctx.fill(c.vias);
        if (ob.graphics) {
          if (c.gfxFill) ctx.fill(c.gfxFill);
          for (const [w, p] of c.gfxStroke) { ctx.lineWidth = Math.max(w, minW); ctx.stroke(p); }
        }
        if (ob.text) for (const [w, p] of c.text) { ctx.lineWidth = Math.max(w, minW); ctx.stroke(p); }
      }
      ctx.restore();
    }
  },

  selZoneAlpha() { return Math.max(0.5, this.zoneOpacity); },

  /* Strokes paths one device pixel wide. Canvas has a fast path for hairlines
   * in device space; wider or world-space strokes of a pour with tens of
   * thousands of points cost around ten times more. */
  hairline(ctx, paths, color) {
    const m = ctx.getTransform(), p = new Path2D();
    for (const q of paths) p.addPath(q, m);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1;
    ctx.strokeStyle = color;
    ctx.stroke(p);
    ctx.restore();
  },

  fpCorners(fp) {
    const b = fp.bbox;
    const pts = [[0, 0], [b.size[0], 0], [b.size[0], b.size[1]], [0, b.size[1]]];
    return pts.map(([x, y]) => {
      const [rx, ry] = rotPt(x + b.relpos[0], y + b.relpos[1], -b.angle);
      return [b.pos[0] + rx, b.pos[1] + ry];
    });
  },

  drawFpOutline(ref, color, fillAlpha) {
    const fi = this.fpByRef[ref];
    if (fi === undefined) return;
    const fp = this.pcb.footprints[fi];
    const ctx = this.drawCtx || this.ctx;
    const pts = fp.crtyd && fp.crtyd.length ? fp.crtyd[0] : this.fpCorners(fp);
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (const p of pts.slice(1)) ctx.lineTo(p[0], p[1]);
    ctx.closePath();
    if (fillAlpha) { ctx.fillStyle = `rgba(120,180,255,${fillAlpha})`; ctx.fill(); }
    ctx.lineWidth = 1.5 / this.pz.s;
    ctx.strokeStyle = color;
    ctx.stroke();
  },

  primPath(prim) {
    const pcb = this.pcb, path = new Path2D();
    if (prim.kind === 'pad') {
      const p = pcb.pads[prim.idx];
      path.addPath(padLocalPath(p), padMatrix(p, p));
    } else if (prim.kind === 'via') {
      const v = pcb.vias[prim.idx];
      path.arc(v.p[0], v.p[1], v.d / 2, 0, 2 * Math.PI);
    } else if (prim.kind === 'track') {
      const t = pcb.tracks[prim.idx];
      if (t.c) path.arc(t.c[0], t.c[1], t.r, t.a1 * Math.PI / 180, t.a2 * Math.PI / 180);
      else { path.moveTo(t.s[0], t.s[1]); path.lineTo(t.e[0], t.e[1]); }
    } else if (prim.kind === 'zone') {
      const z = pcb.zones[prim.idx];
      return z._p || (z._p = polysPath(z.p));
    }
    return path;
  },

  drawPrimOutline(prim, color) {
    const ctx = this.drawCtx || this.ctx;
    if (prim.kind === 'zone') return this.hairline(ctx, [this.primPath(prim)], 'rgba(255,255,255,0.55)');
    ctx.lineWidth = 1.5 / this.pz.s;
    ctx.strokeStyle = color;
    if (prim.kind === 'track') ctx.setLineDash([3 / this.pz.s, 3 / this.pz.s]);
    ctx.stroke(this.primPath(prim));
    ctx.setLineDash([]);
  },

  drawPrimHover(prim) {
    const ctx = this.drawCtx || this.ctx, s = this.pz.s;
    const path = this.primPath(prim);
    ctx.save();
    if (prim.kind === 'track') {
      const t = this.pcb.tracks[prim.idx];
      ctx.strokeStyle = 'rgba(120,180,255,0.45)';
      ctx.lineWidth = Math.max(t.w, 1 / s) + 3 / s;
      ctx.stroke(path);
    } else if (prim.kind === 'zone') {
      ctx.fillStyle = 'rgba(120,180,255,0.12)';
      ctx.fill(path, 'evenodd');
      this.hairline(ctx, [path], 'rgba(120,180,255,0.95)');
    } else {
      ctx.fillStyle = 'rgba(120,180,255,0.3)';
      ctx.fill(path, 'evenodd');
      ctx.strokeStyle = 'rgba(120,180,255,0.9)';
      ctx.lineWidth = 1.5 / s;
      ctx.stroke(path);
    }
    ctx.restore();
  },

  /* ---- hit testing ---- */
  pointInPad(x, y, pad, layer) {
    const sh = padShapeOn(pad, layer);
    let [lx, ly] = rotPt(x - pad.pos[0], y - pad.pos[1], pad.angle);
    if (sh.offset) { lx -= sh.offset[0]; ly -= sh.offset[1]; }
    return this.ctx.isPointInPath(padLocalPath(sh), lx, ly);
  },

  visibleOrder() { return this.drawOrder().filter(k => this.visible.has(k)).reverse(); },

  /* Every copper item at (x, y) on the given layers (topmost layer first).
   * `gap` is how far the point lies outside the item's edge, 0 when inside. */
  hitList(x, y, order, tol) {
    const pcb = this.pcb, ob = this.objects, ctx = this.ctx;
    const near = this.nearby(x, y);
    const out = [], seen = new Set();
    const add = (kind, idx, net, layer, gap, depth) => {
      const id = kind + idx;
      if (seen.has(id)) return;
      seen.add(id);
      out.push({ kind, idx, net, layer, gap: Math.max(0, gap), depth });
    };
    const trackGap = t => {
      if (!t.c) return distToSeg(x, y, t.s[0], t.s[1], t.e[0], t.e[1]) - t.w / 2;
      let a = Math.atan2(y - t.c[1], x - t.c[0]) * 180 / Math.PI;
      while (a < t.a1) a += 360;
      return a <= t.a2 ? Math.abs(Math.hypot(x - t.c[0], y - t.c[1]) - t.r) - t.w / 2 : Infinity;
    };
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    try {
      order.forEach((k, depth) => {
        const multi = k === MULTI;
        const L = this.layerByKey[k];
        if (!multi && (!L || L.kind !== 'copper')) return;
        for (const item of near) {
          if (item.kind === 'pad' && ob.pads) {
            const p = pcb.pads[item.idx];
            if (multi ? (p.type === 'th' && this.pointInPad(x, y, p, p.layers[0])) : (p.layers.includes(k) && this.pointInPad(x, y, p, k))) {
              add('pad', item.idx, p.net, k, 0, depth);
            }
          } else if (item.kind === 'via' && ob.vias) {
            const v = pcb.vias[item.idx];
            const g = Math.hypot(x - v.p[0], y - v.p[1]) - v.d / 2;
            if (g <= tol && (multi || v.l.includes(k))) add('via', item.idx, v.n, k, g, depth);
          } else if (item.kind === 'track' && ob.tracks && item.layer === k) {
            const g = trackGap(pcb.tracks[item.idx]);
            if (g <= tol) add('track', item.idx, pcb.tracks[item.idx].n, k, g, depth);
          }
        }
        if (!multi && ob.zones) for (const i of this.zonesByLayer[k] || []) {
          const z = pcb.zones[i];
          if (!inBox(x, y, z.bb)) continue;
          if (ctx.isPointInPath(z._p || (z._p = polysPath(z.p)), x, y, 'evenodd')) add('zone', i, z.n, k, 0, depth);
        }
      });
    } finally { ctx.restore(); }
    return out;
  },

  /* Best single copper hit, pours last. Used by the 3D view. */
  hitOnLayers(x, y, order, tol) {
    const hits = this.hitList(x, y, order, tol);
    hits.sort((a, b) => ((a.kind === 'zone') - (b.kind === 'zone')) || (a.gap - b.gap) || (a.depth - b.depth));
    return hits[0] || null;
  },

  compHits(x, y) {
    const pcb = this.pcb, out = [];
    const side = this.bottom ? 'B' : 'F';
    for (const fp of pcb.footprints) {
      if (!this.m.comps[fp.ref]) continue;
      const b = fp.bbox;
      const [lx, ly] = rotPt(x - b.pos[0], y - b.pos[1], b.angle);
      if (lx < b.relpos[0] || lx > b.relpos[0] + b.size[0] || ly < b.relpos[1] || ly > b.relpos[1] + b.size[1]) continue;
      if (fp.crtyd && fp.crtyd.length && !fp.crtyd.some(ring => pointInRing(x, y, ring))) continue;
      out.push({ ref: fp.ref, area: b.size[0] * b.size[1], front: fp.side === side });
    }
    out.sort((a, b) => (b.front - a.front) || (a.area - b.area));
    return out;
  },

  hitComps(x, y) { return this.compHits(x, y).map(o => o.ref); },

  /* Click/hover candidates in priority order. Parts on the viewed side sit
   * above everything except copper that is on the viewed side (or current
   * layer) and directly under the pointer. Pours always come last so a trace
   * near or over a pour stays easy to pick. */
  candidates(x, y) {
    const pcb = this.pcb, s = this.pz.s;
    const exact = 1 / s;
    const nearLayers = new Set([MULTI, this.current, this.bottom ? pcb.copper[pcb.copper.length - 1] : pcb.copper[0]]);
    const ranked = [];
    for (const h of this.hitList(x, y, this.visibleOrder(), 5 / s)) {
      if (!h.net) continue;
      const nearSide = nearLayers.has(h.layer);
      let rank;
      if (h.kind === 'zone') rank = 6;
      else if (h.gap <= exact) rank = nearSide ? 0 : 2;
      else rank = nearSide ? 3 : 4;
      ranked.push({ rank, sub: h.gap * 1e3 + h.depth, c: { type: 'net', net: h.net, prim: { kind: h.kind, idx: h.idx, layer: h.layer } } });
    }
    for (const f of this.compHits(x, y)) ranked.push({ rank: f.front ? 1 : 5, sub: f.area, c: { type: 'comp', ref: f.ref } });
    ranked.sort((a, b) => (a.rank - b.rank) || (a.sub - b.sub));
    const list = [], nets = new Set(), refs = new Set();
    const push = c => {
      if (c.type === 'net') { if (nets.has(c.net)) return; nets.add(c.net); }
      else { if (refs.has(c.ref)) return; refs.add(c.ref); }
      list.push(c);
    };
    for (const { c } of ranked) {
      push(c);
      if (c.prim && c.prim.kind === 'pad') {
        const ref = pcb.footprints[pcb.pads[c.prim.idx].fp].ref;
        if (this.m.comps[ref]) push({ type: 'comp', ref });
      }
    }
    return list;
  },

  compTip(ref) {
    const c = this.m.comps[ref];
    return '<span class="tt-k">Component</span>' + esc(ref) + '  ' + esc(kiText(c.value)) +
      (c.dnp ? '  <span class="tt-k">DNP</span>' : '');
  },

  onHover(sx, sy, e) {
    const [x, y] = this.pz.toWorld(sx, sy);
    $('#pcb-coords').textContent = 'X ' + Units.fmt(x, 3) + '   Y ' + Units.fmt(y, 3);
    if (this.measure.on) { this.measure.cur = this.snap(x, y); this.redraw(true); return; }
    const top = this.candidates(x, y)[0] || null;
    const zone = top && top.prim && top.prim.kind === 'zone' ? top : null;
    this.armZone(zone);
    const h = zone && !this.zoneReady(zone) ? null : top;
    this.setHover(h);
    this.overlay.style.cursor = h ? 'pointer' : 'default';
    if (!top) Tooltip.hide();
    else Tooltip.show(e.clientX, e.clientY, top.type === 'comp' ? this.compTip(top.ref) : this.copperTip(Object.assign({ net: top.net }, top.prim)));
  },

  /* A pour only becomes hoverable/clickable after the pointer rests on it for
   * ZONE_DWELL ms, so sweeping across pours toward a trace never grabs them. */
  ZONE_DWELL: 500,

  armZone(z) {
    const a = this.zoneArm;
    if (a && z && a.idx === z.prim.idx) return;
    if (a) clearTimeout(a.timer);
    this.zoneArm = null;
    if (!z) return;
    const arm = this.zoneArm = { idx: z.prim.idx, ready: false, h: z };
    arm.timer = setTimeout(() => {
      arm.ready = true;
      if (this.zoneArm !== arm || this.measure.on) return;
      this.setHover(arm.h);
      this.overlay.style.cursor = 'pointer';
    }, this.ZONE_DWELL);
  },

  zoneReady(c) {
    const a = this.zoneArm;
    return !!(a && a.ready && a.idx === c.prim.idx);
  },

  setHover(h) {
    const a = this.hover;
    const same = !a || !h ? a === h : App.sameSel(a, h) &&
      (!a.prim === !h.prim) && (!a.prim || (a.prim.kind === h.prim.kind && a.prim.idx === h.prim.idx));
    if (same) return;
    this.hover = h;
    this.redraw(true);
  },

  copperTip(cu) {
    const pcb = this.pcb;
    const L = this.layerByKey[cu.layer];
    const sw = L ? '<span class="sw" style="display:inline-block;width:9px;height:9px;border-radius:2px;background:' + L.color + ';margin-right:5px"></span>' : '';
    let what = 'Copper';
    let where = L ? L.name : '';
    if (cu.kind === 'track') {
      const t = pcb.tracks[cu.idx];
      what = (t.c ? 'Arc' : 'Track') + ' ' + Units.fmt(t.w, 3);
    } else if (cu.kind === 'pad') {
      const p = pcb.pads[cu.idx];
      what = 'Pad ' + pcb.footprints[p.fp].ref + '-' + (p.num || '?');
      if (p.type === 'th') where = 'Multi-Layer';
    } else if (cu.kind === 'via') {
      const v = pcb.vias[cu.idx];
      what = 'Via ' + Units.fmt(v.d, 3);
      where = this.layerName(v.l[0]) + ' \u2192 ' + this.layerName(v.l[v.l.length - 1]);
    } else if (cu.kind === 'zone') {
      what = 'Pour';
    }
    return sw + '<span class="tt-k">' + esc(where) + '</span>' + esc(what) +
      '<br><span class="tt-k">Net</span>' + esc(kiText(this.m.nets[cu.net]));
  },

  toggleSegment(idx) {
    const i = this.segments.findIndex(s => s.idx === idx);
    if (i >= 0) this.segments.splice(i, 1);
    else this.segments.push({ idx });
    if (this.segments.length) Panels.showSegments(this.segments);
    else Panels.showProps(App.sel);
    this.redraw('sel');
  },

  clearSegments() {
    if (!this.segments.length) return;
    this.segments = [];
    Panels.showProps(App.sel);
    this.redraw('sel');
  },

  onClick(sx, sy, e, dbl) {
    const [x, y] = this.pz.toWorld(sx, sy);
    if (this.measure.on) return this.measureClick(x, y);
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      const tracks = this.hitList(x, y, this.visibleOrder(), 5 / this.pz.s).filter(h => h.kind === 'track');
      tracks.sort((a, b) => (a.gap - b.gap) || (a.depth - b.depth));
      if (tracks.length) { this.toggleSegment(tracks[0].idx); return; }
    }
    if (this.segments.length) { this.segments = []; }
    const cands = this.candidates(x, y).filter(c => !c.prim || c.prim.kind !== 'zone' || this.zoneReady(c));
    if (!cands.length) { this.lastClick = null; App.select(null); return; }
    let i = 0;
    if (dbl) i = Math.max(0, cands.findIndex(c => c.type === 'net'));
    else if (this.lastClick && Math.hypot(sx - this.lastClick.sx, sy - this.lastClick.sy) < 5 &&
             this.lastClick.n === cands.length) i = (this.lastClick.i + 1) % cands.length;
    this.lastClick = { sx, sy, i, n: cands.length };
    App.select(cands[i], { source: 'pcb' });
  },

  setSelection(sel) {
    this.sel = sel;
    if (!this.pcb) return;
    this.buildSelBatches(sel);
    this.redraw('sel');
  },

  selBox(sel) {
    const pcb = this.pcb;
    let b = null;
    if (sel.type === 'net') {
      const e = this.byNet.get(sel.net);
      if (!e) return null;
      for (const i of e.tracks) { const t = pcb.tracks[i]; b = boxAddPt(b, t.s[0], t.s[1]); b = boxAddPt(b, t.e[0], t.e[1]); }
      for (const i of e.vias) { const v = pcb.vias[i]; b = boxAddPt(b, v.p[0], v.p[1], v.d); }
      for (const i of e.pads) { const p = pcb.pads[i]; b = boxAddPt(b, p.pos[0], p.pos[1], Math.max(...p.size) / 2); }
      for (const i of e.zones) b = boxUnion(b, pcb.zones[i].bb);
    } else if (sel.type === 'comp') {
      const fi = this.fpByRef[sel.ref];
      if (fi === undefined) return null;
      for (const p of this.fpCorners(pcb.footprints[fi])) b = boxAddPt(b, p[0], p[1]);
    }
    return b;
  },

  zoomToSelection(sel) {
    if (!sel || !this.pcb) return;
    if (sel.type === 'comp') {
      const fi = this.fpByRef[sel.ref];
      if (fi !== undefined) {
        const wantBottom = this.pcb.footprints[fi].side === 'B';
        if (wantBottom !== this.bottom) this.setBottom(wantBottom);
      }
    }
    const b = this.selBox(sel);
    if (!b) return;
    const minSpan = sel.type === 'comp' ? 12 : 8;
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    const w = Math.max(b[2] - b[0], minSpan), h = Math.max(b[3] - b[1], minSpan);
    const r = this.overlay.getBoundingClientRect();
    this.pz.fit([cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2], r.width, r.height, 0.15);
    this.redraw();
  },

  /* ---- measurement ---- */
  toggleMeasure() {
    const M = this.measure;
    M.on = !M.on;
    M.p1 = M.p2 = M.cur = null;
    $('#measure-btn').classList.toggle('on', M.on);
    this.overlay.classList.toggle('measuring', M.on);
    $('#measure-pane').classList.toggle('hidden', !M.on);
    this.updateMeasurePane();
    this.redraw(true);
  },

  snap(x, y) {
    const pcb = this.pcb, r = 8 / this.pz.s;
    let best = null, bd = r;
    for (const v of pcb.vias) { const d = Math.hypot(x - v.p[0], y - v.p[1]); if (d < bd) { bd = d; best = [v.p[0], v.p[1], 'via']; } }
    for (const p of pcb.pads) { const d = Math.hypot(x - p.pos[0], y - p.pos[1]); if (d < bd) { bd = d; best = [p.pos[0], p.pos[1], 'pad']; } }
    return best || [x, y, null];
  },

  measureClick(x, y) {
    const M = this.measure;
    const p = this.snap(x, y);
    if (!M.p1 || M.p2) { M.p1 = p; M.p2 = null; }
    else {
      M.p2 = p;
      M.history.unshift([M.p1, M.p2]);
      M.history = M.history.slice(0, 5);
    }
    this.updateMeasurePane();
    this.redraw(true);
  },

  updateMeasurePane() {
    const M = this.measure, pane = $('#measure-pane');
    const a = M.p1, b = M.p2 || M.cur;
    const rows = [];
    rows.push(el('h5', { text: 'Measure (Free / snap to pads & vias)' }));
    if (a && b) {
      const dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]);
      rows.push(el('div', { class: 'big', text: Units.fmt(Math.hypot(dx, dy), 3) }));
      rows.push(el('div', { text: '\u0394X ' + Units.fmt(dx, 3) + '   \u0394Y ' + Units.fmt(dy, 3) }));
    } else rows.push(el('div', { class: 'muted', text: 'Click two points. Right-click restarts, Esc exits.' }));
    if (M.history.length) {
      rows.push(el('h5', { text: 'Previous', style: { marginTop: '8px' } }));
      for (const [p, q] of M.history) {
        const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
        rows.push(el('div', { class: 'link', text: Units.fmt(d, 3), onclick: () => { M.p1 = p; M.p2 = q; this.updateMeasurePane(); this.redraw(true); } }));
      }
    }
    pane.innerHTML = '';
    rows.forEach(r => pane.appendChild(r));
  },

  drawMeasure() {
    const M = this.measure, ctx = this.drawCtx || this.ctx, s = this.pz.s;
    const a = M.p1, b = M.p2 || M.cur;
    const cross = (p, col) => {
      ctx.strokeStyle = col; ctx.lineWidth = 1.5 / s;
      const r = 6 / s;
      ctx.beginPath(); ctx.moveTo(p[0] - r, p[1]); ctx.lineTo(p[0] + r, p[1]); ctx.moveTo(p[0], p[1] - r); ctx.lineTo(p[0], p[1] + r); ctx.stroke();
      if (p[2]) { ctx.beginPath(); ctx.arc(p[0], p[1], r * 0.7, 0, 2 * Math.PI); ctx.stroke(); }
    };
    if (M.cur && !M.p2) cross(M.cur, '#9fd0ff');
    if (a) cross(a, '#ffffff');
    if (a && b) {
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.2 / s;
      ctx.setLineDash([5 / s, 4 / s]);
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      ctx.setLineDash([]);
      cross(b, '#ffffff');
    }
    if (!M.p2) this.updateMeasurePane();
  },

  onEscape() {
    if (this.measure.on) { this.toggleMeasure(); return true; }
    if (this.segments.length) { this.clearSegments(); return true; }
    return false;
  },

  onKey(e) {
    if (e.key === '+' || e.key === '=' ) { this.stepLayer(1); e.preventDefault(); }
    else if (e.key === '-' || e.key === '_') { this.stepLayer(-1); e.preventDefault(); }
    else if ((e.key === 'S' || e.key === 's') && e.shiftKey) this.toggleSingle();
    else if (e.key === 'f' || e.key === 'F') this.setBottom(!this.bottom);
  },
};

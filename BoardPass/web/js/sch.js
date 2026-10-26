/* ---------- schematic view ---------- */

const SchView = {
  m: null,
  page: 0,
  BASE: 4,              // CSS px per mm of the un-transformed page element
  pz: null,
  cache: new Map(),     // page -> {svg, text}
  textCache: new Map(),
  overlay: null,
  hover: null,
  sel: null,
  pendingZoom: false,
  loadedPage: -1,
  settleTimer: null,

  init(m) {
    this.m = m;
    if (!m.pages.length) return;
    this.stage = $('#sch-stage');
    this.content = $('#sch-content');
    this.pz = new PanZoom({ minS: 0.2, maxS: 120 });
    // Lives outside the scaled page so hover changes repaint only this layer,
    // not the (often huge) schematic SVG underneath. It also sits on top of the
    // page and receives the pointer, so the cursor classes go on it.
    this.overlay = svgEl('svg', { class: 'overlay', preserveAspectRatio: 'none' });
    this.stage.appendChild(this.overlay);
    attachPanZoom(this.stage, this.pz, {
      changed: () => this.apply(true),
      panStart: () => this.overlay.classList.add('panning'),
      panEnd: () => this.overlay.classList.remove('panning'),
      hover: (x, y, e) => this.onHover(x, y, e),
      leave: () => { this.setHover(null); Tooltip.hide(); },
      click: (x, y, e, dbl) => this.onClick(x, y, e, dbl),
      rightClick: (x, y, e) => this.onRightClick(x, y, e),
    });
    $$('#view-sch [data-act]').forEach(b => b.addEventListener('click', () => {
      const r = this.stage.getBoundingClientRect();
      if (b.dataset.act === 'fit') this.resetView();
      else { this.pz.zoomAt(r.width / 2, r.height / 2, b.dataset.act === 'zoom-in' ? 1.4 : 1 / 1.4); this.apply(true); }
    }));
    $('#sheet-btn').addEventListener('click', () => this.toggleSheetPop());
    $('#sheet-up').addEventListener('click', () => this.goParent());
  },

  async show() {
    if (this.loadedPage < 0) await this.showPage(this.page, { fit: true });
    else this.apply();
    Panels.markDocs();
  },
  hide() { Tooltip.hide(); $('#sheet-pop').classList.add('hidden'); },
  resize() { if (App.cur === 'sch') this.apply(); },

  pageBox(i) { return this.m.pages[i === undefined ? this.page : i].box; },

  async loadSvg(i) {
    if (this.cache.has(i)) return this.cache.get(i);
    const text = await this.svgText(i);
    const holder = document.createElement('div');
    holder.innerHTML = text || '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 297 210"></svg>';
    const svg = holder.querySelector('svg');
    svg.classList.add('page');
    svg.setAttribute('preserveAspectRatio', 'none');
    const entry = { svg };
    this.cache.set(i, entry);
    if (this.cache.size > 8) {
      for (const k of this.cache.keys()) { if (k !== i) { this.cache.delete(k); break; } }
    }
    return entry;
  },

  async svgText(i) {
    if (this.textCache.has(i)) return this.textCache.get(i);
    const t = await readBlob('svg-' + i, 'text');
    this.textCache.set(i, t);
    return t;
  },

  async showPage(i, opts) {
    opts = opts || {};
    if (i === null || i === undefined || !this.m.pages[i]) return;
    const changed = i !== this.loadedPage;
    if (changed) {
      if (!this.cache.has(i)) App.setLoading('Loading sheet ' + this.m.pages[i].name + '...');
      const entry = await this.loadSvg(i);
      App.hideLoading();
      this.page = i;
      this.loadedPage = i;
      const box = this.pageBox();
      this.content.innerHTML = '';
      this.content.appendChild(entry.svg);
      this.content.style.width = (box[2] * this.BASE) + 'px';
      this.content.style.height = (box[3] * this.BASE) + 'px';
      const p = this.m.pages[i];
      $('#sheet-name').textContent = p.name + (this.m.pages.length > 1 ? '  (' + (i + 1) + '/' + this.m.pages.length + ')' : '');
      $('#sheet-up').disabled = p.parent === null || p.parent === undefined;
      this.hover = null;
    }
    if (changed || opts.fit) this.fitPage();
    this.paint();
    this.apply();
    Panels.updateXprobe();
    App.writeHash();
  },

  fitPage() {
    const r = this.stage.getBoundingClientRect();
    this.pz.fit(this.pageBox(), r.width, r.height, 0.02);
  },

  resetView() { this.fitPage(); this.apply(true); },

  apply(moving) {
    if (!this.content) return;
    const b = this.pageBox();
    const s = this.pz.s;
    this.content.style.transform =
      `translate(${this.pz.tx + b[0] * s}px, ${this.pz.ty + b[1] * s}px) scale(${s / this.BASE})`;
    const r = this.stage.getBoundingClientRect();
    if (r.width && r.height) {
      this.overlay.setAttribute('viewBox',
        `${-this.pz.tx / s} ${-this.pz.ty / s} ${r.width / s} ${r.height / s}`);
    }
    if (moving) {
      // Composite while moving, then re-rasterize crisply once the view settles.
      this.content.classList.add('moving');
      clearTimeout(this.settleTimer);
      this.settleTimer = setTimeout(() => this.content.classList.remove('moving'), 180);
    }
  },

  /* ---- hit testing ---- */
  wireGrid(page) {
    if (page._wireGrid) return page._wireGrid;
    const cell = 12;
    const grid = new Map();
    page.wires.forEach((w, i) => {
      if (!w[4]) return;
      const n = Math.max(1, Math.ceil(Math.hypot(w[2] - w[0], w[3] - w[1]) / cell));
      for (let s = 0; s <= n; s++) {
        const t = s / n;
        const k = Math.floor((w[0] + (w[2] - w[0]) * t) / cell) + ',' + Math.floor((w[1] + (w[3] - w[1]) * t) / cell);
        let bucket = grid.get(k);
        if (!bucket) grid.set(k, bucket = []);
        if (bucket[bucket.length - 1] !== i) bucket.push(i);
      }
    });
    page._wireGrid = grid;
    page._wireCell = cell;
    return grid;
  },

  hitTest(x, y) {
    const p = this.m.pages[this.page];
    const tol = Math.max(0.3, 5 / this.pz.s);
    // pins of regular symbols: outer half selects the net
    for (const sym of p.symbols) {
      if (sym.power) continue;
      if (!inBox(x, y, sym.bbox, tol)) continue;
      for (const pin of sym.pins) {
        if (pin[8]) continue;
        const mx = (pin[3] + pin[5]) / 2, my = (pin[4] + pin[6]) / 2;
        if (distToSeg(x, y, pin[3], pin[4], mx, my) < tol && pin[7]) return { type: 'net', net: pin[7] };
      }
    }
    for (const j of p.junctions) if (Math.hypot(x - j[0], y - j[1]) < tol * 1.6 && j[2]) return { type: 'net', net: j[2] };
    for (const lb of p.labels) if (inBox(x, y, lb.bbox) && lb.n) return { type: 'net', net: lb.n, label: lb };
    const cell = p._wireCell || 12;
    const grid = this.wireGrid(p);
    const seen = new Set();
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const bucket = grid.get((Math.floor(x / cell) + dx) + ',' + (Math.floor(y / cell) + dy));
      if (!bucket) continue;
      for (const i of bucket) {
        if (seen.has(i)) continue;
        seen.add(i);
        const w = p.wires[i];
        if (distToSeg(x, y, w[0], w[1], w[2], w[3]) < tol) return { type: 'net', net: w[4] };
      }
    }
    for (let si = 0; si < p.sheets.length; si++) {
      const sh = p.sheets[si];
      for (const sp of sh.pins) if (inBox(x, y, sp.bbox) && sp.n) return { type: 'net', net: sp.n, sheetPin: sp, sheet: sh };
    }
    // Text that links somewhere. Padded by the pick tolerance so even very
    // small text stays easy to point at.
    const texts = p.texts || [];
    for (let i = 0; i < texts.length; i++) {
      const tx = texts[i];
      if (tx[5] && x >= tx[1] - tol && x <= tx[3] + tol && y >= tx[2] - tol && y <= tx[4] + tol) {
        return { type: 'link', page: this.page, idx: i, url: tx[5] };
      }
    }
    let best = null, bestA = Infinity;
    for (const sym of p.symbols) {
      if (!inBox(x, y, sym.bbox, tol * 0.5)) continue;
      const a = boxArea(sym.bbox);
      if (a < bestA) { bestA = a; best = sym; }
    }
    if (best) {
      if (best.power) {
        const pin = best.pins.find(q => q[7]);
        if (pin) return { type: 'net', net: pin[7] };
      } else if (this.m.comps[best.ref]) {
        return { type: 'comp', ref: best.ref };
      }
    }
    for (let si = 0; si < p.sheets.length; si++) {
      if (inBox(x, y, p.sheets[si].bbox)) return { type: 'sheet', page: this.page, idx: si };
    }
    return null;
  },

  /* Free text (a note) under or near the point, for hover and copying. */
  noteAt(x, y) {
    const texts = this.m.pages[this.page].texts || [];
    const tol = Math.max(0.3, 5 / this.pz.s);
    for (const pad of [0, tol]) {
      for (let i = 0; i < texts.length; i++) {
        const t = texts[i];
        if (x >= t[1] - pad && x <= t[3] + pad && y >= t[2] - pad && y <= t[4] + pad) return { type: 'note', page: this.page, idx: i };
      }
    }
    return null;
  },

  onHover(sx, sy, e) {
    const [x, y] = this.pz.toWorld(sx, sy);
    const h = this.hitTest(x, y) || this.noteAt(x, y);
    this.setHover(h);
    // Notes can be copied but not clicked, so they keep the normal cursor.
    this.overlay.classList.toggle('hovering', !!h && h.type !== 'note');
    const key = !h ? '' : h.type === 'net' ? 'n' + h.net : h.type === 'comp' ? 'c' + h.ref
      : h.type === 'link' || h.type === 'note' ? 't' + h.idx : 's' + h.idx;
    if (this.copied) {
      // Keep "Copied" up while the pointer stays on what was copied.
      if (key === this.copied.key) { Tooltip.show(e.clientX, e.clientY, this.copied.html); return; }
      this.copied = null;
      this.tipKey = null;
    }
    if (key === this.tipKey) {
      if (h) Tooltip.show(e.clientX, e.clientY, this.tipHtml);
      return;
    }
    this.tipKey = key;
    if (!h) { Tooltip.hide(); this.tipHtml = ''; return; }
    if (h.type === 'link') {
      const page = this.linkPage(h.url);
      const shown = page !== null ? this.m.pages[page].name : h.url.length > 90 ? h.url.slice(0, 87) + '...' : h.url;
      this.tipHtml = '<span class="tt-k">Link</span>' + esc(shown) +
        '<div class="tt-hint">Click to open' + (page !== null ? ' this sheet' : ' in a new tab') + ', right-click to copy</div>';
    } else if (h.type === 'note') {
      const t = this.m.pages[this.page].texts[h.idx][0].split('\n')[0];
      this.tipHtml = '<span class="tt-k">Text</span>' + esc(t.length > 70 ? t.slice(0, 67) + '...' : t) +
        '<div class="tt-hint">Right-click to copy</div>';
    } else if (h.type === 'net') this.tipHtml = '<span class="tt-k">Net</span>' + esc(kiText(this.m.nets[h.net]));
    else if (h.type === 'comp') this.tipHtml = '<span class="tt-k">Component</span>' + esc(h.ref) + '  ' + esc(kiText(this.m.comps[h.ref].value));
    else this.tipHtml = '<span class="tt-k">Sheet</span>' + esc(this.m.pages[this.page].sheets[h.idx].name);
    Tooltip.show(e.clientX, e.clientY, this.tipHtml);
  },

  setHover(h) {
    const same = App.sameSel(h, this.hover);
    this.hover = h;
    if (!same) this.paint();
  },

  /* Page index for a "#<page number>" link, else null. */
  linkPage(url) {
    if (url[0] !== '#') return null;
    const i = this.m.pages.findIndex(p => String(p.page_no) === url.slice(1));
    return i >= 0 ? i : null;
  },

  openLink(url) {
    if (url[0] === '#') {
      const i = this.linkPage(url);
      if (i !== null) this.showPage(i);
      return;
    }
    // Only web and mail links are kept by the generator; check again so a
    // hand-edited file can't run script through a link.
    if (/^(https?:\/\/|mailto:)/i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
  },

  /* The text a right-click at (x, y) copies: the words under the pointer when
   * there are any, otherwise the name of the net, part or sheet there. */
  textAt(x, y) {
    const p = this.m.pages[this.page];
    const texts = p.texts || [];
    const inside = b => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];
    for (const t of texts) if (inside([t[1], t[2], t[3], t[4]])) return t[5] || t[0];
    for (const lb of p.labels) if (inside(lb.bbox)) return kiText(lb.t);
    for (const sh of p.sheets) for (const sp of sh.pins) if (inside(sp.bbox)) return kiText(sp.name);
    for (const sym of p.symbols) {
      if (!sym.ftext) continue;
      for (let i = 0; i < sym.fields.length; i++) if (inside(sym.fields[i])) return sym.ftext[i];
    }
    const note = this.noteAt(x, y);       // small text, with some slack
    if (note) return texts[note.idx][5] || texts[note.idx][0];
    const h = this.hitTest(x, y);
    if (!h) return null;
    if (h.type === 'net') return kiText(this.m.nets[h.net]);
    if (h.type === 'comp') return h.ref;
    if (h.type === 'sheet') return p.sheets[h.idx].name;
    if (h.type === 'link') return h.url;
    return null;
  },

  async onRightClick(sx, sy, e) {
    const [x, y] = this.pz.toWorld(sx, sy);
    const text = this.textAt(x, y);
    if (!text) return;
    const ok = await copyText(text);
    const flat = text.replace(/\s*\n\s*/g, ' ');
    const html = ok ? '<span class="tt-k">Copied</span>' + esc(flat.length > 70 ? flat.slice(0, 67) + '...' : flat)
      : '<span class="tt-k">Not copied</span>The browser blocked the clipboard';
    const c = this.copied = { key: this.tipKey || '', html };
    Tooltip.show(e.clientX, e.clientY, html);
    setTimeout(() => {
      if (this.copied !== c) return;
      this.copied = null;
      this.tipKey = null;
      if (!this.hover) Tooltip.hide();
    }, 1500);
  },

  async onClick(sx, sy, e, dbl) {
    const [x, y] = this.pz.toWorld(sx, sy);
    const h = this.hitTest(x, y);
    if (h && h.type === 'link') {
      if (!dbl) this.openLink(h.url);     // the second click of a double-click would open it twice
      return;
    }
    if (dbl && h) {
      if (h.type === 'sheet') {
        const sh = this.m.pages[this.page].sheets[h.idx];
        if (sh.target !== null && sh.target !== undefined) return this.showPage(sh.target);
      }
      if (h.sheetPin && h.sheet.target !== null && h.sheet.target !== undefined) {
        await this.showPage(h.sheet.target);
        const lb = this.m.pages[this.page].labels.find(l => l.k === 'hier' && l.t === h.sheetPin.name);
        if (lb) this.zoomToBox(lb.bbox, 60);
        return;
      }
      if (h.label && h.label.k === 'hier') {
        const p = this.m.pages[this.page];
        if (p.parent !== null && p.parent !== undefined) {
          const myKey = this.page;
          await this.showPage(p.parent);
          const sh = this.m.pages[this.page].sheets.find(s => s.target === myKey);
          const sp = sh && sh.pins.find(q => q.name === h.label.t);
          if (sp) this.zoomToBox(sp.bbox, 60);
        }
        return;
      }
      if (h.type === 'net') {
        // jump to the next sheet carrying this net
        const pages = this.m.netinfo[h.net].pages;
        if (pages.length > 1) {
          const next = pages[(pages.indexOf(this.page) + 1) % pages.length];
          await this.showPage(next);
          this.zoomToSelection(App.sel);
        }
        return;
      }
    }
    if (!h) { App.select(null); return; }
    App.select(h.type === 'net' ? { type: 'net', net: h.net } : h, { source: 'sch' });
  },

  setSelection(sel) {
    this.sel = sel;
    if (this.loadedPage >= 0) this.paint();
  },

  /* ---- overlay rendering (hover + dimming everything outside the selection) ---- */
  itemsFor(sel, page) {
    const p = this.m.pages[page];
    const out = { lines: [], boxes: [], dots: [], pins: [] };
    if (!sel) return out;
    if (sel.type === 'net') {
      const n = sel.net;
      for (const w of p.wires) if (w[4] === n) out.lines.push(w);
      for (const j of p.junctions) if (j[2] === n) out.dots.push(j);
      for (const lb of p.labels) if (lb.n === n) out.boxes.push(lb.bbox);
      for (const sym of p.symbols) {
        for (const pin of sym.pins) {
          if (pin[7] !== n) continue;
          if (sym.power) { out.boxes.push(sym.bbox); continue; }
          if (!pin[8]) out.pins.push(pin);
        }
      }
      for (const sh of p.sheets) for (const sp of sh.pins) if (sp.n === n) out.boxes.push(sp.bbox);
    } else if (sel.type === 'comp') {
      for (const sym of p.symbols) {
        if (sym.ref !== sel.ref) continue;
        out.boxes.push(sym.bbox);
        for (const f of sym.fields) out.boxes.push(f);
      }
    } else if ((sel.type === 'link' || sel.type === 'note') && sel.page === page) {
      const t = p.texts[sel.idx];
      out.boxes.push([t[1], t[2], t[3], t[4]]);
    } else if (sel.type === 'sheet' && sel.page === page) {
      const sh = p.sheets[sel.idx];
      out.boxes.push(sh.bbox);
      for (const sp of sh.pins) out.boxes.push(sp.bbox);
    }
    return out;
  },

  /* One path string per net, built once per sheet. */
  drawOf(sel) {
    const page = this.m.pages[this.page];
    if (!page._draw) page._draw = new Map();
    const key = sel.type === 'net' ? 'n' + sel.net : sel.type === 'comp' ? 'c' + sel.ref : sel.type === 'link' || sel.type === 'note' ? 't' + sel.idx : 's' + sel.idx;
    let g = page._draw.get(key);
    if (g) return g;
    const it = this.itemsFor(sel, this.page);
    let d = '';
    let b = null;
    for (const w of it.lines) {
      d += 'M' + w[0] + ' ' + w[1] + 'L' + w[2] + ' ' + w[3];
      b = boxAddPt(b, w[0], w[1]);
      b = boxAddPt(b, w[2], w[3]);
    }
    for (const pin of it.pins) {
      d += 'M' + pin[3] + ' ' + pin[4] + 'L' + pin[5] + ' ' + pin[6];
      b = boxAddPt(b, pin[3], pin[4], 1);
      b = boxAddPt(b, pin[5], pin[6]);
    }
    for (const dot of it.dots) b = boxAddPt(b, dot[0], dot[1], 1);
    for (const bx of it.boxes) b = boxUnion(b, bx);
    const marks = sel.type === 'comp'
      ? this.m.pages[this.page].symbols.filter(s => s.ref === sel.ref).map(s => s.bbox)
      : sel.type === 'sheet' || sel.type === 'link' || sel.type === 'note' ? it.boxes.slice(0, 1) : [];
    g = { d, marks, boxes: it.boxes, bbox: b };
    page._draw.set(key, g);
    return g;
  },

  selBox(sel, page) {
    if (page !== this.page) {
      const it = this.itemsFor(sel, page);
      let b = null;
      for (const w of it.lines) { b = boxAddPt(b, w[0], w[1]); b = boxAddPt(b, w[2], w[3]); }
      for (const dot of it.dots) b = boxAddPt(b, dot[0], dot[1], 1);
      for (const bx of it.boxes) b = boxUnion(b, bx);
      for (const p of it.pins) { b = boxAddPt(b, p[3], p[4], 1); b = boxAddPt(b, p[5], p[6]); }
      return b;
    }
    return this.drawOf(sel).bbox;
  },

  ensurePaint() {
    if (this.selPath) return;
    this.defs = svgEl('defs');
    this.compMask = svgEl('mask', { id: 'sch-comp-mask', maskUnits: 'userSpaceOnUse' });
    this.defs.appendChild(this.compMask);
    this.veil = svgEl('rect', { fill: '#f4f2ec', 'fill-opacity': '0.78', mask: 'url(#sch-comp-mask)' });
    this.veil.style.display = 'none';
    this.hovPath = svgEl('path', { fill: 'none', stroke: '#3b8eea', 'stroke-width': '0.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    this.selPath = svgEl('path', { fill: 'none', stroke: '#008f2d', 'stroke-width': '0.46', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    this.boxG = svgEl('g', { fill: 'none', stroke: '#1a6fd4', 'stroke-width': '0.38' });
    this.hovBoxG = svgEl('g', { fill: 'none', stroke: '#3b8eea', 'stroke-width': '0.28', 'stroke-dasharray': '1.2 0.8' });
    this.overlay.append(this.defs, this.veil, this.hovPath, this.selPath, this.boxG, this.hovBoxG);
  },

  setPath(node, d) {
    if (!d) { node.style.display = 'none'; return; }
    node.style.display = '';
    if (node.getAttribute('d') !== d) node.setAttribute('d', d);
  },

  paint() {
    const ov = this.overlay;
    if (!ov) return;
    this.ensurePaint();
    const pageSvg = this.content.querySelector('svg.page');
    const sel = this.sel;
    const hv = this.hover && !App.sameSel(this.hover, sel) ? this.hover : null;
    const compSel = sel && sel.type !== 'net';
    if (pageSvg) pageSvg.classList.toggle('dim', !!(sel && sel.type === 'net'));
    if (sel && sel.type === 'net') this.setPath(this.selPath, this.drawOf(sel).d);
    else this.setPath(this.selPath, '');
    if (hv && hv.type === 'net') this.setPath(this.hovPath, this.drawOf(hv).d);
    else this.setPath(this.hovPath, '');
    const holes = compSel ? this.drawOf(sel).boxes : [];
    if (holes.length) this.showCompVeil(holes);
    else this.veil.style.display = 'none';
    this.drawMarks(this.boxG, compSel ? this.drawOf(sel).marks : [], 'sel');
    this.drawMarks(this.hovBoxG, hv && hv.type !== 'net' ? this.drawOf(hv).marks : [], 'hov');
  },

  drawMarks(group, marks, kind) {
    const sig = marks.map(b => b.join(',')).join(';');
    if (sig === group._sig) return;
    group._sig = sig;
    group.textContent = '';
    const pad = kind === 'sel' ? 0.9 : 0.6;
    for (const b of marks) {
      group.appendChild(svgEl('rect', {
        x: b[0] - pad, y: b[1] - pad, width: b[2] - b[0] + pad * 2, height: b[3] - b[1] + pad * 2, rx: 0.4,
      }));
    }
  },

  showCompVeil(holes) {
    const box = this.pageBox();
    const sig = this.page + '|' + box.join(',') + '|' + holes.map(b => b.join(',')).join(';');
    if (sig !== this.veilSig) {
      this.veilSig = sig;
      const w = box[2] - box[0], h = box[3] - box[1];
      this.compMask.setAttribute('x', box[0]);
      this.compMask.setAttribute('y', box[1]);
      this.compMask.setAttribute('width', w);
      this.compMask.setAttribute('height', h);
      this.compMask.textContent = '';
      this.compMask.appendChild(svgEl('rect', { x: box[0], y: box[1], width: w, height: h, fill: '#fff' }));
      for (const b of holes) {
        this.compMask.appendChild(svgEl('rect', {
          x: b[0] - 1.2, y: b[1] - 1.2, width: b[2] - b[0] + 2.4, height: b[3] - b[1] + 2.4, fill: '#000',
        }));
      }
      this.veil.setAttribute('x', box[0]);
      this.veil.setAttribute('y', box[1]);
      this.veil.setAttribute('width', w);
      this.veil.setAttribute('height', h);
    }
    this.veil.style.display = '';
  },

  /* ---- zooming / navigation ---- */
  zoomToBox(b, minSpan) {
    minSpan = minSpan || 50;
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    const w = Math.max(b[2] - b[0], minSpan), h = Math.max(b[3] - b[1], minSpan * 0.6);
    const r = this.stage.getBoundingClientRect();
    this.pz.fit([cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2], r.width, r.height, 0.12);
    this.apply(true);
  },

  async zoomToSelection(sel) {
    if (!sel) return;
    let pages = [];
    if (sel.type === 'net') pages = this.m.netinfo[sel.net].pages;
    else if (sel.type === 'comp') pages = (this.m.comps[sel.ref] || { pages: [] }).pages;
    else if (sel.type === 'sheet') pages = [sel.page];
    if (!pages.length) return;
    if (!pages.includes(this.page)) await this.showPage(pages[0]);
    const b = this.selBox(sel, this.page);
    if (b) this.zoomToBox(b, sel.type === 'comp' ? 40 : 60);
  },

  goParent() {
    const p = this.m.pages[this.page];
    if (p.parent !== null && p.parent !== undefined) this.showPage(p.parent);
  },

  onKey(e) {
    if (e.key === 'Backspace') { e.preventDefault(); this.goParent(); }
    else if (e.key === 'PageDown') { e.preventDefault(); this.showPage(Math.min(this.m.pages.length - 1, this.page + 1)); }
    else if (e.key === 'PageUp') { e.preventDefault(); this.showPage(Math.max(0, this.page - 1)); }
  },

  async toggleSheetPop() {
    const pop = $('#sheet-pop');
    if (!pop.classList.contains('hidden')) { pop.classList.add('hidden'); return; }
    pop.innerHTML = '';
    const sel = App.sel;
    const has = new Set(sel && sel.type === 'net' ? this.m.netinfo[sel.net].pages :
      sel && sel.type === 'comp' ? this.m.comps[sel.ref].pages : []);
    const thumbs = this.m.pages.map((p, i) => {
      const img = el('div', { class: 'img' });
      const t = el('div', { class: 'thumb' + (i === this.page ? ' cur' : '') + (has.has(i) ? ' has-net' : ''), title: p.path },
        img, el('div', { class: 'cap' }, el('span', { text: p.name }), el('span', { class: 'pg', text: p.page_no })));
      t.addEventListener('click', () => { pop.classList.add('hidden'); this.showPage(i); });
      pop.appendChild(t);
      return img;
    });
    pop.classList.remove('hidden');
    for (let i = 0; i < thumbs.length; i++) {
      if (!this.thumbUrls) this.thumbUrls = {};
      if (!this.thumbUrls[i]) {
        const text = await this.svgText(i);
        this.thumbUrls[i] = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
      }
      thumbs[i].appendChild(el('img', { src: this.thumbUrls[i], alt: '' }));
    }
  },
};

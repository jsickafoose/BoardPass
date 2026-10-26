/* ---------- application state, selection & cross-probing ---------- */

const App = {
  m: null,            // decoded design model
  views: {},          // name -> view object (sch, pcb, 3d)
  cur: null,          // active view name
  sel: null,          // current selection
  netIdx: new Map(),  // net name -> index
  channel: null,
  crossTabs: false,

  async start() {
    this.setLoading('Decompressing design data...');
    this.m = await readBlob('model', 'json');
    const m = this.m;
    m.nets.forEach((n, i) => this.netIdx.set(n, i));
    m.refs = Object.keys(m.comps).sort(naturalCompare);
    Settings.init(m.meta);
    Units.mode = Settings.get('units', 'mm') === 'mil' ? 'mil' : 'mm';
    document.title = (m.meta.title || m.meta.project) + ' - BoardPass';
    $('#proj-title').textContent = m.meta.title || m.meta.project;
    $('#proj-sub').textContent = [m.meta.revision ? 'Rev ' + m.meta.revision : '', m.meta.company,
      m.meta.variant ? 'Variant ' + m.meta.variant : '', m.meta.date].filter(Boolean).join('  \u00b7  ');
    // The browser tab shows the same picture as the top-left corner: the
    // company logo when one is set, the viewer's own logo otherwise.
    let icon = m.meta.logo && /^data:image\//.test(m.meta.logo) ? m.meta.logo : null;
    if (icon) {
      $('.brand .logo').replaceWith(el('img', { class: 'logo custom', src: icon, alt: '' }));
    } else {
      const svg = $('.brand .logo').cloneNode(true);
      svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      svg.removeAttribute('class');
      icon = 'data:image/svg+xml,' + encodeURIComponent(svg.outerHTML);
    }
    document.head.appendChild(el('link', { rel: 'icon', href: icon }));

    this.views.sch = SchView;
    this.views.pcb = PcbView;
    this.views['3d'] = View3D;
    for (const v of Object.values(this.views)) v.init(m);
    Panels.init(m);
    this.bindChrome();

    const hash = this.parseHash();
    let view = hash.view || Settings.get('view', m.meta.default_view || 'sch');
    if (!this.views[view] || (view !== 'sch' && !m.pcb)) view = 'sch';
    if (view === 'sch' && !m.pages.length) view = 'pcb';
    await this.setView(view, { noZoom: true });
    if (hash.page !== undefined && this.cur === 'sch') await SchView.showPage(+hash.page);
    if (hash.sel) {
      const s = this.decodeSel(hash.sel);
      if (s) this.select(s, { zoom: true, source: 'hash' });
    } else {
      Panels.showProps(null);
    }
    this.hideLoading();
  },

  setLoading(text) { $('#loading-text').textContent = text; $('#loading').classList.remove('hidden'); },
  hideLoading() { $('#loading').classList.add('hidden'); },

  /* ---- views ---- */
  async setView(name, opts) {
    opts = opts || {};
    if (!this.views[name]) return;
    if (name === 'sch' && !this.m.pages.length) return;
    const prev = this.cur;
    this.cur = name;
    $$('#viewtabs button').forEach(b => b.classList.toggle('active', b.dataset.view === name));
    $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
    if (prev && prev !== name) this.views[prev].hide && this.views[prev].hide();
    await this.views[name].show();
    const v = this.views[name];
    if (this.sel && !opts.noZoom && (v.pendingZoom || opts.zoom)) {
      v.pendingZoom = false;
      v.zoomToSelection && v.zoomToSelection(this.sel);
    }
    this.writeHash();
    Panels.updateXprobe();
  },

  /* ---- selection ----
   * {type:'net', net, prim?:{kind,idx}} | {type:'comp', ref} | {type:'sheet', page, idx}
   */
  select(sel, opts) {
    opts = opts || {};
    if (sel && sel.type === 'net' && !sel.net) sel = null;
    this.sel = sel;
    for (const [name, v] of Object.entries(this.views)) {
      v.setSelection(sel);
      if (sel && opts.zoom !== false && name !== opts.source) v.pendingZoom = true;
      if (sel && opts.zoom === true && name === this.cur && opts.source !== name) {
        v.pendingZoom = false;
        v.zoomToSelection && v.zoomToSelection(sel);
      }
    }
    Panels.showProps(sel);
    Panels.markLists(sel);
    this.writeHash();
    if (this.crossTabs && this.channel && !opts.remote) {
      this.channel.postMessage({ sel: this.encodeSel(sel) });
    }
  },

  selectNet(net, opts) { if (net) this.select({ type: 'net', net }, opts); },
  selectComp(ref, opts) { if (ref && this.m.comps[ref]) this.select({ type: 'comp', ref }, opts); },

  /* Cross-probe: switch to `view` and zoom on the current selection. */
  async probe(view, sel) {
    if (sel) this.select(sel, { zoom: false });
    const v = this.views[view];
    v.pendingZoom = true;
    await this.setView(view, { zoom: true });
  },

  sameSel(a, b) {
    if (!a || !b || a.type !== b.type) return false;
    if (a.type === 'net') return a.net === b.net;
    if (a.type === 'comp') return a.ref === b.ref;
    if (a.type === 'sheet' || a.type === 'link' || a.type === 'note') return a.page === b.page && a.idx === b.idx;
    return false;
  },

  encodeSel(sel) {
    if (!sel) return '';
    if (sel.type === 'net') return 'net:' + this.m.nets[sel.net];
    if (sel.type === 'comp') return 'comp:' + sel.ref;
    return '';
  },
  decodeSel(s) {
    if (!s) return null;
    const i = s.indexOf(':');
    const kind = s.slice(0, i), val = s.slice(i + 1);
    if (kind === 'net' && this.netIdx.has(val)) return { type: 'net', net: this.netIdx.get(val) };
    if (kind === 'comp' && this.m.comps[val]) return { type: 'comp', ref: val };
    return null;
  },

  parseHash() {
    const out = {};
    for (const part of location.hash.replace(/^#/, '').split('&')) {
      const [k, v] = part.split('=');
      if (!k) continue;
      try { out[k] = decodeURIComponent(v || ''); } catch (e) { /* malformed link part: ignore it */ }
    }
    return out;
  },
  writeHash: debounce(function () {
    const parts = ['view=' + App.cur];
    if (App.cur === 'sch') parts.push('page=' + SchView.page);
    const s = App.encodeSel(App.sel);
    if (s) parts.push('sel=' + encodeURIComponent(s));
    history.replaceState(null, '', '#' + parts.join('&'));
  }, 150),

  enableCrossTabs(on) {
    this.crossTabs = on;
    if (on && !this.channel && 'BroadcastChannel' in window) {
      this.channel = new BroadcastChannel('boardpass-' + (this.m.meta.project || ''));
      this.channel.onmessage = e => {
        if (!this.crossTabs) return;
        const s = this.decodeSel(e.data.sel);
        this.select(s, { zoom: true, remote: true, source: 'remote' });
      };
    }
  },

  /* ---- chrome: tabs, panes, keyboard ---- */
  bindChrome() {
    $$('#viewtabs button').forEach(b => b.addEventListener('click', () => this.setView(b.dataset.view)));
    if (!this.m.pages.length) $('#viewtabs button[data-view="sch"]').disabled = true;
    this.bindPanes();
    $('#btn-full').addEventListener('click', () => {
      if (document.fullscreenElement) document.exitFullscreen();
      else document.documentElement.requestFullscreen();
    });
    window.addEventListener('resize', () => this.resized());
    document.addEventListener('keydown', e => this.onKey(e));
    document.addEventListener('pointerdown', e => {
      for (const id of ['sheet-pop', 'layers-pop']) {
        const pop = document.getElementById(id);
        if (pop && !pop.classList.contains('hidden') && !pop.contains(e.target) &&
            !e.target.closest('#sheet-btn') && !e.target.closest('#layers-btn')) pop.classList.add('hidden');
      }
    });
  },

  resized() {
    if (this.paneState) for (const side in this.PANES) this.applyPane(side);
    for (const v of Object.values(this.views)) v.resize && v.resize();
  },

  /* ---- resizable side panes: dragging below half the minimum width snaps
   * the pane closed (like VS Code), dragging back out reopens it ---- */
  PANES: {
    left: { pane: '#leftpane', sash: '#sash-left', btn: '#btn-left', prop: '--left-w', def: 280, min: 180, dir: 1 },
    right: { pane: '#rightpane', sash: '#sash-right', btn: '#btn-info', prop: '--right-w', def: 340, min: 220, dir: -1 },
  },

  bindPanes() {
    // Pane widths fall back to the last layout used in any viewer.
    let saved = Settings.get('panes', null);
    if (!saved) try { saved = JSON.parse(localStorage.getItem('bp-panes') || '{}'); } catch (e) { saved = {}; }
    this.paneState = {};
    for (const side in this.PANES) {
      const P = this.PANES[side];
      const st = this.paneState[side] = Object.assign({ w: P.def, open: true }, saved[side]);
      const done = () => { this.savePanes(); this.resized(); };
      $(P.btn).addEventListener('click', () => { st.open = !st.open; done(); });
      const sash = $(P.sash);
      sash.addEventListener('dblclick', () => { st.w = P.def; st.open = true; done(); });
      sash.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        e.preventDefault();
        try { sash.setPointerCapture(e.pointerId); } catch (err) { /* pointer already gone */ }
        const x0 = e.clientX, open0 = st.open, w0 = st.w;
        let raf = 0;
        sash.classList.add('dragging');
        document.body.classList.add('resizing');
        const move = ev => {
          const want = (open0 ? w0 : 0) + (ev.clientX - x0) * P.dir;
          if (want < P.min / 2) { st.open = false; st.w = open0 ? w0 : st.w; }
          else { st.open = true; st.w = Math.round(Math.min(this.paneMax(side), Math.max(P.min, want))); }
          this.applyPane(side);
          if (!raf) raf = requestAnimationFrame(() => { raf = 0; this.resized(); });
        };
        const up = () => {
          sash.removeEventListener('pointermove', move);
          sash.removeEventListener('pointerup', up);
          sash.removeEventListener('pointercancel', up);
          sash.classList.remove('dragging');
          document.body.classList.remove('resizing');
          done();
        };
        sash.addEventListener('pointermove', move);
        sash.addEventListener('pointerup', up);
        sash.addEventListener('pointercancel', up);
      });
      this.applyPane(side);
    }
  },

  /* Leave the viewport at least 240px wide. */
  paneMax(side) {
    const other = this.paneState[side === 'left' ? 'right' : 'left'];
    const otherW = other && other.open ? Math.min(other.w, 800) : 0;
    return Math.max(this.PANES[side].min, Math.min(800, window.innerWidth - otherW - 240));
  },

  applyPane(side) {
    const P = this.PANES[side], st = this.paneState[side];
    $(P.pane).classList.toggle('collapsed', !st.open);
    $(P.sash).classList.toggle('edge', !st.open);
    document.documentElement.style.setProperty(P.prop, Math.min(st.w, this.paneMax(side)) + 'px');
  },

  savePanes() {
    Settings.set('panes', this.paneState);
    try { localStorage.setItem('bp-panes', JSON.stringify(this.paneState)); } catch (e) { /* ignore */ }
  },

  setUnits(u) {
    Units.mode = u;
    Settings.set('units', u);
    Panels.showProps(this.sel);
    PcbView.redraw();
  },

  /* Write this file back out with the current view as its defaults. */
  async saveViewAsDefault() {
    const d = new Date(), p2 = n => String(n).padStart(2, '0');
    const s = Object.assign({}, Settings.file, {
      view: this.cur, units: Units.mode, panes: this.paneState,
      xray: View3D.xrayMode !== 'off', comps3d: View3D.showComps, fromViewer: true,
      savedAt: `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`,
    });
    if (this.m.pcb) Object.assign(s, PcbView.viewSettings());
    return Settings.saveFile(Settings.buildFile(s));
  },

  onKey(e) {
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault(); $('#search-input').focus(); $('#search-input').select(); return;
    }
    if (typing) {
      if (e.key === 'Escape') t.blur();
      return;
    }
    if (e.key === 'Escape') {
      const pops = $$('.popover:not(.hidden)');
      if (pops.length) { pops.forEach(p => p.classList.add('hidden')); return; }
      if (this.views[this.cur].onEscape && this.views[this.cur].onEscape()) return;
      this.select(null);
      return;
    }
    if (e.key === '/') { e.preventDefault(); $('#search-input').focus(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'm' || e.key === 'M') && this.cur === 'pcb') {
        e.preventDefault(); PcbView.toggleMeasure();
      }
      return;
    }
    if (e.key === '1') return this.setView('sch');
    if (e.key === '2') return this.setView('pcb');
    if (e.key === '3') return this.setView('3d');
    if (e.key === 'r' || e.key === 'R') return this.views[this.cur].resetView();
    const v = this.views[this.cur];
    if (v.onKey) v.onKey(e);
  },
};

/* ---------- left navigator, right information pane, search ---------- */

const ICONS = {
  sch: '<svg viewBox="0 0 16 16"><path d="M3 1.5h7l3 3v10H3z M10 1.5v3h3" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
  pcb: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4 6h4l2 3h2" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
};

const Panels = {
  m: null,
  compItems: [],
  netItems: [],

  init(m) {
    this.m = m;
    this.buildDocs();
    this.buildComps();
    this.buildNets();
    $$('.lp-head').forEach(h => h.addEventListener('click', () => h.parentElement.classList.toggle('open')));
    $('#comp-filter').addEventListener('input', debounce(() => this.filterList(this.compItems, $('#comp-filter').value), 80));
    $('#net-filter').addEventListener('input', debounce(() => this.filterList(this.netItems, $('#net-filter').value), 80));
    Search.init(m);
  },

  /* ---- navigator ---- */
  buildDocs() {
    const m = this.m;
    const tree = $('#doc-tree');
    tree.innerHTML = '';
    const nodes = m.pages.map((p, i) => {
      const row = el('div', { class: 'row', 'data-page': i, title: p.path + '  (' + p.file + ')' });
      row.innerHTML = ICONS.sch;
      row.appendChild(el('span', { text: p.parent === null ? p.name + '.kicad_sch' : p.name }));
      row.appendChild(el('span', { class: 'pg', text: p.page_no }));
      row.addEventListener('click', async () => { await App.setView('sch'); await SchView.showPage(i); });
      return el('li', null, row, el('ul'));
    });
    m.pages.forEach((p, i) => {
      if (p.parent === null || p.parent === undefined) tree.appendChild(nodes[i]);
      else nodes[p.parent].querySelector('ul').appendChild(nodes[i]);
    });
    if (m.pcb) {
      const row = el('div', { class: 'row', 'data-doc': 'pcb' });
      row.innerHTML = ICONS.pcb;
      row.appendChild(el('span', { text: (m.meta.project || 'board') + '.kicad_pcb' }));
      row.addEventListener('click', () => App.setView('pcb'));
      tree.appendChild(el('li', null, row));
    }
  },

  markDocs() {
    const sel = App.sel;
    const pages = sel && sel.type === 'net' ? new Set(this.m.netinfo[sel.net].pages) :
      sel && sel.type === 'comp' ? new Set(this.m.comps[sel.ref].pages) : new Set();
    $$('#doc-tree .row[data-page]').forEach(r => {
      const i = +r.dataset.page;
      r.classList.toggle('sel', App.cur === 'sch' && i === SchView.page);
      r.classList.toggle('has-net', pages.has(i));
    });
    const pr = $('#doc-tree .row[data-doc="pcb"]');
    if (pr) pr.classList.toggle('sel', App.cur === 'pcb' || App.cur === '3d');
  },

  buildComps() {
    const m = this.m;
    const ul = $('#comp-list');
    this.compItems = m.refs.map(ref => {
      const c = m.comps[ref];
      const li = el('li', { 'data-ref': ref, title: c.description || '' },
        el('span', { class: 'main', text: ref }), el('span', { class: 'sub', text: kiText(c.value) }));
      li.addEventListener('click', () => App.selectComp(ref, { zoom: true, source: 'list' }));
      li._text = (ref + ' ' + c.value + ' ' + c.footprint).toLowerCase();
      ul.appendChild(li);
      return li;
    });
    $('#comp-count').textContent = m.refs.length;
  },

  buildNets() {
    const m = this.m;
    const ul = $('#net-list');
    const order = m.nets.map((n, i) => i).filter(i => i > 0 &&
      (m.netinfo[i].nodes.length || m.netinfo[i].pages.length || m.netinfo[i].layers.length));
    order.sort((a, b) => naturalCompare(m.nets[a], m.nets[b]));
    this.netItems = order.map(i => {
      const info = m.netinfo[i];
      const li = el('li', { 'data-net': i },
        el('span', { class: 'main', text: kiText(m.nets[i]) }),
        el('span', { class: 'sub', text: info.nodes.length ? info.nodes.length + ' pins' : '' }));
      li.addEventListener('click', () => App.selectNet(i, { zoom: true, source: 'list' }));
      li._text = m.nets[i].toLowerCase() + ' ' + kiText(m.nets[i]).toLowerCase();
      ul.appendChild(li);
      return li;
    });
    $('#net-count').textContent = order.length;
  },

  filterList(items, q) {
    q = q.trim().toLowerCase();
    const re = q.includes('*') || q.includes('?') ? wildcardRegex(q) : null;
    for (const li of items) {
      const show = !q || (re ? re.test(li._text.split(' ')[0]) : li._text.includes(q));
      li.style.display = show ? '' : 'none';
    }
  },

  markLists(sel) {
    for (const li of $$('#comp-list li.sel, #net-list li.sel')) li.classList.remove('sel');
    let li = null;
    if (sel && sel.type === 'comp') li = $(`#comp-list li[data-ref="${CSS.escape(sel.ref)}"]`);
    if (sel && sel.type === 'net') li = $(`#net-list li[data-net="${sel.net}"]`);
    if (li) {
      li.classList.add('sel');
      const sec = li.closest('.lp-section');
      if (sec.classList.contains('open')) li.scrollIntoView({ block: 'nearest' });
    }
    this.markDocs();
  },

  /* ---- information pane ---- */
  section(title, body, opts) {
    opts = opts || {};
    const sec = el('div', { class: 'p-sec' + (opts.closed ? ' closed' : '') });
    const h = el('h4', null, el('span', { class: 'chev' }), title);
    if (opts.count !== undefined) h.appendChild(el('span', { class: 'count', text: opts.count }));
    h.addEventListener('click', () => sec.classList.toggle('closed'));
    sec.appendChild(h);
    const b = el('div', { class: 'p-body' });
    if (typeof body === 'string') b.innerHTML = body; else if (body) b.appendChild(body);
    sec.appendChild(b);
    return sec;
  },

  kv(rows) {
    const t = el('table', { class: 'kv' });
    for (const [k, v] of rows) {
      if (v === undefined || v === null || v === '') continue;
      const td = el('td');
      if (v instanceof Node) td.appendChild(v); else td.textContent = v;
      t.appendChild(el('tr', null, el('td', { text: k }), td));
    }
    return t;
  },

  link(text, fn, title) {
    return el('span', { class: 'link', text, title: title || '', onclick: e => { e.stopPropagation(); fn(); } });
  },

  netLink(ni) {
    if (!ni) return el('span', { class: 'muted', text: 'No net' });
    return this.link(kiText(this.m.nets[ni]), () => App.selectNet(ni, { zoom: true, source: 'pane' }), this.m.nets[ni]);
  },

  head(kind, title, sub, color) {
    const h = el('div', { class: 'p-head' });
    const k = el('div', { class: 'p-kind' }, el('span', { class: 'badge', style: color ? { background: color } : null }), kind);
    h.appendChild(k);
    h.appendChild(el('div', { class: 'p-title', text: title }));
    if (sub) h.appendChild(el('div', { class: 'p-sub', text: sub }));
    return h;
  },

  xprobeRow(avail) {
    const row = el('div', { class: 'xprobe-row' });
    for (const [v, label] of [['sch', 'SCH'], ['pcb', 'PCB'], ['3d', '3D']]) {
      const b = el('button', { 'data-view': v, text: label, title: 'Show in ' + label + ' view' });
      b.disabled = !avail[v];
      b.classList.toggle('cur', App.cur === v);
      b.addEventListener('click', () => App.probe(v));
      row.appendChild(b);
    }
    return row;
  },

  updateXprobe() {
    $$('#props .xprobe-row button').forEach(b => b.classList.toggle('cur', b.dataset.view === App.cur));
    this.markDocs();
    const conn = $('#props .conn-chips');
    if (conn) $$('.chip', conn).forEach(c => c.classList.toggle('cur', App.cur === 'sch' && +c.dataset.page === SchView.page));
  },

  showProps(sel) {
    const root = $('#props');
    root.innerHTML = '';
    if (!sel) return this.boardInfo(root);
    if (sel.type === 'comp') return this.compProps(root, sel.ref);
    if (sel.type === 'net') return this.netProps(root, sel);
    if (sel.type === 'sheet') return this.sheetProps(root, sel);
  },

  compProps(root, ref) {
    const m = this.m, c = m.comps[ref];
    const fp = c.fp >= 0 && m.pcb ? m.pcb.footprints[c.fp] : null;
    const head = this.head('Component', ref, kiText(c.value));
    head.appendChild(this.xprobeRow({ sch: c.units.length > 0, pcb: !!fp, '3d': !!fp }));
    root.appendChild(head);
    const ds = c.datasheet && c.datasheet !== '~' ? (/^https?:/i.test(c.datasheet)
      ? el('a', { href: c.datasheet, target: '_blank', rel: 'noopener', text: c.datasheet }) : c.datasheet) : '';
    root.appendChild(this.section('Properties', this.kv([
      ['Designator', ref],
      ['Value', kiText(c.value)],
      ['Description', c.description],
      ['Footprint', c.footprint || (fp && fp.fpid)],
      ['Library Symbol', c.lib],
      ['Datasheet', ds],
      ['Layer', fp ? (fp.side === 'B' ? 'Bottom Layer' : 'Top Layer') : ''],
      ['Location', fp ? Units.fmtPt(fp.pos) : ''],
      ['Rotation', fp ? (+fp.angle).toFixed(1) + '\u00b0' : ''],
      ['Mount', fp ? (fp.th ? 'Through-hole' : fp.smd ? 'SMD' : 'Unspecified') : ''],
      ['Fitted', c.dnp ? 'Not fitted (DNP)' : 'Fitted'],
    ])));
    const fields = Object.entries(c.fields || {}).filter(([k, v]) => v);
    if (fields.length) root.appendChild(this.section('Parameters', this.kv(fields), { count: fields.length }));
    if (c.pages.length) {
      const chips = el('div', { class: 'chips conn-chips' });
      for (const pi of c.pages) {
        const p = m.pages[pi];
        const chip = el('div', { class: 'chip', 'data-page': pi },
          el('span', { html: ICONS.sch, style: { width: '14px', color: '#9aa1ab' } }),
          el('span', { text: p.name }), el('span', { class: 'note', text: 'Page ' + p.page_no }));
        chip.classList.toggle('cur', App.cur === 'sch' && SchView.page === pi);
        chip.addEventListener('click', async () => { await App.setView('sch'); await SchView.showPage(pi); SchView.zoomToSelection(App.sel); });
        chips.appendChild(chip);
      }
      root.appendChild(this.section('Schematic Sheets', chips, { count: c.pages.length }));
    }
    if (c.pins.length) {
      const t = el('table', { class: 'pins' }, el('tr', null, el('th', { text: 'Pin' }), el('th', { text: 'Name' }), el('th', { text: 'Net' })));
      for (const [num, name, type, net] of c.pins) {
        t.appendChild(el('tr', { title: type || '' }, el('td', { text: num }), el('td', { text: kiText(name || '') }),
          el('td', null, this.netLink(net))));
      }
      root.appendChild(this.section('Pins', t, { count: c.pins.length, closed: c.pins.length > 40 }));
    }
  },

  netProps(root, sel) {
    const m = this.m, ni = sel.net, info = m.netinfo[ni];
    const name = m.nets[ni];
    const head = this.head('Net', kiText(name), info.cls ? 'Net class: ' + info.cls : '', '#e0b030');
    const inPcb = m.pcb && ni < m.pcb.nets.length;
    head.appendChild(this.xprobeRow({ sch: info.pages.length > 0, pcb: inPcb, '3d': inPcb }));
    root.appendChild(head);
    if (sel.prim) root.appendChild(this.primSection(sel.prim));
    root.appendChild(this.section('Properties', this.kv([
      ['Net Name', name],
      ['Net Class', info.cls],
      ['Nodes', String(info.nodes.length)],
      ['Routed Length', info.len ? Units.fmt(info.len, 2) : ''],
      ['Track Segments', info.tracks ? String(info.tracks) : ''],
      ['Vias', info.vias ? String(info.vias) : ''],
    ])));
    if (info.pages.length) {
      const chips = el('div', { class: 'chips conn-chips' });
      for (const pi of info.pages) {
        const p = m.pages[pi];
        const chip = el('div', { class: 'chip', 'data-page': pi, title: p.path },
          el('span', { html: ICONS.sch, style: { width: '14px', color: '#9aa1ab' } }),
          el('span', { text: p.name }), el('span', { class: 'note', text: 'Page ' + p.page_no }));
        chip.classList.toggle('cur', App.cur === 'sch' && SchView.page === pi);
        chip.addEventListener('click', async () => {
          await App.setView('sch'); await SchView.showPage(pi); SchView.zoomToSelection(App.sel);
        });
        chips.appendChild(chip);
      }
      root.appendChild(this.section('Connectivity', chips, { count: info.pages.length + (info.pages.length === 1 ? ' sheet' : ' sheets') }));
    }
    if (info.layers.length && m.pcb) {
      const chips = el('div', { class: 'chips' });
      for (const key of info.layers) {
        const L = PcbView.layerByKey[key];
        if (!L) continue;
        const chip = el('div', { class: 'chip' }, el('span', { class: 'sw', style: { background: L.color } }),
          el('span', { text: L.name }), el('span', { class: 'note', text: L.kicad }));
        chip.addEventListener('click', async () => { await App.setView('pcb'); PcbView.setCurrentLayer(key); });
        chips.appendChild(chip);
      }
      root.appendChild(this.section('Layers Used', chips, { count: info.layers.length }));
    }
    if (info.nodes.length) {
      const t = el('table', { class: 'pins' }, el('tr', null, el('th', { text: 'Designator' }), el('th', { text: 'Pin' }), el('th', { text: 'Pin Name' })));
      const nodes = info.nodes.slice().sort((a, b) => naturalCompare(a[0], b[0]) || naturalCompare(a[1], b[1]));
      for (const [ref, pin] of nodes) {
        const c = m.comps[ref];
        const p = c ? c.pins.find(x => x[0] === pin) : null;
        t.appendChild(el('tr', null,
          el('td', null, this.link(ref, () => App.selectComp(ref, { zoom: true, source: 'pane' }), c ? kiText(c.value) : '')),
          el('td', { text: pin }), el('td', { text: p ? kiText(p[1] || '') : '' })));
      }
      root.appendChild(this.section('Nodes', t, { count: info.nodes.length, closed: info.nodes.length > 60 }));
    }
  },

  primSection(prim) {
    const pcb = this.m.pcb;
    let rows = [], title = 'Selected Object';
    if (prim.kind === 'pad') {
      const p = pcb.pads[prim.idx], fp = pcb.footprints[p.fp];
      title = 'Pad ' + fp.ref + '-' + (p.num || '?');
      rows = [
        ['Component', this.link(fp.ref, () => App.selectComp(fp.ref, { zoom: true, source: 'pane' }))],
        ['Pad Number', p.num], ['Pin Function', kiText(p.func || '')], ['Type', p.type.toUpperCase()],
        ['Shape', p.shape], ['Size', Units.fmt(p.size[0], 3) + ' \u00d7 ' + Units.fmt(p.size[1], 3)],
        ['Hole', p.drill ? Units.fmt(p.drill.size[0], 3) + (p.drill.shape === 'oblong' ? ' \u00d7 ' + Units.fmt(p.drill.size[1], 3) : '') : ''],
        ['Layers', p.layers.map(k => PcbView.layerName(k)).join(', ')],
        ['Location', Units.fmtPt(p.pos)],
      ];
    } else if (prim.kind === 'via') {
      const v = pcb.vias[prim.idx];
      title = 'Via';
      rows = [['Diameter', Units.fmt(v.d, 3)], ['Hole Size', Units.fmt(v.dr, 3)],
        ['Span', PcbView.layerName(v.l[0]) + ' \u2192 ' + PcbView.layerName(v.l[v.l.length - 1])], ['Location', Units.fmtPt(v.p)]];
    } else if (prim.kind === 'track') {
      const t = pcb.tracks[prim.idx];
      title = t.c ? 'Arc' : 'Track';
      rows = [['Layer', PcbView.layerName(t.l)], ['Width', Units.fmt(t.w, 3)], ['Length', Units.fmt(t.len, 3)],
        ['Start', Units.fmtPt(t.s)], ['End', Units.fmtPt(t.e)]];
    } else if (prim.kind === 'zone') {
      const z = pcb.zones[prim.idx];
      title = 'Polygon Pour';
      rows = [['Layer', PcbView.layerName(z.l)], ['Name', z.name || '']];
    } else if (prim.kind === 'wire') {
      title = 'Wire';
    }
    return this.section(title, this.kv(rows));
  },

  sheetProps(root, sel) {
    const m = this.m;
    const sh = m.pages[sel.page].sheets[sel.idx];
    const head = this.head('Sheet Symbol', sh.name, sh.file, '#9b59b6');
    root.appendChild(head);
    const target = sh.target !== null && sh.target !== undefined ? m.pages[sh.target] : null;
    const body = this.kv([['Sheet Name', sh.name], ['File Name', sh.file],
      ['Page', target ? target.page_no : ''], ['Path', target ? target.path : '']]);
    const wrap = el('div', null, body);
    if (target) {
      wrap.appendChild(el('div', { style: { marginTop: '8px' } },
        el('button', { class: 'btn', text: 'Open Sheet', onclick: () => SchView.showPage(sh.target) })));
    }
    root.appendChild(this.section('Properties', wrap));
    if (sh.pins.length) {
      const t = el('table', { class: 'pins' }, el('tr', null, el('th', { text: 'Sheet Entry' }), el('th', { text: 'Net' })));
      for (const p of sh.pins) t.appendChild(el('tr', null, el('td', { text: kiText(p.name) }), el('td', null, this.netLink(p.n))));
      root.appendChild(this.section('Sheet Entries', t, { count: sh.pins.length }));
    }
  },

  boardInfo(root) {
    const m = this.m, pcb = m.pcb;
    root.appendChild(this.head('Project', m.meta.title || m.meta.project, m.meta.revision ? 'Revision ' + m.meta.revision : ''));
    if (pcb) {
      const top = pcb.footprints.filter(f => f.side !== 'B').length;
      const bw = pcb.bbox[2] - pcb.bbox[0], bh = pcb.bbox[3] - pcb.bbox[1];
      root.appendChild(this.section('Board Information', this.kv([
        ['Board Size', Units.fmt(bw, 2) + ' \u00d7 ' + Units.fmt(bh, 2)],
        ['Thickness', Units.fmt(pcb.thickness, 2)],
        ['Layers', pcb.copper.length + ' copper (' + pcb.copper.map(k => PcbView.layerName(k)).join(', ') + ')'],
        ['Components', pcb.footprints.length + '  (Top ' + top + ', Bottom ' + (pcb.footprints.length - top) + ')'],
        ['Nets', String(this.netItems.length)],
        ['Schematic Sheets', String(m.pages.length)],
      ])));
    }
    root.appendChild(this.section('Document', this.kv([
      ['Title', m.meta.title], ['Revision', m.meta.revision], ['Company', m.meta.company], ['Date', m.meta.date],
      ['Variant', m.meta.variant], ['Generated', m.meta.generated], ['KiCad', m.meta.kicad], ['BoardPass', m.meta.viewer_version],
    ])));
    const ctl = {
      sch: [['Pan', 'Drag (left / right)'], ['Zoom', 'Wheel'], ['Select component / net', 'Click'],
        ['Open sheet / follow port', 'Double-click'], ['Copy text or name', 'Right-click'],
        ['Parent sheet', 'Backspace'], ['Fit document', 'R']],
      pcb: [['Pan', 'Drag (left / right)'], ['Zoom', 'Wheel'], ['Select net / component', 'Click (repeat to cycle)'],
        ['Next / previous layer', '+ / \u2212'], ['Single layer mode', 'Shift+S'], ['Flip board', 'F'],
        ['Measure', 'Ctrl+M'], ['Add track to length', 'Ctrl+click'], ['Fit board', 'R']],
      '3d': [['Rotate', 'Left drag'], ['Pan', 'Right drag'], ['Zoom', 'Wheel'], ['Select', 'Click'], ['Reset view', 'R']],
    }[App.cur || 'sch'];
    const ul = el('ul', { class: 'ctrl-list' });
    for (const [a, b] of ctl.concat([['Switch view', '1 / 2 / 3'], ['Search', 'Ctrl+K'], ['Clear selection', 'Esc']])) {
      ul.appendChild(el('li', null, el('span', { text: a }), el('span', { class: 'kbd', text: b })));
    }
    root.appendChild(this.section('Controls', ul));
    if (m.meta.missing_models && m.meta.missing_models.length) {
      root.appendChild(el('div', { class: 'warn-box', text: m.meta.missing_models.length +
        ' 3D model file(s) were not found when generating, so some parts have no 3D body.' }));
    }
    if (m.meta.skipped_models && m.meta.skipped_models.length) {
      const n = m.meta.skipped_models.length;
      root.appendChild(el('div', { class: 'note-box', text: n + (n === 1 ? ' part was' : ' parts were') +
        ' left out of the 3D view to keep the file small: ' + m.meta.skipped_models.slice(0, 12).join(', ') +
        (n > 12 ? ', ...' : '') }));
    }
    const units = el('div', { class: 'seg' });
    for (const u of ['mm', 'mil']) {
      const b = el('button', { text: u, class: Units.mode === u ? 'on' : '' });
      b.addEventListener('click', () => App.setUnits(u));
      units.appendChild(b);
    }
    root.appendChild(el('div', { class: 'p-foot' }, el('span', { text: 'Units' }), units));
    const cb = el('input', { type: 'checkbox' });
    cb.checked = App.crossTabs;
    cb.addEventListener('change', () => App.enableCrossTabs(cb.checked));
    const sync = el('div', { class: 'p-foot', style: { flexDirection: 'column', alignItems: 'flex-start', gap: '4px' } },
      el('label', { class: 'check' }, cb, 'Sync cross selection with other browser tabs'),
      el('div', { class: 'muted', text: 'Tick this in every tab that should stay in sync.' }));
    root.appendChild(sync);
    root.appendChild(this.saveDefaultsRow());
    if (View3D.softwareGL) {
      root.appendChild(el('div', { class: 'warn-box', text: '3D is using software rendering (' + View3D.softwareGL +
        '). Turn on hardware acceleration in the browser settings for a faster 3D view.' }));
    }
  },

  saveDefaultsRow() {
    const status = el('div', { class: 'muted' });
    const saved = Settings.file.fromViewer && Settings.file.savedAt;
    status.textContent = saved ? 'This file\u2019s defaults were saved from the viewer on ' + Settings.file.savedAt + '.'
      : 'Saves a copy of this file that opens on the current tab, units, side, layers, opacity and panel widths.';
    const btn = el('button', { class: 'btn', text: 'Save view as default\u2026' });
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      status.textContent = 'Preparing file\u2026';
      try {
        const how = await App.saveViewAsDefault();
        status.textContent = how === 'picker' ? 'Saved. That file now opens with this view.'
          : how === 'download' ? 'Downloaded. Replace the original file with it to make this the default view.'
          : 'Cancelled.';
      } catch (e) {
        status.textContent = 'Could not save: ' + e.message;
      }
      btn.disabled = false;
    });
    return el('div', { class: 'p-foot', style: { flexDirection: 'column', alignItems: 'flex-start', gap: '6px' } },
      btn, status);
  },

  showSegments(segs) {
    const root = $('#props');
    root.innerHTML = '';
    const pcb = this.m.pcb;
    const head = this.head('Track Length', segs.length + (segs.length === 1 ? ' segment' : ' segments'),
      'Ctrl+click or Shift+click to add or remove');
    root.appendChild(head);
    let total = 0;
    const byLayer = new Map();
    const nets = new Set();
    for (const s of segs) {
      const t = pcb.tracks[s.idx];
      total += t.len;
      byLayer.set(t.l, (byLayer.get(t.l) || 0) + t.len);
      nets.add(t.n);
    }
    const rows = [['Segments', String(segs.length)], ['Total Length', Units.fmt(total, 3)]];
    for (const [k, len] of byLayer) rows.push([PcbView.layerName(k), Units.fmt(len, 3)]);
    root.appendChild(this.section('Length', this.kv(rows)));
    const chips = el('div', { class: 'chips' });
    for (const n of nets) {
      if (!n) continue;
      chips.appendChild(el('div', { class: 'chip', onclick: () => { PcbView.clearSegments(); App.selectNet(n, { zoom: true, source: 'pane' }); } },
        el('span', { text: kiText(this.m.nets[n]) })));
    }
    if (chips.childElementCount) root.appendChild(this.section('Nets', chips, { count: chips.childElementCount }));
    root.appendChild(el('div', { class: 'p-foot' }, el('button', { class: 'btn', text: 'Clear', onclick: () => PcbView.clearSegments() })));
  },
};

/* ---------- search (Ctrl+K) ---------- */
const Search = {
  m: null, items: [], active: 0,

  init(m) {
    this.m = m;
    const inp = $('#search-input'), dd = $('#search-dd');
    inp.addEventListener('input', () => this.run(inp.value));
    inp.addEventListener('focus', () => this.run(inp.value));
    inp.addEventListener('blur', () => setTimeout(() => dd.classList.add('hidden'), 150));
    inp.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); this.move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); this.move(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); this.choose(this.active); }
    });
  },

  move(d) {
    if (!this.items.length) return;
    this.active = (this.active + d + this.items.length) % this.items.length;
    $$('#search-dd .dd-item').forEach((n, i) => n.classList.toggle('active', i === this.active));
    const a = $('#search-dd .dd-item.active');
    if (a) a.scrollIntoView({ block: 'nearest' });
  },

  choose(i) {
    const it = this.items[i];
    if (!it) return;
    $('#search-dd').classList.add('hidden');
    $('#search-input').blur();
    if (it.type === 'comp') App.selectComp(it.ref, { zoom: true, source: 'search' });
    else App.selectNet(it.net, { zoom: true, source: 'search' });
  },

  query(q) {
    const m = this.m;
    q = q.trim();
    const comps = [], nets = [];
    if (!q) return { comps, nets };
    const terms = [];
    const re = /(\w[\w.\- ]*?):("[^"]*"|\S+)|("[^"]*"|\S+)/g;
    let mt;
    while ((mt = re.exec(q))) {
      if (mt[1]) terms.push({ key: mt[1].toLowerCase(), val: mt[2].replace(/^"|"$/g, '') });
      else terms.push({ key: null, val: mt[3].replace(/^"|"$/g, '') });
    }
    const compKeys = { designator: 'ref', ref: 'ref', comp: 'ref', component: 'ref', value: 'value', val: 'value',
      comment: 'value', footprint: 'footprint', package: 'footprint', description: 'description', lib: 'lib' };
    const netMatch = (ni, rx) => rx.test(m.nets[ni]) || rx.test(kiText(m.nets[ni]));
    const compMatch = (ref, key, rx) => {
      const c = m.comps[ref];
      if (key === 'ref') return rx.test(ref);
      if (compKeys[key]) return rx.test(c[compKeys[key]] || '');
      if (key === 'net' || key === 'connectsto') return null;
      if (key) {
        for (const [k, v] of Object.entries(c.fields || {})) if (k.toLowerCase() === key && rx.test(v)) return true;
        return false;
      }
      if (rx.test(ref) || rx.test(c.value || '') || rx.test(kiText(c.value || ''))) return true;
      for (const v of Object.values(c.fields || {})) if (v && rx.test(v)) return true;
      return false;
    };

    let compSet = m.refs.slice();
    let netSet = m.nets.map((n, i) => i).filter(i => i > 0);
    let wantComps = true, wantNets = true;
    for (const t of terms) {
      const rx = wildcardRegex(t.val);
      if (t.key === 'net') {
        wantComps = false;
        netSet = netSet.filter(ni => netMatch(ni, rx));
      } else if (t.key === 'connectsto' || t.key === 'connects') {
        const [ref, pin] = t.val.split('.');
        const c = m.comps[ref] || m.comps[Object.keys(m.comps).find(r => r.toLowerCase() === ref.toLowerCase())];
        const ns = new Set();
        if (c) for (const p of c.pins) if (p[3] && (!pin || p[0] === pin || kiText(p[1]).toLowerCase() === pin.toLowerCase())) ns.add(p[3]);
        netSet = netSet.filter(ni => ns.has(ni));
        const refs = new Set();
        for (const ni of ns) for (const [r] of m.netinfo[ni].nodes) if (!c || r !== c.ref) refs.add(r);
        compSet = compSet.filter(r => refs.has(r));
      } else if (t.key && !compKeys[t.key]) {
        wantNets = false;
        compSet = compSet.filter(r => compMatch(r, t.key, rx));
      } else if (t.key) {
        wantNets = false;
        compSet = compSet.filter(r => compMatch(r, compKeys[t.key] === 'ref' ? 'ref' : t.key, rx));
      } else {
        compSet = compSet.filter(r => compMatch(r, null, rx));
        netSet = netSet.filter(ni => netMatch(ni, rx));
      }
    }
    return { comps: wantComps ? compSet : [], nets: wantNets ? netSet : [] };
  },

  run(q) {
    const dd = $('#search-dd');
    dd.innerHTML = '';
    this.items = [];
    this.active = 0;
    if (!q.trim()) {
      dd.appendChild(el('div', { class: 'dd-hint', html:
        'Type a designator, value, net or parameter. Wildcards <code>*</code> <code>?</code>. Terms: ' +
        '<code>net:GND</code> <code>value:10k</code> <code>footprint:*0402*</code> <code>MPN:STM32*</code> ' +
        '<code>connectsto:U1</code> <code>connectsto:U1.12</code>' }));
      dd.classList.remove('hidden');
      return;
    }
    const { comps, nets } = this.query(q);
    const m = this.m;
    const ql = q.trim().toLowerCase();
    comps.sort((a, b) => (b.toLowerCase() === ql) - (a.toLowerCase() === ql) || naturalCompare(a, b));
    nets.sort((a, b) => (m.nets[b].toLowerCase() === ql) - (m.nets[a].toLowerCase() === ql) || naturalCompare(m.nets[a], m.nets[b]));
    const add = (it, main, sub) => {
      const i = this.items.length;
      this.items.push(it);
      const row = el('div', { class: 'dd-item' + (i === 0 ? ' active' : '') },
        el('span', { class: 'main', text: main }), el('span', { class: 'sub', text: sub }));
      row.addEventListener('mousedown', e => { e.preventDefault(); this.choose(i); });
      dd.appendChild(row);
    };
    if (comps.length) {
      dd.appendChild(el('div', { class: 'dd-group', text: 'Components (' + comps.length + ')' }));
      for (const r of comps.slice(0, 40)) {
        const c = m.comps[r];
        add({ type: 'comp', ref: r }, r, [kiText(c.value), c.footprint.split(':').pop()].filter(Boolean).join('  \u00b7  '));
      }
    }
    if (nets.length) {
      dd.appendChild(el('div', { class: 'dd-group', text: 'Nets (' + nets.length + ')' }));
      for (const ni of nets.slice(0, 40)) {
        add({ type: 'net', net: ni }, kiText(m.nets[ni]), m.netinfo[ni].nodes.length + ' pins');
      }
    }
    if (!this.items.length) dd.appendChild(el('div', { class: 'dd-hint', text: 'No matches' }));
    dd.classList.remove('hidden');
  },
};

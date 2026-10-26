/* ---------- 3D view (three.js) ---------- */

const TEX_COLORS = {
  mask: '#1d5a2c', maskCu: '#2f8040', finish: '#d6b25a', silk: '#f2f2ee', hole: '#161616',
  dim: 'rgba(0,0,0,0.62)', hlCu: '#ffc83a', hlFinish: '#ffe08a', edge: '#b7a676',
};

const View3D = {
  m: null, ready: false, sel: null, pendingZoom: false,
  showComps: true,

  init(m) {
    this.m = m;
    if (!m.pcb) { $('#viewtabs button[data-view="3d"]').disabled = true; return; }
    this.xrayMode = Settings.get('xray', true) === false ? 'off' : 'on';
    this.showComps = Settings.get('comps3d', true) !== false;
    $('#btn-3d-comps').classList.toggle('on', this.showComps);
    $$('#cam-seg button').forEach(b => b.addEventListener('click', () => this.setCamera(b.dataset.cam, true)));
    $$('#xray-seg button').forEach(b => {
      b.classList.toggle('on', b.dataset.xray === this.xrayMode);
      b.addEventListener('click', () => this.setXrayMode(b.dataset.xray));
    });
    $('#btn-3d-comps').addEventListener('click', () => {
      this.showComps = !this.showComps;
      Settings.set('comps3d', this.showComps);
      $('#btn-3d-comps').classList.toggle('on', this.showComps);
      if (this.compRoot) this.compRoot.visible = this.showComps;
      this.requestRender();
    });
    $$('#view-3d [data-act="fit"]').forEach(b => b.addEventListener('click', () => this.resetView()));
  },

  async show() {
    if (!this.ready) await this.setup();
    this.resize();
    if (this.texDirty) this.updateTextures();
    if (this.selDirty) this.applySelection();
    this.requestRender();
  },
  hide() {},

  async setup() {
    if (!window.THREE) { $('#three-msg').textContent = '3D library unavailable'; $('#three-msg').classList.remove('hidden'); return; }
    App.setLoading('Building 3D board...');
    const T = THREE;
    const canvas = $('#three-canvas');
    canvas.style.background = 'radial-gradient(ellipse at 50% 35%, #4a515b 0%, #2a2e34 55%, #1b1d21 100%)';
    const r = new T.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    r.setPixelRatio(window.devicePixelRatio || 1);
    r.outputColorSpace = T.SRGBColorSpace;
    r.toneMapping = T.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.9;
    this.renderer = r;
    const gl = r.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      const name = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '';
      if (/swiftshader|llvmpipe|software|basic render/i.test(name)) this.softwareGL = name;
    }
    const scene = new T.Scene();
    this.scene = scene;
    const pmrem = new T.PMREMGenerator(r);
    scene.environment = pmrem.fromScene(new T.RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.45;
    scene.add(new T.HemisphereLight(0xe8edf4, 0x3a4048, 0.5));
    const sun = new T.DirectionalLight(0xfff6ee, 0.95);
    sun.position.set(0.4, 1, 0.35);
    scene.add(sun);
    const back = new T.DirectionalLight(0xdde3ee, 0.32);
    back.position.set(-0.3, -1, -0.4);
    scene.add(back);

    this.camera = new T.PerspectiveCamera(30, 1, 0.5, 20000);
    this.controls = new T.OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener('change', () => this.requestRender());

    this.buildBoard();
    this.ready = true;
    this.resize();
    this.resetView();
    this.bindPicking(canvas);

    if (document.getElementById('blob-glb')) {
      App.setLoading('Loading 3D models...');
      try {
        const buf = await readBlob('glb', 'buffer');
        await new Promise((resolve, reject) => {
          new T.GLTFLoader().parse(buf, '', gltf => { this.addComponents(gltf.scene); resolve(); }, reject);
        });
      } catch (e) {
        console.error(e);
        $('#three-msg').textContent = 'Could not load component models: ' + e.message;
        $('#three-msg').classList.remove('hidden');
      }
    } else {
      $('#btn-3d-comps').disabled = true;
    }
    App.hideLoading();
    this.applySelection();
    this.requestRender();
  },

  /* ---- board body + textured surfaces ---- */
  buildBoard() {
    const T = THREE, pcb = this.m.pcb;
    const t = pcb.thickness || 1.6;
    const [x0, y0, x1, y1] = pcb.bbox;
    this.bb = { x0, y0, w: x1 - x0, h: y1 - y0, t };
    let outline = pcb.outline;
    if (!outline || !outline.length) outline = [{ outer: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], holes: [] }];
    const mk = (flip) => outline.map(o => {
      const s = new T.Shape(o.outer.map(p => new T.Vector2(p[0], flip ? -p[1] : p[1])));
      s.holes = o.holes.map(h => new T.Path(h.map(p => new T.Vector2(p[0], flip ? -p[1] : p[1]))));
      return s;
    });
    const group = new T.Group();
    const sides = new T.ExtrudeGeometry(mk(false), { depth: t, bevelEnabled: false, curveSegments: 8 });
    sides.rotateX(Math.PI / 2);
    sides.translate(0, t, 0);
    this.edgeMat = new T.MeshStandardMaterial({ color: '#6e6248', roughness: 0.9, metalness: 0 });
    group.add(new T.Mesh(sides, [new T.MeshBasicMaterial({ visible: false }), this.edgeMat]));

    const uv = geo => {
      const pos = geo.attributes.position, arr = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) {
        arr[2 * i] = (pos.getX(i) - x0) / this.bb.w;
        arr[2 * i + 1] = 1 - (pos.getZ(i) - y0) / this.bb.h;
      }
      geo.setAttribute('uv', new T.BufferAttribute(arr, 2));
    };
    const top = new T.ShapeGeometry(mk(true), 8);
    top.rotateX(-Math.PI / 2);
    top.translate(0, t + 0.004, 0);
    uv(top);
    const bot = new T.ShapeGeometry(mk(false), 8);
    bot.rotateX(Math.PI / 2);
    bot.translate(0, -0.004, 0);
    uv(bot);

    const maxTex = Math.min(4096, this.renderer.capabilities.maxTextureSize);
    this.k = Math.min(24, maxTex / Math.max(this.bb.w, this.bb.h));
    this.texCanvas = {};
    this.tex = {};
    this.capMesh = {};
    for (const [side, geo] of [['F', top], ['B', bot]]) {
      const c = document.createElement('canvas');
      c.width = Math.ceil(this.bb.w * this.k);
      c.height = Math.ceil(this.bb.h * this.k);
      this.texCanvas[side] = c;
      const tex = new T.CanvasTexture(c);
      tex.colorSpace = T.SRGBColorSpace;
      tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
      this.tex[side] = tex;
      const mat = new T.MeshStandardMaterial({ map: tex, roughness: (pcb.stack && pcb.stack.maskRough) || 0.85, metalness: 0.02 });
      const mesh = new T.Mesh(geo, mat);
      mesh.userData.side = side;
      this.capMesh[side] = mesh;
      group.add(mesh);
    }
    this.boardGroup = group;
    this.scene.add(group);
    this.updateTextures();
  },

  drawBatchMono(ctx, b, color, minW, opts) {
    if (!b || b.empty) return;
    opts = opts || {};
    ctx.fillStyle = color; ctx.strokeStyle = color;
    if (!opts.noZones) for (const z of b.zones) ctx.fill(z.p, 'evenodd');
    for (const c of b.cells.values()) {
      for (const [w, p] of c.tracks) { ctx.lineWidth = Math.max(w, minW); ctx.stroke(p); }
      if (c.pads) ctx.fill(c.pads);
      if (c.vias) ctx.fill(c.vias);
      if (c.gfxFill) ctx.fill(c.gfxFill);
      for (const [w, p] of c.gfxStroke) { ctx.lineWidth = Math.max(w, minW); ctx.stroke(p); }
      for (const [w, p] of c.text) { ctx.lineWidth = Math.max(w, minW); ctx.stroke(p); }
    }
  },

  drawSide(side) {
    const c = this.texCanvas[side], ctx = c.getContext('2d');
    const P = PcbView, pcb = this.m.pcb;
    const stack = pcb.stack || {};
    const k = this.k, minW = 1 / k;
    const cu = side === 'F' ? pcb.copper[0] : pcb.copper[pcb.copper.length - 1];
    const maskKey = side + '.Mask', silkKey = side + '.Silkscreen';
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.setTransform(k, 0, 0, k, -this.bb.x0 * k, -this.bb.y0 * k);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.fillStyle = stack.mask || TEX_COLORS.mask;
    ctx.fill(P.boardPath, 'evenodd');
    ctx.save();
    ctx.clip(P.boardPath, 'evenodd');
    this.drawBatchMono(ctx, P.batches[cu], TEX_COLORS.maskCu, minW);
    this.drawBatchMono(ctx, P.batches[maskKey], stack.finishColor || TEX_COLORS.finish, minW);
    const multi = P.multi ? [...P.multi.cells.values()] : [];
    ctx.fillStyle = stack.finishColor || TEX_COLORS.finish;
    for (const c of multi) if (c.pads) ctx.fill(c.pads);
    this.drawBatchMono(ctx, P.batches[silkKey], stack.silk || TEX_COLORS.silk, minW);
    ctx.fillStyle = TEX_COLORS.hole;
    for (const c of multi) if (c.holes) ctx.fill(c.holes);
    ctx.restore();
    this.tex[side].needsUpdate = true;
  },

  updateTextures() {
    if (!this.ready && !this.texCanvas) return;
    if (App.cur !== '3d' && this.ready) { this.texDirty = true; return; }
    this.texDirty = false;
    this.drawSide('F');
    this.drawSide('B');
    this.requestRender();
  },

  /* ---- components ---- */
  addComponents(root) {
    const T = THREE;
    root.scale.setScalar(1000);
    root.updateMatrixWorld(true);
    const byRef = new Map();
    root.traverse(o => {
      if (!o.isMesh) return;
      let n = o;
      while (n && !(n.name && this.m.comps[n.name])) n = n.parent;
      if (!n) return;
      const geom = o.geometry.clone();
      o.updateWorldMatrix(true, false);
      geom.applyMatrix4(o.matrixWorld);
      const mat = Array.isArray(o.material) ? o.material[0] : o.material;
      if (!byRef.has(n.name)) byRef.set(n.name, new Map());
      const gm = byRef.get(n.name);
      if (!gm.has(mat.uuid)) gm.set(mat.uuid, { mat, geoms: [] });
      gm.get(mat.uuid).geoms.push(geom);
    });
    const shared = new Map();
    const variants = mat => {
      let v = shared.get(mat.uuid);
      if (v) return v;
      const normal = mat.clone();
      const dim = normal.clone();
      dim.transparent = false;
      dim.opacity = 1;
      dim.depthWrite = true;
      dim.customProgramCacheKey = () => 'gray-' + mat.uuid;
      dim.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <opaque_fragment>',
          `#include <opaque_fragment>
           gl_FragColor.rgb = vec3(dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114)));`
        );
      };
      const hl = normal.clone();
      if (hl.emissive) hl.emissive.setHex(0x163a66);
      v = { normal, dim, hl };
      shared.set(mat.uuid, v);
      return v;
    };
    const out = new T.Group();
    this.compNodes = {};
    for (const [ref, gm] of byRef) {
      const node = new T.Group();
      node.name = ref;
      for (const g of gm.values()) {
        let merged = null;
        try { merged = T.BufferGeometryUtils.mergeGeometries(g.geoms, false); }
        catch (e) { merged = null; }
        const v = variants(g.mat);
        if (merged) {
          g.geoms.forEach(x => x.dispose());
          const mesh = new T.Mesh(merged, v.normal);
          mesh.userData.mats = v;
          mesh.userData.ref = ref;
          node.add(mesh);
        } else {
          for (const geom of g.geoms) {
            const mesh = new T.Mesh(geom, v.normal);
            mesh.userData.mats = v;
            mesh.userData.ref = ref;
            node.add(mesh);
          }
        }
      }
      out.add(node);
      this.compNodes[ref] = node;
    }
    out.visible = this.showComps;
    this.compRoot = out;
    this.scene.add(out);
  },

  applySelection() {
    if (!this.ready) return;
    this.selDirty = false;
    const sel = this.sel;
    const dimAll = !!(sel && (sel.type === 'net' || sel.type === 'comp'));
    // A selected part stays solid. The other models stay grayscale, and fade a
    // little further than they do for a net so the chosen part reads clearly.
    const ghost = !!(sel && sel.type === 'comp');
    if (this.compNodes) {
      const seen = new Set();
      for (const [ref, node] of Object.entries(this.compNodes)) {
        const hl = ghost && sel.ref === ref;
        node.traverse(mesh => {
          if (!mesh.isMesh || !mesh.userData.mats) return;
          const dim = mesh.userData.mats.dim;
          if (!seen.has(dim)) {
            seen.add(dim);
            dim.transparent = ghost;
            dim.opacity = ghost ? 0.58 : 1;
            dim.depthWrite = !ghost;
            dim.needsUpdate = true;
          }
          mesh.material = hl ? mesh.userData.mats.hl : (dimAll ? dim : mesh.userData.mats.normal);
        });
      }
    }
    this.applyXray();
    this.requestRender();
  },

  setXrayMode(mode) {
    this.xrayMode = mode;
    Settings.set('xray', mode !== 'off');
    $$('#xray-seg button').forEach(b => b.classList.toggle('on', b.dataset.xray === mode));
    if (this.ready) { this.applyXray(); this.requestRender(); }
  },

  xrayOn() {
    return this.xrayMode !== 'off' && !!(this.sel && this.sel.type === 'net');
  },

  applyXray() {
    const on = this.xrayOn();
    const net = this.sel && this.sel.type === 'net' ? this.sel.net : null;
    // A selected net or component fades the board the same amount. X-ray also
    // draws the inner layers of a net; off keeps only the top and bottom copper.
    // The board edge fades with the faces so the net shows through it too.
    // Toggling `transparent` changes the compiled shader, hence needsUpdate.
    const fade = !!(this.sel && (this.sel.type === 'net' || this.sel.type === 'comp'));
    const mats = [this.capMesh.F && this.capMesh.F.material, this.capMesh.B && this.capMesh.B.material, this.edgeMat];
    for (const mat of mats) {
      if (!mat) continue;
      if (mat.transparent !== fade) mat.needsUpdate = true;
      mat.transparent = fade;
      mat.opacity = fade ? 0.2 : 1;
      mat.depthWrite = !fade;
    }
    this.showNet(net, on);
  },

  showNet(net, xray) {
    if (this.netGroup) {
      this.scene.remove(this.netGroup);
      this.netGroup = null;
    }
    if (!net) return;
    // Recently shown nets are kept so switching back and forth is instant.
    const cache = this.netCache = this.netCache || new Map();
    const key = net + (xray ? ':x' : ':o');
    let group = cache.get(key);
    if (group) cache.delete(key);
    else group = this.buildNetGroup(net, xray);
    cache.set(key, group);
    while (cache.size > 6) {
      const [oldKey, old] = cache.entries().next().value;
      cache.delete(oldKey);
      old.traverse(o => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); }
      });
    }
    this.netGroup = group;
    this.scene.add(group);
  },

  layerY(layer, xray) {
    const pcb = this.m.pcb;
    const st = pcb.stack && pcb.stack.layers[layer];
    const top = pcb.copper[0], bot = pcb.copper[pcb.copper.length - 1];
    if (!xray) {
      if (layer === top) return (this.bb ? this.bb.t : 1.6) + 0.15;
      if (layer === bot) return -0.15;
      return null;
    }
    return st ? st.y : null;
  },

  /* Pours become one flat textured quad per layer. Rasterizing them on a 2D
   * canvas is far cheaper than triangulating outlines with tens of thousands
   * of points. */
  zoneQuad(zones, y, color) {
    const T = THREE, k = this.k;
    let bb = null;
    for (const z of zones) bb = boxUnion(bb, z.bb);
    if (!bb || bb[2] - bb[0] < 0.01 || bb[3] - bb[1] < 0.01) return null;
    const w = bb[2] - bb[0], h = bb[3] - bb[1];
    const c = document.createElement('canvas');
    c.width = Math.max(2, Math.ceil(w * k));
    c.height = Math.max(2, Math.ceil(h * k));
    const ctx = c.getContext('2d');
    ctx.setTransform(c.width / w, 0, 0, c.height / h, -bb[0] * c.width / w, -bb[1] * c.height / h);
    ctx.fillStyle = '#ffffff';
    for (const z of zones) ctx.fill(z._p || (z._p = polysPath(z.p)), 'evenodd');
    const tex = new T.CanvasTexture(c);
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    const geo = new T.PlaneGeometry(w, h);
    geo.rotateX(-Math.PI / 2);
    geo.translate(bb[0] + w / 2, y, bb[1] + h / 2);
    const mat = new T.MeshBasicMaterial({ color, map: tex, alphaTest: 0.5, side: T.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    return new T.Mesh(geo, mat);
  },

  buildNetGroup(net, xray) {
    const T = THREE, pcb = this.m.pcb;
    const e = PcbView.byNet.get(net);
    const group = new T.Group();
    if (!e) return group;
    const stack = (pcb.stack && pcb.stack.layers) || {};
    const outer = new Set([pcb.copper[0], pcb.copper[pcb.copper.length - 1]]);
    const useLayer = layer => xray || outer.has(layer);
    const buckets = {};
    const add = (layer, mesh) => {
      if (!mesh) return;
      mesh.updateMatrix();
      mesh.geometry.applyMatrix4(mesh.matrix);
      (buckets[layer] = buckets[layer] || []).push(mesh.geometry);
    };
    const seg = (s, ept, w, y, thick) => {
      const dx = ept[0] - s[0], dz = ept[1] - s[1];
      const len = Math.hypot(dx, dz);
      if (len < 0.01) return null;
      const geo = new T.BoxGeometry(len, Math.max(thick || 0.035, 0.04), Math.max(w, 0.05));
      const mesh = new T.Mesh(geo);
      mesh.position.set((s[0] + ept[0]) / 2, y, (s[1] + ept[1]) / 2);
      mesh.rotation.y = Math.atan2(-dz, dx);
      return mesh;
    };
    for (const i of e.tracks) {
      const t = pcb.tracks[i];
      const y = this.layerY(t.l, xray);
      if (y === null) continue;
      const thick = xray && stack[t.l] ? stack[t.l].t : 0.06;
      if (t.c) {
        const n = Math.max(4, Math.ceil(Math.abs(t.a2 - t.a1) / 12));
        let prev = null;
        for (let k = 0; k <= n; k++) {
          const a = (t.a1 + (t.a2 - t.a1) * k / n) * Math.PI / 180;
          const p = [t.c[0] + t.r * Math.cos(a), t.c[1] + t.r * Math.sin(a)];
          if (prev) add(t.l, seg(prev, p, t.w, y, thick));
          prev = p;
        }
      } else add(t.l, seg(t.s, t.e, t.w, y, thick));
    }
    for (const i of e.pads) {
      const p = pcb.pads[i];
      for (const layer of p.layers) {
        const y = this.layerY(layer, xray);
        if (y === null) continue;
        const sh = padShapeOn(p, layer);
        const h = xray && stack[layer] ? Math.max(stack[layer].t, 0.04) : 0.06;
        const geo = (sh.shape === 'circle' || Math.abs(sh.size[0] - sh.size[1]) < 0.02)
          ? new T.CylinderGeometry(sh.size[0] / 2, sh.size[0] / 2, h, 14)
          : new T.BoxGeometry(sh.size[0], h, sh.size[1]);
        const mesh = new T.Mesh(geo);
        mesh.position.set(p.pos[0], y, p.pos[1]);
        mesh.rotation.y = p.angle * Math.PI / 180;
        add(layer, mesh);
      }
      if (xray && p.type === 'th' && p.layers.length > 1) {
        const ys = p.layers.map(k => stack[k]).filter(Boolean).map(s => s.y);
        if (ys.length > 1) {
          const y0 = Math.min(...ys), y1 = Math.max(...ys);
          const r = (p.drill ? Math.max(p.drill.size[0], p.drill.size[1]) : Math.min(p.size[0], p.size[1])) / 2;
          const mesh = new T.Mesh(new T.CylinderGeometry(r, r, Math.max(0.05, y1 - y0), 12));
          mesh.position.set(p.pos[0], (y0 + y1) / 2, p.pos[1]);
          add('__barrel', mesh);
        }
      }
    }
    for (const i of e.vias) {
      const v = pcb.vias[i];
      if (xray) {
        const ys = v.l.map(k => stack[k]).filter(Boolean).map(s => s.y);
        if (ys.length < 1) continue;
        const y0 = Math.min(...ys), y1 = Math.max(...ys);
        const mesh = new T.Mesh(new T.CylinderGeometry(v.d / 2, v.d / 2, Math.max(0.05, y1 - y0 + 0.04), 12));
        mesh.position.set(v.p[0], (y0 + y1) / 2, v.p[1]);
        add('__barrel', mesh);
      } else {
        for (const layer of outer) {
          if (!v.l.includes(layer)) continue;
          const y = this.layerY(layer, false);
          const mesh = new T.Mesh(new T.CylinderGeometry(v.d / 2, v.d / 2, 0.06, 12));
          mesh.position.set(v.p[0], y, v.p[1]);
          add(layer, mesh);
        }
      }
    }
    const layerColor = layer => (PcbView.layerByKey[layer] || {}).color || '#ffffff';
    const zonesByLayer = {};
    for (const i of e.zones) {
      const z = pcb.zones[i];
      if (z.p && z.bb && useLayer(z.l)) (zonesByLayer[z.l] = zonesByLayer[z.l] || []).push(z);
    }
    for (const [layer, zones] of Object.entries(zonesByLayer)) {
      const y = this.layerY(layer, xray);
      if (y === null) continue;
      const quad = this.zoneQuad(zones, y, layerColor(layer));
      if (quad) group.add(quad);
    }
    for (const [layer, geoms] of Object.entries(buckets)) {
      const color = layer === '__barrel' ? '#e4e4e4' : layerColor(layer);
      const mat = new T.MeshBasicMaterial({ color, side: T.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
      let merged = null;
      try { merged = T.BufferGeometryUtils.mergeGeometries(geoms, false); } catch (err) { merged = null; }
      if (merged) {
        geoms.forEach(g => g.dispose());
        group.add(new T.Mesh(merged, mat));
      } else {
        for (const g of geoms) group.add(new T.Mesh(g, mat));
      }
    }
    return group;
  },

  /* Selections made in other views are applied when the 3D tab is shown. */
  setSelection(sel) {
    this.sel = sel;
    if (!this.ready) return;
    if (App.cur !== '3d') { this.selDirty = true; return; }
    this.applySelection();
  },

  /* ---- picking ---- */
  bindPicking(canvas) {
    let down = null;
    canvas.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY, b: e.button }; });
    canvas.addEventListener('pointerup', e => {
      if (!down || down.b !== 0 || Math.abs(e.clientX - down.x) + Math.abs(e.clientY - down.y) > 4) { down = null; return; }
      down = null;
      const r = canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      this.pick(ndc);
    });
  },

  pick(ndc) {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const targets = [this.capMesh.F, this.capMesh.B];
    if (this.compRoot && this.showComps) targets.push(this.compRoot);
    const hits = ray.intersectObjects(targets, true);
    for (const h of hits) {
      let o = h.object;
      while (o && !o.userData.ref && !o.userData.side) o = o.parent;
      if (!o) continue;
      if (o.userData.ref) {
        // ignore see-through (masked) parts so the board underneath stays clickable
        const mt = Array.isArray(o.material) ? o.material[0] : o.material;
        if (mt && mt.opacity < 0.5 && this.sel) continue;
        return App.select({ type: 'comp', ref: o.userData.ref }, { source: '3d' });
      }
      if (o.userData.side && h.uv) {
        const x = this.bb.x0 + h.uv.x * this.bb.w;
        const y = this.bb.y0 + (1 - h.uv.y) * this.bb.h;
        const pcb = this.m.pcb;
        const cu = o.userData.side === 'F' ? pcb.copper[0] : pcb.copper[pcb.copper.length - 1];
        const hit = PcbView.hitOnLayers(x, y, [MULTI, cu], 0.05);
        if (hit && hit.net) return App.select({ type: 'net', net: hit.net, prim: { kind: hit.kind, idx: hit.idx } }, { source: '3d' });
        const side = o.userData.side;
        const fps = PcbView.hitComps(x, y).filter(r => pcb.footprints[PcbView.fpByRef[r]].side === side);
        if (fps.length) return App.select({ type: 'comp', ref: fps[0] }, { source: '3d' });
        return App.select(null);
      }
    }
    App.select(null);
  },

  /* ---- camera ---- */
  center() {
    const b = this.bb;
    return new THREE.Vector3(b.x0 + b.w / 2, b.t / 2, b.y0 + b.h / 2);
  },

  fitDistance(size) {
    const fov = this.camera.fov * Math.PI / 180;
    const aspect = Math.max(0.3, this.camera.aspect);
    return (size / 2) / Math.tan(fov / 2) / Math.min(1, aspect) * 1.15;
  },

  setCamera(kind, animate) {
    if (!this.ready) return;
    $$('#cam-seg button').forEach(b => b.classList.toggle('on', b.dataset.cam === kind));
    const c = this.center();
    const d = this.fitDistance(Math.max(this.bb.w, this.bb.h * this.camera.aspect));
    let pos;
    if (kind === 'top') pos = new THREE.Vector3(c.x, c.y + d, c.z + 1e-3);
    else if (kind === 'bottom') pos = new THREE.Vector3(c.x, c.y - d, c.z - 1e-3);
    else pos = new THREE.Vector3(c.x - d * 0.25, c.y + d * 0.72, c.z + d * 0.72);
    this.flyTo(c, pos, animate);
  },

  flyTo(target, pos, animate) {
    const cam = this.camera, ctl = this.controls;
    if (!animate) { cam.position.copy(pos); ctl.target.copy(target); ctl.update(); this.requestRender(); return; }
    const p0 = cam.position.clone(), t0 = ctl.target.clone();
    const start = performance.now(), dur = 380;
    const step = () => {
      const a = Math.min(1, (performance.now() - start) / dur);
      const e = a < 0.5 ? 2 * a * a : 1 - Math.pow(-2 * a + 2, 2) / 2;
      cam.position.lerpVectors(p0, pos, e);
      ctl.target.lerpVectors(t0, target, e);
      ctl.update();
      this.renderNow();
      if (a < 1) requestAnimationFrame(step);
    };
    step();
  },

  resetView() { this.setCamera('iso', false); },

  zoomToSelection(sel) {
    if (!this.ready || !sel) return;
    let box = null, side = 'F';
    if (sel.type === 'comp' && this.compNodes && this.compNodes[sel.ref]) {
      const node = this.compNodes[sel.ref];
      node.updateWorldMatrix(true, true);
      const b3 = new THREE.Box3().setFromObject(node);
      if (!b3.isEmpty()) box = [b3.min.x, b3.min.z, b3.max.x, b3.max.z];
    }
    if (!box) box = PcbView.selBox(sel);
    if (!box) return;
    if (sel.type === 'comp') {
      const fi = PcbView.fpByRef[sel.ref];
      if (fi !== undefined) side = this.m.pcb.footprints[fi].side;
    } else if (sel.type === 'net') {
      const e = PcbView.byNet.get(sel.net);
      const pcb = this.m.pcb;
      const bottomCu = pcb.copper[pcb.copper.length - 1];
      if (e) {
        let f = 0, b = 0;
        for (const i of e.tracks) pcb.tracks[i].l === pcb.copper[0] ? f++ : pcb.tracks[i].l === bottomCu ? b++ : 0;
        for (const i of e.pads) { const p = pcb.pads[i]; if (p.layers.includes(pcb.copper[0])) f++; else if (p.layers.includes(bottomCu)) b++; }
        side = b > f ? 'B' : 'F';
      }
    }
    const size = Math.max(box[2] - box[0], box[3] - box[1], sel.type === 'comp' ? 10 : 15);
    const target = new THREE.Vector3((box[0] + box[2]) / 2, side === 'B' ? 0 : this.bb.t, (box[1] + box[3]) / 2);
    const d = this.fitDistance(size * 1.6);
    const dir = side === 'B' ? new THREE.Vector3(0.15, -0.8, 0.55) : new THREE.Vector3(-0.15, 0.8, 0.55);
    dir.normalize();
    this.flyTo(target, target.clone().addScaledVector(dir, d), true);
  },

  resize() {
    if (!this.ready) return;
    const c = this.renderer.domElement;
    const r = c.parentElement.getBoundingClientRect();
    this.renderer.setSize(r.width, r.height, false);
    this.camera.aspect = r.width / Math.max(1, r.height);
    this.camera.updateProjectionMatrix();
    this.requestRender();
  },

  requestRender() {
    if (!this.ready || this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      if (App.cur !== '3d') return;
      const moving = this.controls.update();
      this.renderNow();
      if (moving) this.requestRender();
    });
  },

  renderNow() { this.renderer.render(this.scene, this.camera); },
};

"""KiCad schematic reader + connectivity solver.

Parses .kicad_sch files directly (eeschema has no Python API), expands the
sheet hierarchy into page instances, computes absolute pin locations and
symbol extents, and builds wire-level connectivity so every wire / label /
pin / junction on every page can be tied to a netlist net name.
"""

import math
import os
import re

from . import sexpr
from .sexpr import child, children, value, flag

IU = 10000  # schematic internal units per mm, used for exact point matching

PAPER_SIZES = {
    'A5': (210, 148), 'A4': (297, 210), 'A3': (420, 297), 'A2': (594, 420),
    'A1': (841, 594), 'A0': (1189, 841), 'A': (279.4, 215.9),
    'B': (431.8, 279.4), 'C': (558.8, 431.8), 'D': (863.6, 558.8),
    'E': (1117.6, 863.6), 'USLetter': (279.4, 215.9),
    'USLegal': (355.6, 215.9), 'USLedger': (431.8, 279.4),
}


def _key(x, y):
    return (int(round(x * IU)), int(round(y * IU)))


def _at(node):
    a = child(node, 'at')
    if a is None:
        return 0.0, 0.0, 0.0
    vals = [float(v) for v in a[1:4] if not isinstance(v, list)]
    while len(vals) < 3:
        vals.append(0.0)
    return vals[0], vals[1], vals[2]


def _pts(node):
    p = child(node, 'pts')
    if p is None:
        return []
    return [(float(xy[1]), float(xy[2])) for xy in children(p, 'xy')]


def _hidden(node):
    if flag(node, 'hide'):
        return True
    eff = child(node, 'effects')
    return eff is not None and flag(eff, 'hide')


def _font_size(node, default=1.27):
    eff = child(node, 'effects')
    if eff is not None:
        font = child(eff, 'font')
        if font is not None:
            size = child(font, 'size')
            if size is not None:
                return float(size[1]), float(size[2])
    return default, default


def _justify(node):
    eff = child(node, 'effects')
    j = child(eff, 'justify') if eff is not None else None
    if j is None:
        return 'center', 'center'
    words = [w for w in j[1:] if not isinstance(w, list)]
    h = 'left' if 'left' in words else 'right' if 'right' in words else 'center'
    v = 'top' if 'top' in words else 'bottom' if 'bottom' in words else 'center'
    return h, v


def display_text(text):
    """Strip KiCad text markup (~{overbar}, _{sub}, ^{sup}) for display."""
    if not text:
        return text
    prev = None
    while prev != text:
        prev = text
        text = re.sub(r'[~_^]\{([^{}]*)\}', r'\1', text)
    return text.replace('{slash}', '/').replace('{backslash}', '\\') \
        .replace('{dblquote}', '"').replace('{colon}', ':') \
        .replace('{lt}', '<').replace('{gt}', '>').replace('{brace}', '{')


def text_width(text, size):
    return max(1, len(display_text(text))) * size * 0.78


# Links the viewer may open: web and mail addresses, or "#<page number>" for a
# page of this schematic (KiCad's own syntax for links between sheets).
_URL_RE = re.compile(r'(?:https?://|mailto:)[^\s<>"]+', re.I)
_LINK_OK_RE = re.compile(r'^(?:(?:https?://|mailto:)[^\s<>"]+|#[^\s<>"]+)$', re.I)


def _href(node):
    eff = child(node, 'effects')
    h = child(eff, 'href') if eff is not None else None
    return h[1] if h is not None and len(h) > 1 and not isinstance(h[1], list) else ''


def _text_link(node):
    """The link a schematic text or text box points to, or None.

    An explicit hyperlink (set in KiCad's text properties) wins; otherwise the
    first web or mail address written in the text itself.
    """
    href = _href(node).strip()
    if not href:
        m = _URL_RE.search(display_text(node[1]) if len(node) > 1 and not isinstance(node[1], list) else '')
        href = m.group(0).rstrip('.,;:)]}\'') if m else ''
    return href if href and _LINK_OK_RE.match(href) else None


TEXT_LIFT = 0.254      # KiCad draws free text this far above its anchor


def _text_box(node):
    """Extent of a free text item: lines stacked from the anchor per its justification.

    Sized a little generously (wider characters than text_width assumes), since
    it is only used as a click target for links.
    """
    x, y, a = _at(node)
    sw, sh = _font_size(node)
    lines = display_text(node[1]).split('\n')
    w = max(max(1, len(line)) * sw * 0.92 for line in lines)
    line_h = sh * 1.5
    h = line_h * (len(lines) - 1) + sh * 1.25
    hj, vj = _justify(node)
    x0 = {'left': 0, 'center': -w / 2, 'right': -w}[hj]
    y0 = {'top': 0, 'center': -h / 2, 'bottom': -h}[vj] - TEXT_LIFT
    corners = [(x0, y0), (x0 + w, y0 + h)]
    rot = int(round(a)) % 360
    if rot == 90:
        corners = [(cy, -cx) for cx, cy in corners]
    elif rot == 180:
        corners = [(-cx, -cy) for cx, cy in corners]
    elif rot == 270:
        corners = [(-cy, cx) for cx, cy in corners]
    xs = [x + c[0] for c in corners]
    ys = [y + c[1] for c in corners]
    return [min(xs), min(ys), max(xs), max(ys)]


# --------------------------------------------------------------------------
# Symbol transform (mirrors SCH_SYMBOL::SetOrientation in KiCad)
# --------------------------------------------------------------------------

def _compose(m, t):
    x1, y1, x2, y2 = m
    a1, b1, a2, b2 = t
    return (x1 * a1 + x2 * b1, y1 * a1 + y2 * b1,
            x1 * a2 + x2 * b2, y1 * a2 + y2 * b2)


def symbol_transform(angle, mirror):
    t = (1, 0, 0, -1)
    rot = int(round(angle)) % 360
    ccw = (0, 1, -1, 0)
    cw = (0, -1, 1, 0)
    if rot == 90:
        t = _compose(t, ccw)
    elif rot == 180:
        t = _compose(_compose(t, ccw), ccw)
    elif rot == 270:
        t = _compose(t, cw)
    if mirror == 'x':
        t = _compose(t, (1, 0, 0, -1))
    elif mirror == 'y':
        t = _compose(t, (-1, 0, 0, 1))
    return t


def apply_transform(t, px, py):
    return t[0] * px + t[1] * py, t[2] * px + t[3] * py


# --------------------------------------------------------------------------
# Library symbols
# --------------------------------------------------------------------------

class LibSymbol(object):
    def __init__(self, node):
        self.name = node[1]
        pw = child(node, 'power')
        self.power = None
        if pw is not None:
            self.power = 'local' if 'local' in pw[1:] else 'global'
        self.parts = {}  # (unit, body) -> {'pts': [...], 'pins': [...]}
        self._collect(node, (0, 0))
        for sub in children(node, 'symbol'):
            m = re.match(r'.*_(\d+)_(\d+)$', sub[1])
            ub = (int(m.group(1)), int(m.group(2))) if m else (0, 0)
            self._collect(sub, ub)

    def _part(self, ub):
        return self.parts.setdefault(ub, {'pts': [], 'pins': []})

    def _collect(self, node, ub):
        part = self._part(ub)
        pts = part['pts']
        for g in node[1:]:
            if not isinstance(g, list) or not g:
                continue
            h = g[0]
            if h == 'rectangle':
                s, e = child(g, 'start'), child(g, 'end')
                pts.append((float(s[1]), float(s[2])))
                pts.append((float(e[1]), float(e[2])))
            elif h in ('polyline', 'bezier'):
                pts.extend(_pts(g))
            elif h == 'circle':
                c = child(g, 'center')
                r = float(value(g, 'radius', 0))
                cx, cy = float(c[1]), float(c[2])
                pts.extend([(cx - r, cy - r), (cx + r, cy + r)])
            elif h == 'arc':
                for k in ('start', 'mid', 'end'):
                    p = child(g, k)
                    if p is not None:
                        pts.append((float(p[1]), float(p[2])))
            elif h == 'pin':
                x, y, a = _at(g)
                length = float(value(g, 'length', 2.54))
                name_node = child(g, 'name')
                num_node = child(g, 'number')
                part['pins'].append({
                    'type': g[1] if len(g) > 1 else 'passive',
                    'x': x, 'y': y, 'angle': a, 'len': length,
                    'name': name_node[1] if name_node is not None else '',
                    'num': num_node[1] if num_node is not None else '',
                    'hidden': flag(g, 'hide'),
                })

    def items(self, unit, body):
        pts, pins = [], []
        for (u, b), part in self.parts.items():
            if u in (0, unit) and b in (0, body):
                pts.extend(part['pts'])
                pins.extend(part['pins'])
        return pts, pins


# --------------------------------------------------------------------------
# One parsed .kicad_sch file
# --------------------------------------------------------------------------

class SheetFile(object):
    def __init__(self, path):
        self.path = path
        tree = sexpr.parse_file(path)
        self.uuid = value(tree, 'uuid', '')
        paper = child(tree, 'paper')
        self.paper = self._paper(paper)
        self.title_block = {}
        tb = child(tree, 'title_block')
        if tb is not None:
            for c in children(tb):
                if c[0] == 'comment':
                    self.title_block['comment%s' % c[1]] = c[2]
                elif len(c) > 1:
                    self.title_block[c[0]] = c[1]
        self.lib_symbols = {}
        ls = child(tree, 'lib_symbols')
        if ls is not None:
            for s in children(ls, 'symbol'):
                self.lib_symbols[s[1]] = LibSymbol(s)
        self.symbols = []
        self.wires = []
        self.buses = []
        self.bus_entries = []
        self.junctions = []
        self.no_connects = []
        self.labels = []
        self.texts = []
        self.sheets = []
        self.legacy_symbol_instances = {}
        self.sheet_instances = {}
        for n in tree[1:]:
            if not isinstance(n, list) or not n:
                continue
            h = n[0]
            if h == 'symbol':
                self.symbols.append(self._symbol(n))
            elif h == 'wire':
                p = _pts(n)
                if len(p) >= 2:
                    self.wires.append((p[0], p[-1]))
            elif h == 'bus':
                p = _pts(n)
                if len(p) >= 2:
                    self.buses.append((p[0], p[-1]))
            elif h == 'bus_entry':
                x, y, _ = _at(n)
                s = child(n, 'size')
                dx, dy = (float(s[1]), float(s[2])) if s is not None else (2.54, 2.54)
                self.bus_entries.append(((x, y), (x + dx, y + dy)))
            elif h == 'junction':
                x, y, _ = _at(n)
                self.junctions.append((x, y))
            elif h == 'no_connect':
                x, y, _ = _at(n)
                self.no_connects.append((x, y))
            elif h in ('label', 'global_label', 'hierarchical_label'):
                x, y, a = _at(n)
                size = _font_size(n)
                kind = {'label': 'local', 'global_label': 'global',
                        'hierarchical_label': 'hier'}[h]
                self.labels.append({
                    'kind': kind, 'text': n[1], 'x': x, 'y': y, 'angle': a,
                    'size': size[0], 'shape': value(n, 'shape', ''),
                })
            elif h in ('text', 'text_box'):
                # Free text: kept for copying, and as a click target when it links somewhere.
                raw = n[1] if len(n) > 1 and not isinstance(n[1], list) else ''
                if raw.strip() and not _hidden(n):
                    if h == 'text_box':
                        x, y, _ = _at(n)
                        s = child(n, 'size')
                        w, hh = (float(s[1]), float(s[2])) if s is not None else (0, 0)
                        box = [min(x, x + w), min(y, y + hh), max(x, x + w), max(y, y + hh)]
                    else:
                        box = _text_box(n)
                    self.texts.append({'text': display_text(raw), 'url': _text_link(n) or '',
                                       'bbox': [round(v, 4) for v in box]})
            elif h == 'sheet':
                self.sheets.append(self._sheet(n))
            elif h == 'symbol_instances':
                for p in children(n, 'path'):
                    self.legacy_symbol_instances[p[1]] = (
                        value(p, 'reference', ''), int(value(p, 'unit', 1)))
            elif h == 'sheet_instances':
                for p in children(n, 'path'):
                    self.sheet_instances[p[1]] = value(p, 'page', '')

    @staticmethod
    def _paper(node):
        if node is None:
            return PAPER_SIZES['A4']
        if node[1] == 'User':
            w, h = float(node[2]), float(node[3])
        else:
            w, h = PAPER_SIZES.get(node[1], PAPER_SIZES['A4'])
        if 'portrait' in node[2:]:
            w, h = min(w, h), max(w, h)
        return (w, h)

    def _symbol(self, n):
        x, y, a = _at(n)
        mirror = value(n, 'mirror', None)
        props = {}
        for p in children(n, 'property'):
            px, py, pa = _at(p)
            props[p[1]] = {
                'value': p[2] if len(p) > 2 and not isinstance(p[2], list) else '',
                'x': px, 'y': py, 'angle': pa, 'hidden': _hidden(p),
                'size': _font_size(p), 'justify': _justify(p),
            }
        instances = {}
        inst = child(n, 'instances')
        if inst is not None:
            for proj in children(inst, 'project'):
                for p in children(proj, 'path'):
                    instances[p[1]] = (value(p, 'reference', ''),
                                       int(value(p, 'unit', 1)))
        alternates = {}
        for p in children(n, 'pin'):
            alt = value(p, 'alternate', None)
            if alt:
                alternates[p[1]] = alt
        body = value(n, 'body_style', None) or value(n, 'convert', 1)
        return {
            'lib_id': value(n, 'lib_id', ''),
            'lib_name': value(n, 'lib_name', None),
            'x': x, 'y': y, 'angle': a, 'mirror': mirror,
            'unit': int(value(n, 'unit', 1)), 'body': int(body),
            'uuid': value(n, 'uuid', ''),
            'in_bom': value(n, 'in_bom', 'yes') != 'no',
            'on_board': value(n, 'on_board', 'yes') != 'no',
            'dnp': value(n, 'dnp', 'no') == 'yes',
            'props': props, 'instances': instances, 'alternates': alternates,
        }

    def _sheet(self, n):
        x, y, _ = _at(n)
        size = child(n, 'size')
        w, h = float(size[1]), float(size[2])
        props = {p[1]: p[2] for p in children(n, 'property') if len(p) > 2}
        name = props.get('Sheetname', props.get('Sheet name', ''))
        fname = props.get('Sheetfile', props.get('Sheet file', ''))
        pins = []
        for p in children(n, 'pin'):
            px, py, pa = _at(p)
            pins.append({'name': p[1], 'type': p[2] if len(p) > 2 else '',
                         'x': px, 'y': py, 'angle': pa,
                         'size': _font_size(p)[0]})
        pages = {}
        inst = child(n, 'instances')
        if inst is not None:
            for proj in children(inst, 'project'):
                for p in children(proj, 'path'):
                    pages[p[1]] = value(p, 'page', '')
        return {'x': x, 'y': y, 'w': w, 'h': h, 'name': name, 'file': fname,
                'uuid': value(n, 'uuid', ''), 'pins': pins, 'pages': pages}


# --------------------------------------------------------------------------
# Union-find
# --------------------------------------------------------------------------

class DSU(object):
    def __init__(self):
        self.parent = []

    def make(self):
        self.parent.append(len(self.parent))
        return len(self.parent) - 1

    def find(self, a):
        p = self.parent
        root = a
        while p[root] != root:
            root = p[root]
        while p[a] != root:
            p[a], a = root, p[a]
        return root

    def union(self, a, b):
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[rb] = ra


def _on_segment(px, py, a, b, tol=1e-4):
    (x1, y1), (x2, y2) = a, b
    if px < min(x1, x2) - tol or px > max(x1, x2) + tol:
        return False
    if py < min(y1, y2) - tol or py > max(y1, y2) + tol:
        return False
    dx, dy = x2 - x1, y2 - y1
    length = math.hypot(dx, dy)
    if length < tol:
        return False
    return abs((px - x1) * dy - (py - y1) * dx) / length < tol


# --------------------------------------------------------------------------
# The whole schematic hierarchy
# --------------------------------------------------------------------------

class Schematic(object):
    def __init__(self, root_path, netlist=None, logger=None):
        self.root_path = os.path.abspath(root_path)
        self.netlist = netlist or {'nets': [], 'components': {}, 'sheets': []}
        self.log = logger
        self.files = {}
        self.pages = []
        root = self._file(self.root_path)
        self.root_uuid = root.uuid
        root_page = root.sheet_instances.get('/', '1')
        self._add_page(root, [], [], root_page, None, None, '')
        self._order_pages()
        self._build()

    # ---- hierarchy -----------------------------------------------------
    def _file(self, path):
        path = os.path.normpath(path)
        if path not in self.files:
            self.files[path] = SheetFile(path)
        return self.files[path]

    def _add_page(self, sf, uuids, names, page_no, parent, sheet, name):
        idx = len(self.pages)
        page = {
            'idx': idx, 'file': sf, 'uuids': uuids, 'names': names,
            'page_no': page_no or str(idx + 1), 'parent': parent,
            'sheet': sheet, 'name': name or os.path.splitext(
                os.path.basename(sf.path))[0],
        }
        page['key'] = '/' + ''.join(u + '/' for u in uuids)
        page['sym_path'] = '/' + '/'.join([self.root_uuid] + uuids)
        page['human'] = '/' + ''.join(n + '/' for n in names)
        self.pages.append(page)
        for sh in sf.sheets:
            child_path = os.path.join(os.path.dirname(sf.path), sh['file'])
            if not os.path.isfile(child_path):
                if self.log:
                    self.log.warn('Missing sub-sheet file %s' % child_path)
                continue
            if len(uuids) > 32:
                continue
            cf = self._file(child_path)
            child_no = sh['pages'].get(page['sym_path'], '')
            if not child_no:
                child_no = self.files[os.path.normpath(self.root_path)] \
                    .sheet_instances.get(
                        '/' + '/'.join(uuids + [sh['uuid']]), '')
            self._add_page(cf, uuids + [sh['uuid']], names + [sh['name']],
                           child_no, idx, sh, sh['name'])
        return idx

    def _order_pages(self):
        """Order pages the way KiCad does when plotting (by page number)."""
        def natural(s):
            return [int(t) if t.isdigit() else t.lower()
                    for t in re.split(r'(\d+)', s or '')]
        nl_sheets = self.netlist.get('sheets') or []
        if nl_sheets:
            order = {s['tstamps']: i for i, s in enumerate(nl_sheets)}
            self.pages.sort(key=lambda p: (order.get(p['key'], 1e9),
                                           natural(p['page_no'])))
        else:
            root = self.pages[0]
            rest = sorted(self.pages[1:],
                          key=lambda p: (natural(p['page_no']), p['human']))
            self.pages = [root] + rest
        remap = {p['idx']: i for i, p in enumerate(self.pages)}
        for i, p in enumerate(self.pages):
            p['idx'] = i
            if p['parent'] is not None:
                p['parent'] = remap[p['parent']]

    # ---- per-page geometry & connectivity -------------------------------
    def _instance(self, sym, page):
        inst = sym['instances'].get(page['sym_path'])
        if inst is None:
            legacy = self.files[os.path.normpath(self.root_path)] \
                .legacy_symbol_instances
            inst = legacy.get('/' + '/'.join(page['uuids'] + [sym['uuid']]))
        if inst is None and sym['instances']:
            inst = next(iter(sym['instances'].values()))
        if inst is None:
            ref = sym['props'].get('Reference', {}).get('value', '?')
            inst = (ref, sym['unit'])
        return inst

    def _field_box(self, sym, t, prop):
        sw, sh = prop['size']
        text = prop['value']
        w = text_width(text, sw)
        h = sh * 1.25
        hj, vj = prop['justify']
        x0 = {'left': 0, 'center': -w / 2, 'right': -w}[hj]
        y0 = {'top': 0, 'center': -h / 2, 'bottom': -h}[vj]
        corners = [(x0, y0), (x0 + w, y0 + h)]
        if int(round(prop['angle'])) % 180 == 90:
            corners = [(cy, -cx) for cx, cy in corners]
        out = []
        for rx, ry in corners:
            ox = t[0] * rx + t[1] * ry
            oy = -(t[2] * rx + t[3] * ry)
            out.append((prop['x'] + ox, prop['y'] + oy))
        xs = [p[0] for p in out]
        ys = [p[1] for p in out]
        return [min(xs), min(ys), max(xs), max(ys)]

    @staticmethod
    def _label_box(lb):
        size = lb['size']
        w = text_width(lb['text'], size)
        if lb['kind'] == 'local':
            ext, h0, h1 = w + size * 0.3, -size * 1.4, size * 0.15
        else:
            ext, h0, h1 = w + size * 2.2, -size * 0.9, size * 0.9
        a = int(round(lb['angle'])) % 360
        x, y = lb['x'], lb['y']
        if a == 0:
            return [x, y + h0, x + ext, y + h1]
        if a == 180:
            return [x - ext, y + h0, x, y + h1]
        if a == 90:
            return [x + h0, y - ext, x + h1, y]
        return [x + h0, y, x + h1, y + ext]

    def _build(self):
        dsu = DSU()
        self.dsu = dsu
        global_names = {}      # name -> node
        pin_net = {}
        for net in self.netlist.get('nets', []):
            for node in net['nodes']:
                pin_net[(node['ref'], node['pin'])] = net['name']
        self.pin_net = pin_net
        node_name_hint = {}    # node -> (priority, name)

        def hint(node, prio, name):
            cur = node_name_hint.get(node)
            if cur is None or prio < cur[0]:
                node_name_hint[node] = (prio, name)

        def global_node(name):
            if name not in global_names:
                global_names[name] = dsu.make()
            return global_names[name]

        sheet_pin_nodes = {}   # (page idx, sheet uuid, pin name) -> node
        hier_nodes = []        # (page idx, name, node)

        for page in self.pages:
            sf = page['file']
            pidx = page['idx']
            point_map = {}
            seg_items = []    # (a, b, node)

            def add_point(x, y, node):
                point_map.setdefault(_key(x, y), []).append(node)

            # wires (and bus entries, which behave like short wires)
            wires = []
            for a, b in sf.wires:
                n = dsu.make()
                wires.append({'a': a, 'b': b, 'node': n})
                seg_items.append((a, b, n))
                add_point(a[0], a[1], n)
                add_point(b[0], b[1], n)
            for a, b in sf.bus_entries:
                n = dsu.make()
                wires.append({'a': a, 'b': b, 'node': n, 'entry': True})
                add_point(a[0], a[1], n)
                add_point(b[0], b[1], n)
            page['wires'] = wires
            page['buses'] = [{'a': a, 'b': b} for a, b in sf.buses]

            point_items = []  # (x, y, node) which may sit on a wire interior

            junctions = []
            for x, y in sf.junctions:
                n = dsu.make()
                junctions.append({'x': x, 'y': y, 'node': n})
                add_point(x, y, n)
                point_items.append((x, y, n))
            page['junctions'] = junctions
            page['no_connects'] = [{'x': x, 'y': y} for x, y in sf.no_connects]

            # labels
            labels = []
            local_names = {}
            for lb in sf.labels:
                n = dsu.make()
                item = dict(lb)
                item['node'] = n
                item['bbox'] = self._label_box(lb)
                labels.append(item)
                add_point(lb['x'], lb['y'], n)
                point_items.append((lb['x'], lb['y'], n))
                if lb['kind'] == 'local':
                    if lb['text'] in local_names:
                        dsu.union(local_names[lb['text']], n)
                    else:
                        local_names[lb['text']] = n
                    hint(n, 3, page['human'] + lb['text'])
                elif lb['kind'] == 'global':
                    dsu.union(global_node(lb['text']), n)
                    hint(n, 2, lb['text'])
                else:
                    hier_nodes.append((pidx, lb['text'], n))
                    hint(n, 4, page['human'] + lb['text'])
            page['labels'] = labels

            # sheet symbols
            sheets = []
            for sh in sf.sheets:
                pins = []
                for sp in sh['pins']:
                    n = dsu.make()
                    sheet_pin_nodes[(pidx, sh['uuid'], sp['name'])] = n
                    add_point(sp['x'], sp['y'], n)
                    point_items.append((sp['x'], sp['y'], n))
                    item = dict(sp)
                    item['node'] = n
                    pins.append(item)
                sheets.append({'x': sh['x'], 'y': sh['y'], 'w': sh['w'],
                               'h': sh['h'], 'name': sh['name'],
                               'file': sh['file'], 'uuid': sh['uuid'],
                               'pins': pins, 'target': None})
            page['sheets'] = sheets

            # symbols
            symbols = []
            for sym in sf.symbols:
                lib = sf.lib_symbols.get(sym['lib_name'] or sym['lib_id']) or \
                    sf.lib_symbols.get(sym['lib_id'])
                ref, unit = self._instance(sym, page)
                t = symbol_transform(sym['angle'], sym['mirror'])
                gfx_pts, lib_pins = ([], []) if lib is None else \
                    lib.items(unit, sym['body'])
                xs, ys = [], []
                for px, py in gfx_pts:
                    dx, dy = apply_transform(t, px, py)
                    xs.append(sym['x'] + dx)
                    ys.append(sym['y'] + dy)
                pins = []
                is_power = lib is not None and lib.power is not None
                value_text = sym['props'].get('Value', {}).get('value', '')
                for lp in lib_pins:
                    dx, dy = apply_transform(t, lp['x'], lp['y'])
                    px, py = sym['x'] + dx, sym['y'] + dy
                    ang = math.radians(lp['angle'])
                    ex, ey = lp['x'] + math.cos(ang) * lp['len'], \
                        lp['y'] + math.sin(ang) * lp['len']
                    edx, edy = apply_transform(t, ex, ey)
                    qx, qy = sym['x'] + edx, sym['y'] + edy
                    xs.extend([px, qx])
                    ys.extend([py, qy])
                    n = dsu.make()
                    add_point(px, py, n)
                    point_items.append((px, py, n))
                    name = sym['alternates'].get(lp['num'], lp['name'])
                    pin = {'num': lp['num'], 'name': name, 'type': lp['type'],
                           'x': px, 'y': py, 'x2': qx, 'y2': qy,
                           'hidden': lp['hidden'], 'node': n}
                    pins.append(pin)
                    if is_power:
                        if lib.power == 'local':
                            key = ('local_power', pidx, value_text)
                            if key not in local_names:
                                local_names[key] = n
                            dsu.union(local_names[key], n)
                        else:
                            dsu.union(global_node(value_text), n)
                        hint(n, 1, value_text)
                    else:
                        nn = pin_net.get((ref, lp['num']))
                        if nn:
                            hint(n, 0, nn)
                        elif lp['hidden'] and lp['type'] == 'power_in':
                            dsu.union(global_node(lp['name']), n)
                            hint(n, 1, lp['name'])
                if not xs:
                    xs, ys = [sym['x'] - 1, sym['x'] + 1], [sym['y'] - 1, sym['y'] + 1]
                bbox = [min(xs), min(ys), max(xs), max(ys)]
                fields = []
                field_text = []
                for fname, prop in sym['props'].items():
                    if prop['hidden'] or not prop['value']:
                        continue
                    fields.append(self._field_box(sym, t, prop))
                    # what the field shows: the instance's reference and value
                    # rather than the symbol's stored defaults
                    field_text.append(ref if fname == 'Reference' else value_text if fname == 'Value'
                                      else display_text(prop['value']))
                symbols.append({
                    'ref': ref, 'unit': unit, 'lib_id': sym['lib_id'],
                    'power': is_power, 'value': value_text,
                    'bbox': bbox, 'fields': fields, 'field_text': field_text, 'pins': pins,
                    'uuid': sym['uuid'], 'dnp': sym['dnp'],
                    'in_bom': sym['in_bom'], 'on_board': sym['on_board'],
                    'props': {k: v['value'] for k, v in sym['props'].items()},
                    'multi_unit': lib is not None and len(
                        {u for (u, b) in lib.parts if u > 0}) > 1,
                })
            page['symbols'] = symbols

            # same-point connections
            for nodes in point_map.values():
                for n in nodes[1:]:
                    dsu.union(nodes[0], n)

            # points sitting on wire interiors (labels, pins, junctions...)
            horiz, vert, diag = {}, {}, []
            for a, b, n in seg_items:
                if abs(a[1] - b[1]) < 1e-6:
                    horiz.setdefault(_key(0, a[1])[1], []).append((a, b, n))
                elif abs(a[0] - b[0]) < 1e-6:
                    vert.setdefault(_key(a[0], 0)[0], []).append((a, b, n))
                else:
                    diag.append((a, b, n))
            for x, y, n in point_items:
                kx, ky = _key(x, y)
                cands = horiz.get(ky, []) + vert.get(kx, []) + diag
                for a, b, wn in cands:
                    if _on_segment(x, y, a, b):
                        dsu.union(wn, n)

        # hierarchical labels <-> sheet pins of the parent
        for pidx, name, n in hier_nodes:
            page = self.pages[pidx]
            if page['parent'] is None:
                continue
            sp = sheet_pin_nodes.get((page['parent'], page['uuids'][-1], name))
            if sp is not None:
                dsu.union(sp, n)

        # link sheet symbols to their target page
        by_key = {p['key']: p['idx'] for p in self.pages}
        for page in self.pages:
            for sh in page['sheets']:
                key = page['key'] + sh['uuid'] + '/'
                sh['target'] = by_key.get(key)

        # name every connected group
        votes = {}
        for node, (prio, name) in node_name_hint.items():
            root = dsu.find(node)
            cur = votes.get(root)
            if cur is None or prio < cur[0]:
                votes[root] = (prio, name)
        self.group_name = {r: v[1] for r, v in votes.items()}

        # resolve per-item net names
        def net_of(node):
            return self.group_name.get(dsu.find(node))

        for page in self.pages:
            for w in page['wires']:
                w['net'] = net_of(w['node'])
            for j in page['junctions']:
                j['net'] = net_of(j['node'])
            for lb in page['labels']:
                lb['net'] = net_of(lb['node'])
            for sh in page['sheets']:
                for sp in sh['pins']:
                    sp['net'] = net_of(sp['node'])
            for sym in page['symbols']:
                for pin in sym['pins']:
                    direct = None if sym['power'] else \
                        pin_net.get((sym['ref'], pin['num']))
                    pin['net'] = direct or net_of(pin['node'])

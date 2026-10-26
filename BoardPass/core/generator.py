"""Builds a BoardPass: the single HTML file with the design's linked views."""

import base64
import gzip
import io
import json
import logging
import os
import re
import shutil
import sys
import tempfile
import time
import traceback
from datetime import datetime

from . import board_info
from .config import LOG_FILE, Config
from .kicad_cli import KiCadCli
from .netlist import parse_netlist
from .schematic import Schematic, text_width

WEB_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'web')
JS_FILES = ['util.js', 'app.js', 'panels.js', 'sch.js', 'pcb.js', 'view3d.js', 'main.js']


class Logger(object):
    """Progress for the user, plus a full log of the latest export in LOG_FILE.

    The log file is what a bug report needs: versions, settings, every step,
    kicad-cli commands and output, warnings and the traceback of a failure.
    """

    def __init__(self, cli=False, progress=None, path=LOG_FILE):
        self.cli = cli
        self.progress = progress
        self.warnings = []
        self.path = None
        self._file = None
        self.logger = logging.getLogger('BoardPass')
        if not self.logger.handlers:
            self.logger.setLevel(logging.INFO)
            h = logging.StreamHandler(sys.stdout)
            h.setFormatter(logging.Formatter('%(asctime)s %(levelname)s %(message)s'))
            self.logger.addHandler(h)
        if path:
            try:
                self._file = io.open(path, 'w', encoding='utf-8', newline='\n')
                self.path = path
            except (IOError, OSError):
                pass      # logging must never stop an export

    def _write(self, level, text):
        if self._file:
            try:
                stamp = datetime.now().strftime('%H:%M:%S.%f')[:-3]
                for line in text.splitlines() or ['']:
                    self._file.write('%s %-5s %s\n' % (stamp, level, line))
                self._file.flush()
            except (IOError, OSError, ValueError):
                pass

    def debug(self, msg, *args):
        """Detail for the log file only."""
        self._write('DEBUG', msg % args if args else msg)

    def info(self, msg, *args):
        text = msg % args if args else msg
        self._write('INFO', text)
        if self.cli:
            self.logger.info(text)
        if self.progress:
            self.progress(text)

    def warn(self, msg):
        self.warnings.append(msg)
        self._write('WARN', msg)
        if self.cli:
            self.logger.warning(msg)

    def error(self, msg):
        """Log file only: the caller shows the error to the user."""
        self._write('ERROR', msg)

    def close(self):
        if self._file:
            try:
                self._file.close()
            except (IOError, OSError):
                pass
            self._file = None


def _log_environment(log, pcb_path, config):
    import platform
    from .. import version as _v
    log.info('BoardPass %s', _v.VERSION)
    try:
        import pcbnew
        kicad = pcbnew.FullVersion() if hasattr(pcbnew, 'FullVersion') else pcbnew.Version()
    except Exception as e:
        kicad = 'unknown (%s)' % e
    log.debug('KiCad %s', kicad)
    log.debug('Python %s', sys.version.replace('\n', ' '))
    log.debug('OS %s', platform.platform())
    log.debug('Board %s', pcb_path)
    settings = config.as_dict()
    if settings.get('logo'):
        settings['logo'] = '(set)'
    log.debug('Settings %s', json.dumps(settings, sort_keys=True))


def _read_web(name):
    with io.open(os.path.join(WEB_DIR, name), 'r', encoding='utf-8-sig') as f:
        return f.read()


def _blob(data):
    if isinstance(data, str):
        data = data.encode('utf-8')
    return base64.b64encode(gzip.compress(data, 6)).decode('ascii')


_LOGO_TYPES = {'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
               '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml'}
LOGO_MAX_BYTES = 512 * 1024


def _logo_data_url(path, log):
    if not path:
        return None
    mime = _LOGO_TYPES.get(os.path.splitext(path)[1].lower())
    if not mime or not os.path.isfile(path):
        log.warn('Logo image not found or not a supported type: %s' % path)
        return None
    if os.path.getsize(path) > LOGO_MAX_BYTES:
        log.warn('Logo image is larger than %d KB; it was left out.' % (LOGO_MAX_BYTES // 1024))
        return None
    with open(path, 'rb') as f:
        return 'data:%s;base64,%s' % (mime, base64.b64encode(f.read()).decode('ascii'))


_SETTINGS_RE = re.compile(r'<script type="application/json" id="bp-settings">(.*?)</script>', re.S)


def read_viewer_settings(html_path):
    """View defaults embedded in an existing viewer file, or None."""
    try:
        with io.open(html_path, 'r', encoding='utf-8') as f:
            head = f.read(4 * 1024 * 1024)
    except (IOError, OSError):
        return None
    m = _SETTINGS_RE.search(head)
    if not m:
        return None
    try:
        data = json.loads(m.group(1))
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def viewer_settings(config, board, extractor):
    s = {
        'view': config.default_view, 'units': config.units, 'side': config.pcb_side,
        'layerPreset': config.layer_preset, 'zoneOpacity': config.zone_opacity,
        'xray': bool(config.xray), 'dnpMark': bool(config.mark_dnp),
    }
    if config.layer_preset == 'kicad':
        enabled = set(board.GetEnabledLayers().Seq())
        s['layers'] = [extractor.layer_key(l) for l in board.GetVisibleLayers().Seq()
                       if l in enabled]
    return s


def _round(o, nd=4):
    if isinstance(o, float):
        return round(o, nd)
    if isinstance(o, dict):
        return {k: _round(v, nd) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_round(v, nd) for v in o]
    return o


_NUM_RE = re.compile(r'(\d\.\d{2})\d+')
_TAG_RE = re.compile(r'<(/?)([A-Za-z][\w:.-]*)((?:[^>"\']|"[^"]*"|\'[^\']*\')*)>')
_PLAIN_PATH_RE = re.compile(r'\s*d="([^"]*)"\s*/\s*$')
_FILL_RE = re.compile(r'\bfill\s*(?::|=\s*["\'])\s*([^;"\']+)')
_WS_RE = re.compile(r'\s+')
# Longest path data one merged path may carry (a few hundred segments), so a
# merged path stays local enough for the browser to skip it when off screen.
_MERGE_LIMIT = 8192


def compact_svg(text):
    """Merge each run of sibling stroke-only <path> elements into one path.

    kicad-cli plots every stroke of every letter as its own two-point <path>,
    so one sheet is tens of thousands of elements, which browsers are slow to
    draw, restyle and hit-test. Sibling paths that carry nothing but `d` share
    one style; when that style has no fill, drawing them as subpaths of a
    single path gives the same picture with a fraction of the elements.
    """
    out = []
    stack = []          # for each open element: does it paint without a fill?
    run = []            # path data of the run being collected
    size = 0
    pos = 0

    def flush():
        if run:
            out.append('<path d="%s"/>' % ' '.join(run))
            del run[:]

    for m in _TAG_RE.finditer(text):
        between = text[pos:m.start()]
        closing, name, rest = m.groups()
        no_fill = stack[-1] if stack else False
        if name == 'path' and not closing and no_fill and not between.strip():
            plain = _PLAIN_PATH_RE.match(rest)
            if plain:
                d = _WS_RE.sub(' ', plain.group(1)).strip()
                if size + len(d) > _MERGE_LIMIT:
                    flush()
                    size = 0
                run.append(d)
                size += len(d)
                pos = m.end()
                continue
        flush()
        size = 0
        out.append(between)
        out.append(m.group(0))
        pos = m.end()
        if closing:
            if stack:
                stack.pop()
        elif not rest.rstrip().endswith('/'):
            fill = _FILL_RE.search(rest)
            stack.append(fill.group(1).strip() == 'none' if fill else no_fill)
    flush()
    out.append(text[pos:])
    return ''.join(out)


def prepare_svg(text):
    start = text.find('<svg')
    text = text[start:]
    end = text.find('>')
    tag = re.sub(r'\s(width|height)="[^"]*"', '', text[:end])
    text = tag + text[end:]
    vb = re.search(r'viewBox="([^"]+)"', tag)
    box = [float(v) for v in vb.group(1).split()] if vb else [0, 0, 297, 210]
    text = _NUM_RE.sub(r'\1', text)
    return compact_svg(text), box


def process_name(fmt, pcb_path, meta):
    name = fmt.replace('%f', os.path.splitext(os.path.basename(pcb_path))[0])
    name = name.replace('%p', meta.get('title', '')).replace('%r', meta.get('revision', ''))
    now = datetime.now()
    name = name.replace('%D', now.strftime('%Y-%m-%d')).replace('%T', now.strftime('%H-%M-%S'))
    name = re.sub(r'[?%*:|"<>/\\]', '_', name)
    return name + '.html'


def find_schematic(pcb_path):
    base = os.path.splitext(pcb_path)[0]
    sch = base + '.kicad_sch'
    if os.path.isfile(sch):
        return sch
    pro = base + '.kicad_pro'
    if os.path.isfile(pro):
        cands = [f for f in os.listdir(os.path.dirname(pro)) if f.endswith('.kicad_sch')]
        if len(cands) == 1:
            return os.path.join(os.path.dirname(pro), cands[0])
    return None


# --------------------------------------------------------------------------
# Model assembly
# --------------------------------------------------------------------------

class ModelBuilder(object):
    def __init__(self, pcb, sch, netlist, log):
        self.pcb = pcb
        self.sch = sch
        self.netlist = netlist
        self.log = log
        self.nets = list(pcb['nets']) if pcb else ['']
        self.net_idx = {n: i for i, n in enumerate(self.nets)}

    def net(self, name):
        if not name:
            return 0
        if name not in self.net_idx:
            self.net_idx[name] = len(self.nets)
            self.nets.append(name)
        return self.net_idx[name]

    def build_pages(self, svg_boxes):
        pages = []
        if not self.sch:
            return pages
        for page in self.sch.pages:
            box = svg_boxes.get(page['idx']) or [0, 0, page['file'].paper[0], page['file'].paper[1]]
            symbols = []
            for sym in page['symbols']:
                pins = [[p['num'], p['name'], p['type'],
                         p['x'], p['y'], p['x2'], p['y2'],
                         self.net(p['net']), 1 if p['hidden'] else 0]
                        for p in sym['pins']]
                symbols.append({
                    'ref': sym['ref'], 'unit': sym['unit'], 'value': sym['value'],
                    'lib': sym['lib_id'], 'power': 1 if sym['power'] else 0,
                    'bbox': sym['bbox'], 'fields': sym['fields'], 'ftext': sym['field_text'], 'pins': pins,
                    'dnp': 1 if sym['dnp'] else 0, 'mu': 1 if sym['multi_unit'] else 0,
                })
            wires = [[w['a'][0], w['a'][1], w['b'][0], w['b'][1], self.net(w['net'])]
                     for w in page['wires']]
            buses = [[b['a'][0], b['a'][1], b['b'][0], b['b'][1]] for b in page['buses']]
            junctions = [[j['x'], j['y'], self.net(j['net'])] for j in page['junctions']]
            labels = [{'t': lb['text'], 'k': lb['kind'], 'x': lb['x'], 'y': lb['y'],
                       'a': lb['angle'], 'bbox': lb['bbox'], 'n': self.net(lb['net'])}
                      for lb in page['labels']]
            sheets = []
            for sh in page['sheets']:
                spins = []
                for sp in sh['pins']:
                    spins.append({'name': sp['name'], 'x': sp['x'], 'y': sp['y'],
                                  'n': self.net(sp['net']),
                                  'bbox': self._sheet_pin_box(sh, sp)})
                sheets.append({'name': sh['name'], 'file': sh['file'],
                               'bbox': [sh['x'], sh['y'], sh['x'] + sh['w'], sh['y'] + sh['h']],
                               'target': sh['target'], 'pins': spins})
            tb = dict(page['file'].title_block)
            pages.append({
                'name': page['name'], 'path': page['human'],
                'file': os.path.basename(page['file'].path),
                'page_no': page['page_no'], 'parent': page['parent'],
                'box': box, 'symbols': symbols, 'wires': wires, 'buses': buses,
                'junctions': junctions, 'labels': labels, 'sheets': sheets,
                'nc': [[n['x'], n['y']] for n in page['no_connects']],
                # [text, x0, y0, x1, y1, link or ''] for free text. Text placed
                # off the page isn't drawn, so it mustn't be clickable or copyable.
                'texts': [[tx['text']] + tx['bbox'] + [tx['url']] for tx in page['file'].texts
                          if tx['bbox'][2] > box[0] and tx['bbox'][0] < box[0] + box[2]
                          and tx['bbox'][3] > box[1] and tx['bbox'][1] < box[1] + box[3]],
                'title_block': tb,
            })
        return pages

    @staticmethod
    def _sheet_pin_box(sh, sp):
        size = sp.get('size', 1.27)
        w = text_width(sp['name'], size) + size * 1.5
        h = size * 0.9
        x, y = sp['x'], sp['y']
        a = int(round(sp['angle'])) % 360
        if a == 180:      # left edge, text runs right (into the sheet)
            return [x - size, y - h, x + w, y + h]
        if a == 0:        # right edge
            return [x - w, y - h, x + size, y + h]
        if a == 90:       # top edge
            return [x - h, y - size, x + h, y + w]
        return [x - h, y - w, x + h, y + size]

    def build(self, svg_boxes, meta):
        pages = self.build_pages(svg_boxes)
        pcb = self.pcb
        nl = self.netlist or {'components': {}, 'nets': []}

        # ---- components ----
        comps = {}

        def comp(ref):
            if ref not in comps:
                comps[ref] = {'ref': ref, 'value': '', 'footprint': '', 'datasheet': '',
                              'description': '', 'lib': '', 'fields': {}, 'units': [],
                              'pages': [], 'fp': -1, 'pins': {}, 'dnp': 0}
            return comps[ref]

        for pi, page in enumerate(pages):
            for si, sym in enumerate(page['symbols']):
                if sym['power'] or sym['ref'].startswith('#'):
                    continue
                c = comp(sym['ref'])
                c['units'].append([pi, si])
                if pi not in c['pages']:
                    c['pages'].append(pi)
                c['value'] = c['value'] or sym['value']
                c['lib'] = c['lib'] or sym['lib']
                c['dnp'] = c['dnp'] or sym['dnp']
                for p in sym['pins']:
                    entry = c['pins'].setdefault(p[0], [p[0], p[1], p[2], p[7]])
                    if not entry[3] and p[7]:
                        entry[3] = p[7]
        for ref, nc in nl.get('components', {}).items():
            c = comp(ref)
            for k in ('value', 'footprint', 'datasheet', 'description', 'lib'):
                if nc.get(k):
                    c[k] = nc[k]
            c['fields'] = {k: v for k, v in nc.get('fields', {}).items()
                           if k not in ('Footprint', 'Datasheet', 'Description', 'Value', 'Reference')}
            if nc.get('props', {}).get('dnp') is not None:
                c['dnp'] = 1
        net_nodes = {}
        for net in nl.get('nets', []):
            ni = self.net(net['name'])
            nodes = net_nodes.setdefault(ni, [])
            for nd in net['nodes']:
                nodes.append([nd['ref'], nd['pin']])
                c = comp(nd['ref'])
                entry = c['pins'].setdefault(nd['pin'], [nd['pin'], nd['func'], nd['type'], ni])
                entry[3] = ni
                if not entry[1]:
                    entry[1] = nd['func']
        if pcb:
            for fi, fp in enumerate(pcb['footprints']):
                c = comp(fp['ref'])
                c['fp'] = fi
                if not c['value']:
                    c['value'] = fp['val']
                if not c['footprint']:
                    c['footprint'] = fp['fpid']
                if not c['fields']:
                    c['fields'] = {k: v for k, v in fp['fields'].items()
                                   if k not in ('Reference', 'Value', 'Footprint', 'Datasheet', 'Description')}
                c['dnp'] = c['dnp'] or (1 if fp['dnp'] else 0)
                for pid in fp['pads']:
                    pad = pcb['pads'][pid]
                    if not pad['num']:
                        continue
                    entry = c['pins'].setdefault(pad['num'], [pad['num'], pad.get('func', ''),
                                                              pad.get('ptype', ''), pad['net']])
                    if not entry[3]:
                        entry[3] = pad['net']
                    if pad['net'] and ni_missing(net_nodes, pad['net'], fp['ref'], pad['num']):
                        net_nodes.setdefault(pad['net'], []).append([fp['ref'], pad['num']])

        def natural(s):
            return [int(t) if t.isdigit() else t.lower() for t in re.split(r'(\d+)', s)]
        for c in comps.values():
            c['pins'] = sorted(c['pins'].values(), key=lambda p: natural(p[0]))

        # ---- nets ----
        net_pages = {}
        for pi, page in enumerate(pages):
            used = set()
            for w in page['wires']:
                used.add(w[4])
            for lb in page['labels']:
                used.add(lb['n'])
            for j in page['junctions']:
                used.add(j[2])
            for sym in page['symbols']:
                for p in sym['pins']:
                    used.add(p[7])
            for sh in page['sheets']:
                for sp in sh['pins']:
                    used.add(sp['n'])
            for n in used:
                if n:
                    net_pages.setdefault(n, []).append(pi)
        classes = {}
        for net in nl.get('nets', []):
            if net.get('class'):
                classes[net['name']] = net['class']
        if pcb:
            for k, v in pcb.get('netclasses', {}).items():
                classes.setdefault(k, v)
        stats = pcb['net_stats'] if pcb else {}
        netinfo = []
        for i, name in enumerate(self.nets):
            st = stats.get(str(i), {}) if pcb and i < len(pcb['nets']) else {}
            netinfo.append({
                'cls': classes.get(name, ''),
                'nodes': net_nodes.get(i, []),
                'pages': net_pages.get(i, []),
                'layers': st.get('layers', []),
                'len': st.get('len', 0), 'vias': st.get('vias', 0),
                'tracks': st.get('tracks', 0),
            })

        model = {
            'meta': meta,
            'nets': self.nets,
            'netinfo': netinfo,
            'comps': comps,
            'pages': pages,
            'pcb': pcb,
        }
        if pcb:
            pcb.pop('net_stats', None)
            pcb.pop('netclasses', None)
        return model


def ni_missing(net_nodes, ni, ref, pin):
    for r, p in net_nodes.get(ni, []):
        if r == ref and p == pin:
            return False
    return True


# --------------------------------------------------------------------------
# Main entry point
# --------------------------------------------------------------------------

def generate(pcb_path, board=None, config=None, logger=None):
    """Write the BoardPass for `pcb_path` and return its path. The run is logged
    to `logger.path` (LOG_FILE by default), including the traceback of a failure."""
    pcb_path = os.path.abspath(pcb_path)
    config = config or Config(project=pcb_path)
    log = logger or Logger(cli=True)
    try:
        _log_environment(log, pcb_path, config)
        return _generate(pcb_path, board, config, log)
    except Exception:
        log.error('Export failed:\n' + traceback.format_exc())
        raise
    finally:
        log.close()


def _generate(pcb_path, board, config, log):
    t0 = time.time()
    project_dir = os.path.dirname(pcb_path)
    sch_path = find_schematic(pcb_path) if config.include_schematic else None
    import pcbnew
    if board is None:
        board = pcbnew.LoadBoard(pcb_path)
        if board is None:
            raise RuntimeError('KiCad could not read %s. Open it in the PCB editor to see why.' % pcb_path)
    # Settle the variant once, so every export below uses the same one. Like
    # kicad-cli, use the name even when the board's variant list lacks it: parts
    # can carry settings for it, and parts without any use the default.
    variant = config.variant or ''
    if variant and not hasattr(board, 'HasVariant'):
        log.warn('Design variants need KiCad 10. Exporting the default design.')
        variant = ''
    elif variant and not board.HasVariant(variant):
        log.warn('Design variant "%s" is not in this board\'s variant list. Parts with no '
                 'settings for it use the default.' % variant)
    tmp = tempfile.mkdtemp(prefix='kicad_viewer_')
    try:
        cli = KiCadCli(logger=log)
        log.info('Using kicad-cli at %s', cli.path)

        # ---- schematic ----
        netlist = None
        sch = None
        svg_texts = {}
        svg_boxes = {}
        if sch_path:
            log.info('Exporting netlist')
            netlist = parse_netlist(cli.export_netlist(sch_path, os.path.join(tmp, 'net.xml'),
                                                       variant=variant))
            log.info('Parsing schematic hierarchy')
            sch = Schematic(sch_path, netlist, log)
            log.info('Plotting %d schematic page(s)', len(sch.pages))
            files = cli.export_sch_svgs(sch_path, os.path.join(tmp, 'svg'), variant=variant)
            if len(files) != len(sch.pages):
                log.warn('Plotted %d SVG pages but found %d schematic pages; '
                         'page mapping may be off.' % (len(files), len(sch.pages)))
            for i, f in enumerate(files[:len(sch.pages)]):
                with io.open(f, 'r', encoding='utf-8') as fh:
                    svg_texts[i], svg_boxes[i] = prepare_svg(fh.read())
        elif config.include_schematic:
            log.warn('No schematic found next to %s' % pcb_path)

        # ---- board ----
        log.info('Extracting board data')
        from .pcb import BoardExtractor, board_metadata
        extractor = BoardExtractor(board, log, variant=variant)
        pcb = extractor.extract()
        meta = board_metadata(board, pcb_path)
        if sch and not meta.get('revision'):
            tb = sch.pages[0]['file'].title_block
            meta['revision'] = tb.get('rev', '')
        meta['generated'] = datetime.now().strftime('%Y-%m-%d %H:%M')
        meta['kicad'] = pcbnew.Version() if hasattr(pcbnew, 'Version') else ''
        meta['default_view'] = config.default_view
        meta['variant'] = extractor.variant
        if config.title:
            meta['title'] = config.title
        if config.company:
            meta['company'] = config.company
        logo = _logo_data_url(config.logo, log)
        if logo:
            meta['logo'] = logo
        from .. import version as _v
        meta['viewer_version'] = _v.VERSION

        # ---- 3D ----
        glb = None
        if config.include_3d:
            log.info('Exporting 3D models (GLB)')
            try:
                skipped = set()
                if config.exclude_3d or config.max_model_mb:
                    sizes = board_info.model_sizes(board, project_dir, cli.env)
                    skipped = board_info.excluded_refs(sizes, config.exclude_3d, config.max_model_mb)
                    if skipped:
                        log.info('Leaving %d part(s) out of 3D: %s', len(skipped),
                                 ', '.join(sorted(skipped)[:20]))
                        meta['skipped_models'] = sorted(skipped)
                glb_pcb, swapped = board_info.board_for_3d(pcb_path, cli.env, os.path.join(tmp, 'pcb'),
                                                           exclude=skipped)
                if swapped:
                    log.info('Using STEP files for %d VRML model(s) that are not installed', swapped)
                glb_path, missing = cli.export_glb(glb_pcb or pcb_path, os.path.join(tmp, 'board.glb'),
                                                   config.include_dnp_3d, variant=variant)
                with open(glb_path, 'rb') as fh:
                    glb = fh.read()
                if missing:
                    log.warn('%d 3D model file(s) not found, e.g. %s' % (len(missing), missing[0]))
                meta['missing_models'] = missing[:50]
            except Exception as e:
                log.warn('3D export failed: %s' % e)

        log.info('Building data model')
        model = ModelBuilder(pcb, sch, netlist, log).build(svg_boxes, meta)
        hidden = set(config.hidden_fields or [])
        if hidden:
            for c in model['comps'].values():
                c['fields'] = {k: v for k, v in c['fields'].items() if k not in hidden}
            for fp in pcb['footprints']:
                fp['fields'] = {k: v for k, v in fp['fields'].items() if k not in hidden}
        model = _round(model)

        out_dir = config.resolved_output_dir(project_dir)
        out_file = os.path.join(out_dir, process_name(config.name_format, pcb_path, meta))
        settings = None
        if config.keep_viewer_defaults:
            settings = read_viewer_settings(out_file)
            if settings and settings.get('fromViewer'):
                log.info('Keeping the view defaults saved from the existing viewer')
            else:
                settings = None
        if settings is None:
            settings = viewer_settings(config, board, extractor)

        # ---- HTML ----
        log.info('Packing HTML')
        stats = {}
        blobs = ['<script type="application/json" id="bp-settings">%s</script>'
                 % json.dumps(settings, separators=(',', ':')).replace('<', '\\u003c')]
        blobs.append('<script type="application/octet-stream" id="blob-model">%s</script>'
                     % _blob(json.dumps(model, separators=(',', ':'), ensure_ascii=False)))
        stats['board'] = len(blobs[-1])
        stats['schematic'] = 0
        for i, svg in svg_texts.items():
            blobs.append('<script type="application/octet-stream" id="blob-svg-%d">%s</script>'
                         % (i, _blob(svg)))
            stats['schematic'] += len(blobs[-1])
        stats['3d'] = 0
        if glb:
            blobs.append('<script type="application/octet-stream" id="blob-glb">%s</script>'
                         % base64.b64encode(gzip.compress(glb, 6)).decode('ascii'))
            stats['3d'] = len(blobs[-1])
        html = _read_web('viewer.html')
        html = html.replace('/*///CSS///*/', _read_web('viewer.css'))
        html = html.replace('///TITLE///', _html_escape('%s - BoardPass' % meta['title']))
        app_js = '\n'.join(_read_web(os.path.join('js', f)) for f in JS_FILES)
        three_js = _read_web(os.path.join('vendor', 'three.bundle.min.js'))
        parts = html.split('<!--///DATA///-->')
        html = parts[0] + '\n'.join(blobs) + parts[1]
        html = html.replace('/*///THREEJS///*/', _script_safe(three_js))
        html = html.replace('/*///APPJS///*/', _script_safe(app_js))

        if not os.path.isdir(out_dir):
            os.makedirs(out_dir)
        with io.open(out_file, 'w', encoding='utf-8', newline='\n') as f:
            f.write(html)
        size = os.path.getsize(out_file)
        stats['viewer'] = max(0, size - stats['board'] - stats['schematic'] - stats['3d'])
        config.last_stats = {'path': out_file, 'size': size, 'parts': stats,
                             'time': datetime.now().strftime('%Y-%m-%d %H:%M')}
        log.info('Wrote %s (%.1f MB: board %.1f, schematic %.1f, 3D %.1f, viewer %.1f) in %.1fs',
                 out_file, size / 1e6, stats['board'] / 1e6, stats['schematic'] / 1e6,
                 stats['3d'] / 1e6, stats['viewer'] / 1e6, time.time() - t0)
        return out_file
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _script_safe(s):
    # keep inline scripts from terminating early
    return s.replace('</script', '<\\/script')


def _html_escape(s):
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def open_file(path):
    import subprocess
    try:
        if sys.platform.startswith('win'):
            os.startfile(path)
        elif sys.platform == 'darwin':
            subprocess.call(('open', path))
        else:
            subprocess.call(('xdg-open', path))
    except Exception:
        pass


def reveal_file(path):
    """Open the file's folder with the file selected where the platform allows it."""
    import subprocess
    try:
        if sys.platform.startswith('win'):
            subprocess.Popen('explorer /select,"%s"' % os.path.normpath(path))
        elif sys.platform == 'darwin':
            subprocess.call(('open', '-R', path))
        else:
            subprocess.call(('xdg-open', os.path.dirname(path)))
    except Exception:
        pass

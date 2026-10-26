"""Board facts the settings dialog and generator share: variants, footprint
field names and the on-disk size of each part's 3D models."""

import fnmatch
import io
import os
import re
import shutil

BUILTIN_FIELDS = ('Reference', 'Value', 'Footprint', 'Datasheet', 'Description')

_VAR = re.compile(r'\$\{([^}]+)\}|\$\(([^)]+)\)')
_MODEL = re.compile(r'(\(model\s+)("(?:[^"\\]|\\.)*"|[^\s()]+)')


def variant_names(board):
    try:
        names = list(board.GetVariantNamesForUI())
    except Exception:
        return []
    return [n for n in names if n and not (n.startswith('<') and n.endswith('>'))]


def field_names(board):
    names = set()
    for f in board.GetFootprints():
        try:
            names.update(str(k) for k in dict(f.GetFieldsShownText()).keys())
        except Exception:
            continue
    return sorted((n for n in names if n not in BUILTIN_FIELDS), key=str.lower)


def _expand(path, env, project_dir):
    def sub(m):
        key = m.group(1) or m.group(2)
        if key == 'KIPRJMOD':
            return project_dir
        return env.get(key, m.group(0))
    p = _VAR.sub(sub, path)
    if not os.path.isabs(p):
        p = os.path.join(project_dir, p)
    return os.path.normpath(p)


def _model_file(path):
    """The file kicad-cli loads for `path` with --subst-models (STEP over VRML)."""
    base, ext = os.path.splitext(path)
    cands = [path]
    if ext.lower() in ('.wrl', '.wrz'):
        cands = [base + e for e in ('.step', '.stp', '.STEP', '.STP')] + cands
    for c in cands:
        if os.path.isfile(c):
            return c
    return None


_TOKEN = re.compile(r'[()"\\]')
_FOOTPRINT = re.compile(r'^[ \t]*\((?:footprint|module)\s', re.M)
_REFERENCE = re.compile(r'\((?:property\s+"Reference"|fp_text\s+reference)\s+("(?:[^"\\]|\\.)*"|[^\s()]+)')


def _block_end(text, start):
    """Index just past the balanced (...) block that opens at text[start]."""
    depth, in_str, skip = 0, False, -1
    for m in _TOKEN.finditer(text, start):
        i = m.start()
        if i < skip:
            continue
        c = text[i]
        if in_str:
            if c == '\\':
                skip = i + 2
            elif c == '"':
                in_str = False
        elif c == '"':
            in_str = True
        elif c == '(':
            depth += 1
        elif c == ')':
            depth -= 1
            if depth == 0:
                return i + 1
    return len(text)


def _strip_models(text, refs):
    """`text` without the 3D models of the footprints whose reference is in `refs`."""
    out, pos, removed = [], 0, 0
    for m in _FOOTPRINT.finditer(text):
        start = text.index('(', m.start())
        if start < pos:
            continue
        end = _block_end(text, start)
        ref = _REFERENCE.search(text, start, end)
        ref = ref.group(1).strip('"') if ref else None
        if ref in refs:
            block, kept, i = text[start:end], [], 0
            for mm in re.finditer(r'\(model\s', block):
                if mm.start() < i:
                    continue
                kept.append(block[i:mm.start()])
                i = _block_end(block, mm.start())
                removed += 1
            kept.append(block[i:])
            out.append(text[pos:start])
            out.append(''.join(kept))
            pos = end
    out.append(text[pos:])
    return ''.join(out), removed


def board_for_3d(pcb_path, env, out_dir, exclude=()):
    """A copy of the board file for the GLB export, if the original won't do.

    KiCad 10's library ships only STEP models, and kicad-cli does not fall back
    from a missing .wrl to the .step beside it. When a footprint points at such a
    file, the copy names the file kicad-cli should load instead. Paths in the copy
    are made absolute because it lives outside the project folder.

    Parts in `exclude` lose their models in the copy. (Passing every other
    reference to kicad-cli instead overflows the Windows command line on big boards.)
    Returns (path or None, number of models swapped).
    """
    project_dir = os.path.dirname(os.path.abspath(pcb_path))
    with io.open(pcb_path, 'r', encoding='utf-8') as f:
        text = f.read()
    removed = 0
    if exclude:
        text, removed = _strip_models(text, set(exclude))
    swapped = [0]

    def sub(m):
        raw = m.group(2)
        path = raw[1:-1].replace('\\"', '"').replace('\\\\', '\\') if raw.startswith('"') else raw
        full = _expand(path, env, project_dir)
        found = _model_file(full)
        if not found:
            return m.group(0)
        if not os.path.isfile(full):
            swapped[0] += 1
        return m.group(1) + '"%s"' % found.replace('\\', '/').replace('"', '\\"')

    new_text = _MODEL.sub(sub, text)
    if not swapped[0] and not removed:
        return None, 0
    os.makedirs(out_dir, exist_ok=True)
    base = os.path.splitext(os.path.basename(pcb_path))[0]
    out = os.path.join(out_dir, base + '.kicad_pcb')
    with io.open(out, 'w', encoding='utf-8', newline='') as f:
        f.write(new_text)
    pro = os.path.join(project_dir, base + '.kicad_pro')
    if os.path.isfile(pro):      # text variables and variants live in the project file
        shutil.copyfile(pro, os.path.join(out_dir, base + '.kicad_pro'))
    return out, swapped[0]


def model_sizes(board, project_dir, env=None):
    """{reference: bytes of the 3D model files that part will load}."""
    env = env if env is not None else os.environ
    out = {}
    for f in board.GetFootprints():
        total = 0
        try:
            models = list(f.Models())
        except Exception:
            continue
        for m in models:
            if not getattr(m, 'm_Show', True):
                continue
            path = _model_file(_expand(m.m_Filename, env, project_dir))
            if path:
                total += os.path.getsize(path)
        if total:
            out[f.GetReference()] = out.get(f.GetReference(), 0) + total
    return out


def parse_patterns(text):
    return [t for t in re.split(r'[\s,;]+', text or '') if t]


def excluded_refs(sizes, patterns='', max_mb=0):
    """Parts whose 3D models get left out: matching a pattern or over max_mb."""
    pats = [p.upper() for p in parse_patterns(patterns)]
    limit = max_mb * 1e6 if max_mb and max_mb > 0 else None
    out = set()
    for ref, size in sizes.items():
        if any(fnmatch.fnmatchcase(ref.upper(), p) for p in pats):
            out.add(ref)
        elif limit is not None and size > limit:
            out.add(ref)
    return out


def editor_unsaved():
    """Names of open KiCad editors that show unsaved changes (title starts with '*')."""
    try:
        import wx
    except Exception:
        return []
    out = []
    for name, label in (('PcbFrame', 'board'), ('SchematicFrame', 'schematic')):
        try:
            win = wx.FindWindowByName(name)
            if win and win.GetTitle().lstrip().startswith('*'):
                out.append(label)
        except Exception:
            continue
    return out

"""Minimal, fast S-expression reader for KiCad files.

Nodes are plain Python lists: ``[head, arg1, arg2, ...]``. Atoms are strings.
Quoted strings are returned as ``QStr`` (a ``str`` subclass) so callers can
tell ``"yes"`` from ``yes`` when that matters (it rarely does).
"""

import re

_TOKEN_RE = re.compile(r'\(|\)|"(?:[^"\\]|\\.)*"|[^\s()"]+', re.S)
_ESCAPES = {'n': '\n', 't': '\t', 'r': '\r', '"': '"', '\\': '\\'}
_ESC_RE = re.compile(r'\\(.)', re.S)


class QStr(str):
    __slots__ = ()


def _unescape(s):
    if '\\' not in s:
        return s
    return _ESC_RE.sub(lambda m: _ESCAPES.get(m.group(1), m.group(1)), s)


def parse(text):
    stack = [[]]
    append_to = stack[-1].append
    for tok in _TOKEN_RE.findall(text):
        c = tok[0]
        if c == '(':
            node = []
            append_to(node)
            stack.append(node)
            append_to = node.append
        elif c == ')':
            stack.pop()
            append_to = stack[-1].append
        elif c == '"':
            append_to(QStr(_unescape(tok[1:-1])))
        else:
            append_to(tok)
    root = stack[0]
    return root[0] if len(root) == 1 else root


def parse_file(path):
    with open(path, 'r', encoding='utf-8') as f:
        return parse(f.read())


# ---- small helpers for navigating parsed trees ---------------------------

def head(node):
    return node[0] if isinstance(node, list) and node else None


def children(node, name=None):
    for c in node[1:]:
        if isinstance(c, list) and c and (name is None or c[0] == name):
            yield c


def child(node, name):
    for c in node[1:]:
        if isinstance(c, list) and c and c[0] == name:
            return c
    return None


def value(node, name, default=None, idx=1):
    c = child(node, name)
    if c is None or len(c) <= idx:
        return default
    return c[idx]


def flag(node, name):
    """True if `(name yes)` / `(name)` / bare `name` atom is present."""
    for c in node[1:]:
        if isinstance(c, list):
            if c and c[0] == name:
                return len(c) == 1 or c[1] not in ('no', 'false')
        elif c == name:
            return True
    return False


def floats(node, start=1):
    return [float(x) for x in node[start:] if not isinstance(x, list)]

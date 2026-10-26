"""User options for the viewer generator, persisted as JSON.

Settings live in KiCad's user settings folder so they survive plugin updates.
Each board remembers its own options; a board without saved options starts
from the most recently used ones.
"""

import json
import os

_PLUGIN_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LEGACY_CONFIG_FILE = os.path.join(_PLUGIN_DIR, 'config.json')

NAME_FORMAT_HINT = ('Output name format. Substitutions: %f = PCB file name, '
                    '%p = title, %r = revision, %D = date, %T = time.')


def _settings_dir():
    try:
        import pcbnew
        path = pcbnew.SETTINGS_MANAGER.GetUserSettingsPath()
        if path:
            # KiCad creates this folder when it first saves settings, which may
            # not have happened yet (a fresh install, or kicad-cli only).
            if not os.path.isdir(path):
                os.makedirs(path)
            return path
    except Exception:
        pass
    return _PLUGIN_DIR


CONFIG_FILE = os.path.join(_settings_dir(), 'boardpass.json')
LOG_FILE = os.path.join(_settings_dir(), 'boardpass.log')   # the latest export, for bug reports


def project_key(pcb_path):
    return os.path.normcase(os.path.abspath(pcb_path))


class Config(object):
    DEFAULTS = {
        # output
        'output_dir': 'boardpass',
        'output_dir_mode': 'relative',   # 'relative' (to the board) | 'absolute'
        'name_format': '%f-boardpass',
        'after_action': 'browser',       # 'browser' | 'folder' | 'none'
        'copy_path': False,
        # content
        'variant': '',                   # '' = default variant
        'include_schematic': True,
        'include_3d': True,
        'include_dnp_3d': True,
        'max_model_mb': 0.0,             # 0 = keep every model
        'exclude_3d': '',                # references / wildcards left out of 3D
        'hidden_fields': [],
        # viewer defaults
        'default_view': 'sch',           # 'sch' | 'pcb' | '3d'
        'units': 'mm',                   # 'mm' | 'mil'
        'pcb_side': 'top',               # 'top' | 'bottom'
        'layer_preset': 'default',       # 'default' | 'copper' | 'all' | 'kicad'
        'zone_opacity': 0.2,
        'xray': True,
        'mark_dnp': True,
        'keep_viewer_defaults': True,
        # branding
        'title': '',
        'company': '',
        'logo': '',
    }
    # Only meaningful for the board they were picked for.
    PROJECT_ONLY = ('variant', 'exclude_3d', 'title')

    def __init__(self, project=None, **kwargs):
        self.project = project_key(project) if project else None
        for k, v in self.DEFAULTS.items():
            setattr(self, k, v)
        self.load()
        for k, v in kwargs.items():
            if v is not None:
                setattr(self, k, v)
        if 'output_dir' in kwargs and kwargs['output_dir'] is not None:
            self.output_dir_mode = 'absolute' if os.path.isabs(self.output_dir) else 'relative'

    def as_dict(self):
        return {k: getattr(self, k) for k in self.DEFAULTS}

    @staticmethod
    def _read():
        for path in (CONFIG_FILE, LEGACY_CONFIG_FILE):
            try:
                with open(path, 'r', encoding='utf-8') as f:
                    data = json.load(f)
                if isinstance(data, dict):
                    return data
            except (IOError, OSError, ValueError):
                continue
        return {}

    def _apply(self, data):
        if 'open_browser' in data and 'after_action' not in data:
            data = dict(data, after_action='browser' if data['open_browser'] else 'none')
        for k in self.DEFAULTS:
            if k in data:
                setattr(self, k, data[k])

    def load(self):
        data = self._read()
        last = data.get('last', data)  # legacy files were a flat dict
        self._apply({k: v for k, v in last.items() if k not in self.PROJECT_ONLY})
        if self.project:
            self._apply(self._project(data))
        if self.output_dir_mode not in ('relative', 'absolute'):
            self.output_dir_mode = 'absolute' if os.path.isabs(self.output_dir) else 'relative'

    def _project(self, data):
        return data.get('projects', {}).get(self.project, {}) if self.project else {}

    def reset(self):
        for k, v in self.DEFAULTS.items():
            setattr(self, k, list(v) if isinstance(v, list) else v)

    def _write(self, last, projects):
        try:
            with open(CONFIG_FILE, 'w', encoding='utf-8') as f:
                json.dump({'last': last, 'projects': projects}, f, indent=2)
        except (IOError, OSError):
            pass

    def save(self):
        data = self._read()
        projects = data.get('projects', {}) if 'last' in data else {}
        current = self.as_dict()
        prev = data.get('last', {})
        last = {k: v for k, v in current.items() if k not in self.PROJECT_ONLY}
        if self.output_dir_mode == 'absolute':
            # an absolute folder belongs to this board; don't push it onto new ones
            last['output_dir'] = prev.get('output_dir', self.DEFAULTS['output_dir'])
            last['output_dir_mode'] = prev.get('output_dir_mode', 'relative')
        if self.project:
            entry = projects.get(self.project, {})
            entry.update(current)
            projects[self.project] = entry
        self._write(last, projects)

    # ---- last generated file, per board ----
    def last_output(self):
        return self._project(self._read()).get('last_output') or None

    def record_output(self, info):
        if not self.project:
            return
        data = self._read()
        projects = data.get('projects', {}) if 'last' in data else {}
        projects.setdefault(self.project, {})['last_output'] = info
        self._write(data['last'] if 'last' in data else data, projects)

    def resolved_output_dir(self, project_dir):
        out = os.path.expanduser(os.path.expandvars(self.output_dir or 'boardpass'))
        if self.output_dir_mode == 'absolute' and os.path.isabs(out):
            return os.path.normpath(out)
        return os.path.normpath(os.path.join(project_dir, out))

"""Thin wrapper around kicad-cli (schematic SVG/netlist and board GLB export)."""

import glob
import io
import json
import os
import re
import shutil
import subprocess
import sys


class CliError(Exception):
    pass


def _kicad_major():
    try:
        import pcbnew
        return int(pcbnew.Version().split('.')[0])
    except Exception:
        return None


def find_kicad_cli():
    exe = 'kicad-cli.exe' if sys.platform.startswith('win') else 'kicad-cli'
    candidates = []
    if os.environ.get('KICAD_CLI'):
        candidates.append(os.environ['KICAD_CLI'])
    # Running inside KiCad (pcbnew.exe / kicad.exe) or KiCad's own python.
    candidates.append(os.path.join(os.path.dirname(sys.executable), exe))
    candidates.append(os.path.join(os.path.dirname(os.path.dirname(sys.executable)), 'bin', exe))
    if sys.platform == 'darwin':
        candidates.append('/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli')
    found = shutil.which('kicad-cli')
    if found:
        candidates.append(found)
    if sys.platform.startswith('win'):
        major = _kicad_major()
        roots = [os.environ.get('ProgramFiles', r'C:\Program Files'),
                 os.environ.get('ProgramW6432', r'C:\Program Files')]
        for root in roots:
            if major:
                candidates.append(os.path.join(root, 'KiCad', '%d.0' % major, 'bin', exe))
            for p in sorted(glob.glob(os.path.join(root, 'KiCad', '*', 'bin', exe)), reverse=True):
                candidates.append(p)
    for c in candidates:
        if c and os.path.isfile(c):
            return c
    return None


def _model_dir(cli):
    """Best guess at the stock 3D model library shipped next to kicad-cli."""
    bin_dir = os.path.dirname(cli)
    for rel in (('..', 'share', 'kicad', '3dmodels'),
                ('..', 'SharedSupport', '3dmodels')):
        p = os.path.normpath(os.path.join(bin_dir, *rel))
        if os.path.isdir(p):
            return p
    return None


def _user_path_vars():
    """Paths set in KiCad's Configure Paths dialog (kicad_common.json)."""
    try:
        from .config import _settings_dir
        with io.open(os.path.join(_settings_dir(), 'kicad_common.json'), 'r', encoding='utf-8') as f:
            found = (json.load(f).get('environment') or {}).get('vars') or {}
        return {str(k): str(v) for k, v in found.items() if v}
    except Exception:
        return {}


def model_env(cli_path=None):
    """Environment with the KICADn_3DMODEL_DIR variables footprints commonly use."""
    env = dict(os.environ)
    # Inside KiCad these are already set. From a terminal they are not, and the
    # stock fallbacks below must not override the user's own paths.
    for k, v in _user_path_vars().items():
        env.setdefault(k, v)
    cli_path = cli_path or find_kicad_cli()
    model_dir = _model_dir(cli_path) if cli_path else None
    if model_dir:
        # Footprints frequently reference older KICADn_3DMODEL_DIR vars.
        for v in range(6, 12):
            env.setdefault('KICAD%d_3DMODEL_DIR' % v, model_dir)
        env.setdefault('KISYS3DMOD', model_dir)   # KiCad 5 name, which KiCad 10 no longer knows
    return env


class KiCadCli(object):
    def __init__(self, path=None, logger=None):
        self.path = path or find_kicad_cli()
        self.log = logger
        if not self.path:
            raise CliError('Could not locate kicad-cli. Set the KICAD_CLI '
                           'environment variable to its full path.')
        self.env = model_env(self.path)

    def run(self, args, cwd=None):
        cmd = [self.path] + list(args)
        if self.log:
            self.log.debug('Running %s', subprocess.list2cmdline(cmd)[:2000])
        kwargs = {}
        if sys.platform.startswith('win'):
            kwargs['creationflags'] = 0x08000000  # CREATE_NO_WINDOW
        # stdin=DEVNULL: inside KiCad the inherited stdin handle can be unusable,
        # and Windows then refuses to start the child (WinError 50).
        proc = subprocess.run(cmd, cwd=cwd, env=self.env, stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, **kwargs)
        out = proc.stdout.decode('utf-8', errors='replace')
        if self.log and out.strip():
            self.log.debug('kicad-cli exit code %d, output:\n%s', proc.returncode,
                           out if len(out) < 8000 else '...\n' + out[-8000:])
        if proc.returncode != 0:
            raise CliError('kicad-cli %s failed (%d):\n%s' % (
                ' '.join(args[:3]), proc.returncode, out[-2000:]))
        return out

    def export_netlist(self, sch, out_file, variant=''):
        args = ['sch', 'export', 'netlist', '--format', 'kicadxml', '-o', out_file]
        if variant:
            args += ['--variant', variant]
        self.run(args + [sch])
        return out_file

    def export_sch_svgs(self, sch, out_dir, theme=None, variant=''):
        args = ['sch', 'export', 'svg', '-o', out_dir]
        if theme:
            args += ['--theme', theme]
        if variant:
            args += ['--variant', variant]
        args.append(sch)
        out = self.run(args)
        files = re.findall(r"Plotted to '([^']+)'", out)
        files = [f for f in files if os.path.isfile(f)]
        if not files:
            files = sorted(glob.glob(os.path.join(out_dir, '*.svg')))
        return files

    def export_glb(self, pcb, out_file, include_dnp=True, variant=''):
        """Parts left out of 3D are removed from the board file beforehand
        (board_info.board_for_3d), not filtered here."""
        args = ['pcb', 'export', 'glb', '-f', '--subst-models',
                '--no-board-body', '-o', out_file]
        if not include_dnp:
            args.append('--no-dnp')
        if variant:
            args += ['--variant', variant]
        args.append(pcb)
        out = self.run(args)
        missing = sorted(set(re.findall(r'File not found: (.+)', out)))
        return out_file, missing

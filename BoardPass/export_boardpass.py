#!/usr/bin/env python
"""Command line entry point. Run with KiCad's bundled Python, e.g.

    "C:\\Program Files\\KiCad\\10.0\\bin\\python.exe" export_boardpass.py board.kicad_pcb
"""

import argparse
import importlib
import os
import sys

os.environ['BOARDPASS_CLI_MODE'] = '1'
# The package folder is renamed when installed through the Plugin and Content
# Manager, so import it by whatever name it currently has.
_PKG_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(_PKG_DIR))
_pkg = os.path.basename(_PKG_DIR)
_config = importlib.import_module(_pkg + '.core.config')
_gen = importlib.import_module(_pkg + '.core.generator')
Config, NAME_FORMAT_HINT = _config.Config, _config.NAME_FORMAT_HINT
Logger, generate, open_file = _gen.Logger, _gen.generate, _gen.open_file


def main():
    p = argparse.ArgumentParser(description='Export a BoardPass for a KiCad project: one HTML file with '
                                            'linked schematic, PCB and 3D views that opens without KiCad.')
    p.add_argument('file', help='.kicad_pcb (or .kicad_pro) file')
    p.add_argument('--dest-dir', dest='output_dir', help='Output directory, absolute or relative to the board '
                        '(default: the folder last used for this board)')
    p.add_argument('--name-format', help=NAME_FORMAT_HINT.replace('%', '%%'))
    p.add_argument('--no-3d', dest='include_3d', action='store_false', default=None,
                   help='Skip exporting component 3D models')
    p.add_argument('--no-dnp-3d', dest='include_dnp_3d', action='store_false', default=None,
                   help='Leave DNP parts out of the 3D view')
    p.add_argument('--no-schematic', dest='include_schematic', action='store_false', default=None,
                   help='Build a PCB/3D-only viewer')
    p.add_argument('--variant', help='Design variant to export (default: the default variant)')
    p.add_argument('--exclude-3d', help='References left out of 3D, comma separated, wildcards allowed')
    p.add_argument('--max-model-mb', type=float, help='Leave out 3D models larger than this many MB')
    p.add_argument('--default-view', choices=['sch', 'pcb', '3d'])
    p.add_argument('--open', dest='open_browser', action='store_true', default=False,
                   help='Open the result in the default browser')
    args = p.parse_args()

    path = os.path.abspath(args.file)
    if path.endswith('.kicad_pro'):
        path = path[:-len('.kicad_pro')] + '.kicad_pcb'
    if not os.path.isfile(path):
        p.error('%s not found' % path)
    cfg = Config(project=path, output_dir=args.output_dir, name_format=args.name_format,
                 include_3d=args.include_3d, include_dnp_3d=args.include_dnp_3d,
                 include_schematic=args.include_schematic, variant=args.variant,
                 exclude_3d=args.exclude_3d, max_model_mb=args.max_model_mb,
                 default_view=args.default_view)
    log = Logger(cli=True)
    try:
        out = generate(path, config=cfg, logger=log)
    finally:
        if log.path:
            print('Log: %s' % log.path)
    cfg.record_output(getattr(cfg, 'last_stats', None) or {'path': out})
    if args.open_browser:
        open_file(out)


if __name__ == '__main__':
    main()

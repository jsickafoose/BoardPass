import os
import sys

if (not os.environ.get('BOARDPASS_CLI_MODE') and
        not os.path.basename(sys.argv[0]).startswith('export_boardpass')):
    from .plugin import BoardPassPlugin

    BoardPassPlugin().register()

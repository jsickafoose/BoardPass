"""Builds the KiCad Plugin and Content Manager package.

Writes:
  dist/BoardPass-<version>-pcm.zip
      Install it in KiCad with Plugin and Content Manager > Install from File.
  dist/pcm-submission/<identifier>/metadata.json and icon.png
      The package entry for KiCad's PCM repository
      (https://gitlab.com/kicad/addons/metadata), with the download URL,
      SHA-256 and sizes of the zip built in the same run.

Run with any Python 3, for example KiCad's:
  "C:\\Program Files\\KiCad\\10.0\\bin\\python.exe" tools\\build_pcm.py
"""
import copy
import hashlib
import json
import os
import shutil
import sys
import zipfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
PKG = os.path.join(ROOT, 'BoardPass')
DIST = os.path.join(ROOT, 'dist')
sys.path.insert(0, PKG)
from version import VERSION  # noqa: E402

SKIP_DIRS = {'__pycache__'}
SKIP_FILES = {'config.json', 'boardpass.json', 'boardpass.log'}   # per-user files written by the plugin
LEGAL_FILES = ('LICENSE', 'NOTICE')
ICON = os.path.join(ROOT, 'resources', 'icon.png')   # 64x64 icon shown in the PCM list


def package_files():
    """(source path, path inside the zip) for everything that goes in the package."""
    yield ICON, 'resources/icon.png'
    for name in LEGAL_FILES:
        yield os.path.join(ROOT, name), 'plugins/' + name
    for base, dirs, files in os.walk(PKG):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS)
        for name in sorted(files):
            if name in SKIP_FILES or name.endswith('.pyc'):
                continue
            full = os.path.join(base, name)
            yield full, 'plugins/' + os.path.relpath(full, PKG).replace(os.sep, '/')


def main():
    with open(os.path.join(ROOT, 'metadata.json'), 'r', encoding='utf-8') as f:
        meta = json.load(f)
    if len(meta['versions']) != 1:
        sys.exit('metadata.json should list only the version being built')
    meta['versions'][0]['version'] = VERSION

    zip_name = 'BoardPass-%s-pcm.zip' % VERSION
    zip_path = os.path.join(DIST, zip_name)
    os.makedirs(DIST, exist_ok=True)
    install_size = 0
    with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as z:
        data = json.dumps(meta, indent=2).encode('utf-8')
        z.writestr('metadata.json', data)
        install_size += len(data)
        for src, arc in package_files():
            z.write(src, arc)
            install_size += os.path.getsize(src)

    with open(zip_path, 'rb') as f:
        sha256 = hashlib.sha256(f.read()).hexdigest()

    # The copy for the KiCad metadata repository: same metadata plus where to
    # download this zip and how to verify it. These fields must not be inside the zip.
    repo_url = meta['resources']['homepage'].rstrip('/')
    sub = copy.deepcopy(meta)
    sub['versions'][0].update({
        'download_url': '%s/releases/download/v%s/%s' % (repo_url, VERSION, zip_name),
        'download_sha256': sha256,
        'download_size': os.path.getsize(zip_path),
        'install_size': install_size,
    })
    sub_dir = os.path.join(DIST, 'pcm-submission', meta['identifier'])
    os.makedirs(sub_dir, exist_ok=True)
    with open(os.path.join(sub_dir, 'metadata.json'), 'w', encoding='utf-8', newline='\n') as f:
        json.dump(sub, f, indent=2)
        f.write('\n')
    shutil.copyfile(ICON, os.path.join(sub_dir, 'icon.png'))

    print(zip_path)
    print('sha256 %s' % sha256)
    print(os.path.join(sub_dir, 'metadata.json'))


if __name__ == '__main__':
    main()

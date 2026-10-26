# Rebuilds web/vendor/three.bundle.min.js (three.js + OrbitControls, GLTFLoader,
# RoomEnvironment, BufferGeometryUtils) as a single classic script that exposes
# window.THREE, so the generated HTML works from file:// without ES module imports.
#
# After a three.js upgrade, update the copyright year in NOTICE and in the
# license comment at the top of web/viewer.html to match node_modules/three/LICENSE.
Set-Location $PSScriptRoot
if (-not (Test-Path node_modules)) { npm ci --no-audit --no-fund }
$out = Join-Path $PSScriptRoot "..\..\BoardPass\web\vendor\three.bundle.min.js"
npx esbuild entry.js --bundle --minify --format=iife --target=es2020 --legal-comments=none "--outfile=$out"

$ver = (Get-Content node_modules\three\package.json | ConvertFrom-Json).version
$rev = $ver.Split('.')[1]
$copy = (Select-String -Path node_modules\three\LICENSE -Pattern '^Copyright' | Select-Object -First 1).Line
$copy = $copy.Replace([string][char]0xA9, '(c)')
$hdr = "/* three.js r$rev (MIT License, $copy) + OrbitControls, GLTFLoader, RoomEnvironment, BufferGeometryUtils */`n"

# Write UTF-8 without a byte-order mark (Set-Content -Encoding utf8 adds one on Windows PowerShell).
$utf8 = New-Object System.Text.UTF8Encoding $false
$body = [System.IO.File]::ReadAllText($out, $utf8)
[System.IO.File]::WriteAllText($out, $hdr + $body, $utf8)

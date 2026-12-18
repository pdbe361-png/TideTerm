# Verify actual production process creation with a harmless NSIS fixture.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$version = (Get-Content -Raw -LiteralPath 'package.json' | ConvertFrom-Json).version
$suffix = [Guid]::NewGuid().ToString('N').Substring(0, 12)
$qa = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) "TideTerm-launch-qa-$suffix")
$archive = New-Item -ItemType Directory -Force -Path (Join-Path $qa.FullName "artifacts/$version")
$program = New-Item -ItemType Directory -Path (Join-Path $archive.FullName 'TideTerm')
$source = (Resolve-Path -LiteralPath "artifacts/$version/TideTerm").Path
Copy-Item -LiteralPath (Join-Path $source 'TideTerm.exe'),(Join-Path $source 'WebView2Loader.dll') -Destination $program.FullName
$marker = Join-Path $qa.FullName 'launch-marker.txt'
$setup = Join-Path $archive.FullName "TideTerm_${version}_x64-setup.exe"
$script = Join-Path $qa.FullName 'launch-test.nsi'
$compiler = Join-Path $env:LOCALAPPDATA 'tauri/NSIS-3.13/makensis.exe'
if (!(Test-Path -LiteralPath $compiler)) { throw 'Tauri NSIS compiler not found.' }
@(
    'Unicode true'
    'Name "TideTerm maintenance launch test"'
    ('OutFile "{0}"' -f $setup)
    'SilentInstall silent'
    'RequestExecutionLevel user'
    ('VIProductVersion "{0}.0"' -f $version)
    'VIAddVersionKey "ProductName" "TideTerm"'
    ('VIAddVersionKey "ProductVersion" "{0}"' -f $version)
    'VIAddVersionKey "FileDescription" "TideTerm maintenance launch test"'
    ('VIAddVersionKey "FileVersion" "{0}"' -f $version)
    'VIAddVersionKey "LegalCopyright" "TideTerm test fixture"'
    'Section'
    ('FileOpen $0 "{0}" w' -f $marker)
    'FileWrite $0 "verified production launch"'
    'FileClose $0'
    'SectionEnd'
) | Set-Content -LiteralPath $script -Encoding utf8
& $compiler '/V2' $script
if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $setup)) { throw 'NSIS fixture compilation failed.' }
$hash = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $(Split-Path $setup -Leaf)" | Set-Content -LiteralPath (Join-Path $archive.FullName 'SHA256SUMS.txt') -Encoding ascii
$env:TIDE_EXE = Join-Path $program.FullName 'TideTerm.exe'
$env:TIDE_LAUNCH_FIXTURE_MARKER = $marker
$env:TIDE_LAUNCH_FIXTURE_VERSION = $version
$env:TIDE_LAUNCH_FIXTURE_DATA = Join-Path $program.FullName 'TideTerm-data'
& node 'tests/t182-production-launch.mjs'
if ($LASTEXITCODE -ne 0) { throw 'Actual Release maintenance handoff test failed.' }

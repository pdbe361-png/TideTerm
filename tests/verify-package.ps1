# Run after run.ps1 package. Verification is read-only and never launches an installer.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json).version
$artifacts = Join-Path $root 'artifacts'
$current = if ($version -in @('0.9.1','0.9.4')) { "$version-r2" } else { $version }
$dir = Join-Path $artifacts $current
$release = Join-Path $root 'src-tauri/target/release'
$versions = 0
foreach ($edition in Get-ChildItem -LiteralPath $artifacts -Directory | Where-Object { $_.Name -match '^\d+\.\d+\.\d+(?:-r2)?$' }) {
    $lines = @(Get-Content -LiteralPath (Join-Path $edition.FullName 'SHA256SUMS.txt'))
    if ($lines.Count -ne 2) { throw "Incomplete hashes for $($edition.Name)" }
    $names = foreach ($line in $lines) {
        if ($line -notmatch '^([a-f0-9]{64})  (TideTerm_[0-9.]+(?:-r2)?_x64(?:-setup\.exe|\.zip))$') {
            throw "Invalid manifest in $($edition.Name)"
        }
        $expected, $name = $Matches[1], $Matches[2]
        $actual = Get-FileHash -LiteralPath (Join-Path $edition.FullName $name) -Algorithm SHA256
        if ($expected -ne $actual.Hash) { throw "Hash mismatch for $name" }
        $name
    }
    $v = if ($edition.Name -eq '0.6.0-r2') { '0.6.0' } else { $edition.Name }
    if ($names -notcontains "TideTerm_$($v)_x64.zip" -or $names -notcontains "TideTerm_$($v)_x64-setup.exe") {
        throw "Unexpected manifest entries in $($edition.Name)"
    }
    $versions++
}
$setup = "TideTerm_$($current)_x64-setup.exe"
$builtSetup = "TideTerm_$($version)_x64-setup.exe"
foreach ($name in @('TideTerm/TideTerm.exe', $setup)) {
    $product = (Get-Item -LiteralPath (Join-Path $dir $name)).VersionInfo.ProductVersion
    if ($product -ne $version) { throw "Unexpected product version for $name" }
}
if ((Get-FileHash -LiteralPath (Join-Path $dir $setup)).Hash -ne (Get-FileHash -LiteralPath (Join-Path $release "bundle/nsis/$builtSetup")).Hash) {
    throw 'Installer differs from release output'
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead((Join-Path $dir "TideTerm_$($current)_x64.zip"))
try {
    $binaryNames = @('TideTerm.exe')
    # Windows GNU ships the loader DLL. MSVC may link the WebView2 loader into
    # the executable, so the portable archive must follow the actual build.
    if (Test-Path -LiteralPath (Join-Path $release 'WebView2Loader.dll')) {
        $binaryNames += 'WebView2Loader.dll'
    }
    $launcher = [version]$version -ge [version]'1.0.0'
    $expectedEntries = $binaryNames.Count + [int]$launcher
    if ($zip.Entries.Count -ne $expectedEntries) { throw 'Unexpected ZIP entries' }
    foreach ($name in $binaryNames) {
        $stream = $zip.GetEntry($name).Open()
        try { $actual = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
        finally { $stream.Dispose() }
        foreach ($source in @($release, (Join-Path $dir 'TideTerm'))) {
            if ((Get-FileHash -LiteralPath (Join-Path $source $name) -Algorithm SHA256).Hash -ne $actual) {
                throw "ZIP mismatch for $name"
            }
        }
    }
    if ($launcher) {
        $stream = $zip.GetEntry('TideTerm-Portable.cmd').Open()
        try { $actual = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
        finally { $stream.Dispose() }
        if ((Get-FileHash -LiteralPath (Join-Path $dir 'TideTerm/TideTerm-Portable.cmd') -Algorithm SHA256).Hash -ne $actual) { throw 'ZIP mismatch for portable launcher' }
    }
}
finally { $zip.Dispose() }
if ([version]$version -ge [version]'1.0.5') {
    $manifest = Get-Content -Raw -LiteralPath (Join-Path $dir 'latest.json') | ConvertFrom-Json
    $target = $manifest.platforms.'windows-x86_64'
    $signature = [IO.File]::ReadAllText((Join-Path $dir "$setup.sig")).Trim()
    if ($manifest.version -cne $version -or $target.signature -cne $signature -or
        $target.url -cne "https://github.com/pdbe361-png/TideTerm/releases/download/v$version/$setup") {
        throw 'The updater manifest does not match the release assets.'
    }
}
Write-Output "$versions archived releases verified. TideTerm $current ZIP, portable files and setup match build output."

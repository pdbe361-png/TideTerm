# Run after packaging. The same Tauri NSIS template and exact release binaries
# are exercised with a unique installer identity and a temporary portable DB.
param([string]$PreviousVersion = '1.0.2')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$current = (Get-Content -Raw -LiteralPath 'package.json' | ConvertFrom-Json).version
if ($PreviousVersion -notmatch '^\d+\.\d+\.\d+$' -or [version]$PreviousVersion -ge [version]$current) {
    throw 'Choose an archived earlier release for the installer test.'
}
$suffix = [Guid]::NewGuid().ToString('N').Substring(0, 12)
$product = "TideTerm-QA-$suffix"
$bundleId = "local.tideterm.qa.$suffix"
$folder = New-Item -ItemType Directory -Force -Path "test-results/install-$suffix"
$installBase = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) "TideTerm-install-$suffix")
$install = Join-Path $installBase.FullName 'installed-qa'
$templateDir = (Resolve-Path -LiteralPath 'src-tauri/target/release/nsis/x64').Path
$template = Get-Content -LiteralPath (Join-Path $templateDir 'installer.nsi')
$tauriCache = Join-Path $env:LOCALAPPDATA 'tauri'
$compiler = Join-Path $tauriCache 'NSIS-3.13/makensis.exe'
if (!(Test-Path -LiteralPath $compiler)) { throw 'NSIS compiler was not found in the Tauri cache.' }
$plugin = Get-ChildItem -LiteralPath (Join-Path $tauriCache 'NSIS-plugins') -Recurse -Filter 'nsis_tauri_utils.dll' |
    Where-Object { $_.Directory.Name -eq 'x86-unicode' } | Select-Object -First 1
if (!$plugin) { throw 'Tauri NSIS plug-in was not found.' }
$uninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$product"
$manufacturerKey = "HKCU:\Software\$product"
if ((Test-Path -LiteralPath $uninstallKey) -or (Test-Path -LiteralPath $manufacturerKey)) {
    throw 'Unique installer identity already exists.'
}

function Get-EditionDirectory([string]$Version) {
    (Resolve-Path -LiteralPath "artifacts/$Version/TideTerm").Path
}

function Build-FixtureInstaller([string]$Version) {
    $edition = Get-EditionDirectory $Version
    $exe = Join-Path $edition 'TideTerm.exe'
    $dll = Join-Path $edition 'WebView2Loader.dll'
    $fixture = Join-Path $folder.FullName "qa-$Version.exe"
    $script = Join-Path $folder.FullName "qa-$Version.nsi"
    $defines = @{
        MANUFACTURER = $product; PRODUCTNAME = $product; BUNDLEID = $bundleId
        VERSION = $Version; VERSIONWITHBUILD = "$Version.0"; MAINBINARYSRCPATH = $exe
        OUTFILE = $fixture; UNINSTALLERSIGNCOMMAND = ''
        ESTIMATEDSIZE = [string][Math]::Ceiling(((Get-Item -LiteralPath $exe).Length + (Get-Item -LiteralPath $dll).Length) / 1KB)
    }
    $found = @{}
    $output = foreach ($line in $template) {
        if ($line -match '^!define (\w+) ".*"$' -and $defines.ContainsKey($Matches[1])) {
            $key = $Matches[1]
            $found[$key] = $true
            '!define {0} "{1}"' -f $key,$defines[$key]
        }
        elseif ($line -match '^\s*File /a "/oname=WebView2Loader\.dll"') {
            $found['loader'] = $true
            '    File /a "/oname=WebView2Loader.dll" "{0}"' -f $dll
        }
        else { $line }
    }
    if ($found.Count -ne $defines.Count + 1) { throw 'Unexpected NSIS template. Review fixture generation before installing.' }
    [IO.File]::WriteAllLines($script, [string[]]$output)
    Push-Location -LiteralPath $templateDir
    try {
        & $compiler '/V2' '/NOCD' "/DADDITIONALPLUGINSPATH=$($plugin.Directory.FullName)" $script | Out-Host
        if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $fixture)) { throw 'Fixture packaging failed.' }
    }
    finally { Pop-Location }
    return $fixture
}

function Run-Setup([string]$Path, [string]$Version) {
    # /D must be the last NSIS parameter, and must not be enclosed in quotes.
    $process = Start-Process -FilePath $Path -ArgumentList @('/S', "/D=$install") -Wait -PassThru -WindowStyle Hidden
    if ($process.ExitCode -ne 0) { throw "Installer exit code $($process.ExitCode)" }
    if ((Get-ItemProperty -LiteralPath $uninstallKey).DisplayVersion -ne $Version) { throw 'Registry version mismatch.' }
    $edition = Get-EditionDirectory $Version
    foreach ($name in @('TideTerm.exe','WebView2Loader.dll')) {
        if ((Get-FileHash -LiteralPath (Join-Path $edition $name)).Hash -ne
            (Get-FileHash -LiteralPath (Join-Path $install $name)).Hash) { throw "Installed bytes differ for $name." }
    }
}

function Run-App([string]$Phase, [string]$Version) {
    $env:TIDE_EXE = Join-Path $install 'tideterm.exe'
    $env:TIDE_INSTALL_DIR = $install
    $env:TIDE_INSTALL_PHASE = $Phase
    $env:TIDE_INSTALL_VERSION = $Version
    & node 'tests/t180-installed-data.mjs'
    if ($LASTEXITCODE -ne 0) { throw "Installed application test failed at $Phase." }
}

function Uninstall-Fixture {
    $uninstaller = Join-Path $install 'uninstall.exe'
    if (Test-Path -LiteralPath $uninstaller) {
        # NSIS normally spawns a temporary uninstaller and the original process
        # exits. Use a copy with _?= so we can wait for the true return code.
        $copy = Join-Path $folder.FullName 'qa-uninstaller.exe'
        Copy-Item -LiteralPath $uninstaller -Destination $copy -Force
        $process = Start-Process -FilePath $copy -ArgumentList @('/S', "_?=$install") -Wait -PassThru -WindowStyle Hidden
        if ($process.ExitCode -ne 0) { throw "Uninstall exit code $($process.ExitCode)" }
    }
}

try {
    $old = Build-FixtureInstaller $PreviousVersion
    $new = Build-FixtureInstaller $current
    Run-Setup $old $PreviousVersion
    Run-App 'first' $PreviousVersion
    Run-App 'baseline' $PreviousVersion
    Run-Setup $new $current
    Run-App 'upgrade' $current
    Run-Setup $old $PreviousVersion
    Run-App 'rollback' $PreviousVersion
    Run-Setup $new $current
    Run-App 'reupgrade' $current
    Uninstall-Fixture
    if ((Test-Path -LiteralPath $uninstallKey) -or (Test-Path -LiteralPath (Join-Path $install 'WebView2Loader.dll'))) {
        throw 'Uninstaller did not remove the registered application.'
    }
    Run-App 'uninstalled' $current
    foreach ($scope in @([Environment]::GetFolderPath('DesktopDirectory'), [Environment]::GetFolderPath('Programs'))) {
        if (Test-Path -LiteralPath (Join-Path $scope "$product.lnk")) { throw 'Fixture shortcut was not removed.' }
    }
    Write-Output "T180 NSIS install, upgrade, downgrade, re-upgrade and ordinary uninstall passed with unique QA identity."
}
finally {
    if (Test-Path -LiteralPath (Join-Path $install 'uninstall.exe')) { Uninstall-Fixture }
    # The installer keeps its location on ordinary uninstall. Remove only
    # this test's newly generated manufacturer key after confirming its path.
    $productKey = Join-Path $manufacturerKey $product
    if (Test-Path -LiteralPath $productKey) {
        $registered = (Get-Item -LiteralPath $productKey).GetValue('')
        if ($registered -eq $install) {
            Remove-Item -LiteralPath $productKey
            if (!(Get-ChildItem -LiteralPath $manufacturerKey)) { Remove-Item -LiteralPath $manufacturerKey }
        }
    }
}

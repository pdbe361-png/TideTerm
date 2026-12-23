param(
    [ValidateSet('dev','test','build','run','package','package-signed','desktop-test','phase2-test','phase3-test','phase4-test','phase5-test','phase6-test','phase6-extra-test','phase61-test','phase7-test','phase8-test','phase9-test','phase91-test','phase91r2-test','phase92-test','phase93-test','phase94-test','phase94r2-test','phase95-test','phase100-test','phase102-test','phase103-test','phase104-test','phase105-test','phase110-test','phase111-test','phase112-test','phase113-test','phase114-test','phase115-test','phase116-test','phase117-test','phase118-test','phase119-test','phase1110-test','phase120-test','phase121-test','phase130-test','phase140-test','phase150-test','phase151-test','stress117','stress119','stress1110','soak95-smoke','soak95-short','soak95-24','soak95-72','soak24','soak72','stress9','stress')][string]$Action='run',
    [string]$SigningThumbprint = $env:TIDETERM_SIGN_THUMBPRINT,
    [string]$TimestampUrl = $env:TIDETERM_SIGN_TIMESTAMP
)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$tools = Join-Path $env:LOCALAPPDATA 'winterm-dev'
# Optional isolated Rust GNU toolchain. Normal MSVC workstations use their existing setup.
if ((Test-Path -LiteralPath "$tools/cargo/bin/rustc.exe") -and (Test-Path -LiteralPath "$tools/toolchains/settings.toml")) {
    $env:RUSTUP_HOME = "$tools/toolchains"
    $env:CARGO_HOME = "$tools/cargo"
    $env:Path = "$tools/cargo/bin;$tools/llvm-mingw-20261215-ucrt-x86_64/bin;$env:Path"
    $env:RUSTFLAGS = '-C link-self-contained=yes -C linker=rust-lld -C linker-flavor=ld.lld'
    $env:CC = 'gcc'
    $env:CXX = 'g++'
    $env:CARGO_HTTP_PROXY = ''
    $env:CARGO_BUILD_JOBS = '8'
}
function Invoke-ToolStep {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program returned code $LASTEXITCODE" }
}
function Invoke-UpdaterBundle {
    param([string[]]$Arguments)
    $local = !$env:TAURI_SIGNING_PRIVATE_KEY -and !$env:TAURI_SIGNING_PRIVATE_KEY_PATH
    try {
        if ($local) {
            $keyDirectory = Join-Path $env:LOCALAPPDATA 'TideTerm-release-signing'
            $key = Join-Path $keyDirectory 'updater.key'
            $protectedPassword = Join-Path $keyDirectory 'password.dpapi'
            if (!(Test-Path -LiteralPath $key) -or !(Test-Path -LiteralPath $protectedPassword)) {
                throw 'Set the Tauri updater signing secrets or use the project signing key saved by the current Windows user.'
            }
            Add-Type -AssemblyName System.Security
            $env:TAURI_SIGNING_PRIVATE_KEY = [IO.File]::ReadAllText($key).Trim()
            $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = [Text.Encoding]::UTF8.GetString(
                [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($protectedPassword), $null,
                    [Security.Cryptography.DataProtectionScope]::CurrentUser)
            )
        }
        Invoke-ToolStep npm.cmd $Arguments
    }
    finally {
        if ($local) {
            Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY,Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
        }
    }
}
if (!(Test-Path -LiteralPath 'node_modules/.bin/vite.cmd')) { Invoke-ToolStep npm.cmd @('ci') }
if ($Action -eq 'dev') { Invoke-ToolStep npm.cmd @('run','desktop'); return }
if ($Action -in @('package','package-signed')) {
    if ($Action -eq 'package-signed') {
        $thumbprint = ($SigningThumbprint -replace '\s','').ToUpperInvariant()
        $timestamp = $null
        if ($thumbprint -notmatch '^[A-F0-9]{40}$' -or
            ![Uri]::TryCreate($TimestampUrl, [UriKind]::Absolute, [ref]$timestamp) -or
            $timestamp.Scheme -notin @('http','https') -or $timestamp.UserInfo) {
            throw 'Signed packaging requires a certificate thumbprint and an explicit RFC 3161 timestamp URL.'
        }
        $cert = Get-Item -LiteralPath "Cert:\CurrentUser\My\$thumbprint" -ErrorAction SilentlyContinue
        $usage = if ($cert) { @($cert.EnhancedKeyUsageList | ForEach-Object { [string]$_.ObjectId }) } else { @() }
        if (!$cert -or !$cert.HasPrivateKey -or $cert.NotBefore -gt [DateTime]::Now -or
            $cert.NotAfter -lt [DateTime]::Now -or $usage -notcontains '1.3.6.1.5.5.7.3.3') {
            throw 'The current Windows user must have a valid code-signing certificate with its private key available.'
        }
        $config = Join-Path ([IO.Path]::GetTempPath()) ("tideterm-sign-" + [Guid]::NewGuid() + ".json")
        $override = @{ bundle = @{ windows = @{
            certificateThumbprint = $thumbprint; digestAlgorithm = 'sha256'; timestampUrl = $timestamp.AbsoluteUri; tsp = $true
        } } } | ConvertTo-Json -Depth 5
        try {
            [IO.File]::WriteAllText($config, $override)
            Invoke-UpdaterBundle @('run','package','--','--config',$config)
        }
        finally {
            if (Test-Path -LiteralPath $config) { Remove-Item -LiteralPath $config -Force }
        }
    }
    else { Invoke-UpdaterBundle @('run','package') }
    $version = (Get-Content -LiteralPath 'package.json' -Raw | ConvertFrom-Json).version
    # Keep every original trial and its checksums intact.
    $edition = if ($version -in @('0.6.0','0.9.1','0.9.4')) { "$version-r2" } else { $version }
    $output = New-Item -ItemType Directory -Force -Path "artifacts/$edition"
    $portable = New-Item -ItemType Directory -Force -Path "$($output.FullName)/TideTerm"
    $release = 'src-tauri/target/release'
    $builtSetup = "TideTerm_${version}_x64-setup.exe"
    if ($Action -eq 'package-signed') {
        foreach ($path in @("$release/tideterm.exe", "$release/bundle/nsis/$builtSetup")) {
            $signature = Get-AuthenticodeSignature -LiteralPath $path
            if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ne $thumbprint -or
                !$signature.TimeStamperCertificate) {
                throw 'The executable and installer must both have valid, timestamped signatures from the selected certificate.'
            }
        }
    }
    $setup = "TideTerm_${edition}_x64-setup.exe"
    $zip = "TideTerm_${edition}_x64.zip"
    Copy-Item -LiteralPath "$release/tideterm.exe" -Destination "$($portable.FullName)/TideTerm.exe"
    $files = @("$($portable.FullName)/TideTerm.exe")
    if (Test-Path -LiteralPath "$release/WebView2Loader.dll") {
        Copy-Item -LiteralPath "$release/WebView2Loader.dll" -Destination $portable.FullName
        $files += "$($portable.FullName)/WebView2Loader.dll"
    }
    @('@echo off','start "" "%~dp0TideTerm.exe" --portable') | Set-Content -Encoding ascii -LiteralPath "$($portable.FullName)/TideTerm-Portable.cmd"
    $files += "$($portable.FullName)/TideTerm-Portable.cmd"
    Copy-Item -LiteralPath "$release/bundle/nsis/$builtSetup" -Destination "$($output.FullName)/$setup"
    Copy-Item -LiteralPath "$release/bundle/nsis/$builtSetup.sig" -Destination "$($output.FullName)/$setup.sig"
    Compress-Archive -LiteralPath $files -DestinationPath "$($output.FullName)/$zip" -Force
    @($zip,$setup) | ForEach-Object {
        $hash = Get-FileHash -LiteralPath "$($output.FullName)/$_" -Algorithm SHA256
        "$($hash.Hash.ToLowerInvariant())  $_"
    } | Set-Content -Encoding ascii -LiteralPath "$($output.FullName)/SHA256SUMS.txt"
    $notesFile = "docs/release-notes/$version.md"
    $notes = if (Test-Path -LiteralPath $notesFile) { Get-Content -Raw -Encoding utf8 -LiteralPath $notesFile } else { "TideTerm $version" }
    & ./scripts/New-ReleaseManifest.ps1 -Directory $output.FullName -Version $version -Notes $notes
    Write-Output $output.FullName
    return
}
Invoke-ToolStep npm.cmd @('run','build')
if ($Action -eq 'test') {
    Invoke-ToolStep npm.cmd @('test')
    Invoke-ToolStep node @('tests/browser.mjs')
    Invoke-ToolStep cargo @('test','--locked','--manifest-path','src-tauri/Cargo.toml','--features','custom-protocol')
    return
}
Invoke-ToolStep cargo @('build','--locked','--manifest-path','src-tauri/Cargo.toml','--features','custom-protocol')
if ($Action -eq 'desktop-test') { Invoke-ToolStep npm.cmd @('run','test:desktop'); return }
if ($Action -eq 'phase118-test') { Invoke-ToolStep npm.cmd @('run','test:phase118'); return }
if ($Action -eq 'phase117-test') { Invoke-ToolStep npm.cmd @('run','test:phase117'); return }
if ($Action -eq 'phase119-test') { Invoke-ToolStep npm.cmd @('run','test:phase119'); return }
if ($Action -eq 'phase1110-test') { Invoke-ToolStep npm.cmd @('run','test:phase1110'); return }
if ($Action -eq 'phase120-test') { Invoke-ToolStep npm.cmd @('run','test:phase120'); return }
if ($Action -eq 'phase121-test') { Invoke-ToolStep npm.cmd @('run','test:phase121'); return }
if ($Action -eq 'phase130-test') { Invoke-ToolStep npm.cmd @('run','test:phase130'); return }
if ($Action -eq 'phase140-test') { Invoke-ToolStep npm.cmd @('run','test:phase140'); return }
if ($Action -eq 'phase150-test') { Invoke-ToolStep npm.cmd @('run','test:phase150'); return }
if ($Action -eq 'phase151-test') { Invoke-ToolStep npm.cmd @('run','test:phase151'); return }
if ($Action -eq 'stress1110') { Invoke-ToolStep npm.cmd @('run','test:stress1110'); return }
if ($Action -eq 'stress119') { Invoke-ToolStep npm.cmd @('run','test:stress119'); return }
if ($Action -eq 'stress117') { Invoke-ToolStep npm.cmd @('run','test:stress117'); return }
if ($Action -eq 'phase116-test') { Invoke-ToolStep npm.cmd @('run','test:phase116'); return }
if ($Action -eq 'phase115-test') { Invoke-ToolStep npm.cmd @('run','test:phase115'); return }
if ($Action -eq 'phase114-test') { Invoke-ToolStep npm.cmd @('run','test:phase114'); return }
if ($Action -eq 'phase113-test') { Invoke-ToolStep npm.cmd @('run','test:phase113'); return }
if ($Action -eq 'phase112-test') { Invoke-ToolStep npm.cmd @('run','test:phase112'); return }
if ($Action -eq 'phase111-test') { Invoke-ToolStep npm.cmd @('run','test:phase111'); return }
if ($Action -eq 'phase110-test') { Invoke-ToolStep npm.cmd @('run','test:phase110'); return }
if ($Action -eq 'phase105-test') { Invoke-ToolStep npm.cmd @('run','test:phase105'); return }
if ($Action -eq 'phase104-test') { Invoke-ToolStep npm.cmd @('run','test:phase104'); return }
if ($Action -eq 'phase103-test') { Invoke-ToolStep npm.cmd @('run','test:phase103'); return }
if ($Action -eq 'phase102-test') { Invoke-ToolStep npm.cmd @('run','test:phase102'); return }
if ($Action -eq 'phase100-test') { Invoke-ToolStep npm.cmd @('run','test:phase100'); return }
if ($Action -eq 'phase95-test') { Invoke-ToolStep npm.cmd @('run','test:phase95'); return }
if ($Action -in @('soak95-smoke','soak95-short','soak95-24','soak95-72')) {
    $mode = $Action.Substring(7)
    if ($mode -in @('smoke','short')) { $mode = "--$mode" }
    Invoke-ToolStep npm.cmd @('run','test:soak95','--',$mode)
    return
}
if ($Action -eq 'phase94r2-test') { Invoke-ToolStep npm.cmd @('run','test:phase94r2'); return }
if ($Action -eq 'phase94-test') { Invoke-ToolStep npm.cmd @('run','test:phase94'); return }
if ($Action -eq 'phase93-test') { Invoke-ToolStep npm.cmd @('run','test:phase93'); return }
if ($Action -eq 'phase92-test') { Invoke-ToolStep npm.cmd @('run','test:phase92'); return }
if ($Action -eq 'phase91r2-test') { Invoke-ToolStep npm.cmd @('run','test:phase91r2'); return }
if ($Action -eq 'phase91-test') { Invoke-ToolStep npm.cmd @('run','test:phase91'); return }
if ($Action -eq 'phase9-test') { Invoke-ToolStep npm.cmd @('run','test:phase9'); return }
if ($Action -in @('soak24','soak72')) { Invoke-ToolStep npm.cmd @('run','test:soak9','--',$Action.Substring(4)); return }
if ($Action -eq 'stress9') { Invoke-ToolStep npm.cmd @('run','test:stress9'); return }
if ($Action -eq 'phase8-test') { Invoke-ToolStep npm.cmd @('run','test:phase8'); return }
if ($Action -eq 'phase7-test') { Invoke-ToolStep npm.cmd @('run','test:phase7'); return }
if ($Action -eq 'phase61-test') { Invoke-ToolStep npm.cmd @('run','test:phase61'); return }
if ($Action -eq 'phase6-extra-test') { Invoke-ToolStep npm.cmd @('run','test:phase6-extra'); return }
if ($Action -eq 'phase6-test') { Invoke-ToolStep npm.cmd @('run','test:phase6'); return }
if ($Action -eq 'phase5-test') { Invoke-ToolStep npm.cmd @('run','test:phase5'); return }
if ($Action -eq 'phase4-test') { Invoke-ToolStep npm.cmd @('run','test:phase4'); return }
if ($Action -eq 'phase3-test') { Invoke-ToolStep npm.cmd @('run','test:phase3'); return }
if ($Action -eq 'phase2-test') { Invoke-ToolStep npm.cmd @('run','test:phase2'); return }
if ($Action -eq 'stress') { Invoke-ToolStep npm.cmd @('run','test:stress'); return }
if ($Action -eq 'run') { & "$PSScriptRoot/src-tauri/target/debug/tideterm.exe" }

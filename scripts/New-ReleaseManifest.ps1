param(
    [Parameter(Mandatory)][string]$Directory,
    [Parameter(Mandatory)][string]$Version,
    [string]$Notes = ''
)
$ErrorActionPreference = 'Stop'
if ($Version -notmatch '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$' -or
    ($Version.Split('.') | Where-Object { [long]$_ -gt 65535 })) {
    throw 'Only canonical Windows release versions are supported.'
}
$directoryPath = (Resolve-Path -LiteralPath $Directory).Path
$setup = "TideTerm_${Version}_x64-setup.exe"
$zip = "TideTerm_${Version}_x64.zip"
$setupPath = Join-Path $directoryPath $setup
$signaturePath = Join-Path $directoryPath "$setup.sig"
if ((Get-Item -LiteralPath $setupPath).VersionInfo.ProductVersion -ne $Version) {
    throw 'Installer version does not match the release.'
}
$signature = [IO.File]::ReadAllText($signaturePath).Trim()
if ($signature.Length -gt 4096) { throw 'Invalid updater signature length.' }
$decoded = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($signature))
$trusted = @($decoded -split '\r?\n' | Where-Object { $_ -like 'trusted comment:*' })
if ($trusted.Count -ne 1 -or ($trusted[0] -split "`t") -cnotcontains "version:$Version" -or
    ($trusted[0] -split "`t") -cnotcontains "file:$setup") {
    throw 'The updater signature must bind the exact installer name and version.'
}
$hashes = @(Get-Content -LiteralPath (Join-Path $directoryPath 'SHA256SUMS.txt'))
if ($hashes.Count -ne 2) { throw 'The release hash manifest must cover both packages.' }
foreach ($name in @($setup, $zip)) {
    $hash = (Get-FileHash -LiteralPath (Join-Path $directoryPath $name) -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($hashes -cnotcontains "$hash  $name") { throw "Release hash mismatch for $name" }
}
if ([string]::IsNullOrWhiteSpace($Notes)) { $Notes = "TideTerm $Version" }
$manifest = @{
    version = $Version
    notes = $Notes
    pub_date = [DateTimeOffset]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
    platforms = @{
        'windows-x86_64' = @{
            signature = $signature
            url = "https://github.com/pdbe361-png/TideTerm/releases/download/v$Version/$setup"
        }
    }
}
$json = $manifest | ConvertTo-Json -Depth 6
[IO.File]::WriteAllText((Join-Path $directoryPath 'latest.json'), $json, (New-Object Text.UTF8Encoding($false)))
Write-Output "Updater manifest ready for TideTerm $Version."

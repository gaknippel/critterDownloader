# Builds critterDownloader and publishes it as a GitHub release, where every installed copy picks it up on its next start.
#   .\ship.ps1 1.3.0 "what changed"
# Needs (once, on this PC): Rust, Node, gh logged in, the signing key + its password file in %USERPROFILE%\.tauri
# (critterdownloader.key, critterdownloader.key.password),
# and src-tauri\binaries\yt-dlp.exe + ffmpeg.exe (bundled into the installer).
param(
    [Parameter(Mandatory = $true)][string]$Version,
    [string]$Notes = ""
)
$ErrorActionPreference = "Stop"
$repo = "gaknippel/critterDownloader"
$root = $PSScriptRoot
$tauri = Join-Path $root "src-tauri"
$keyFile = Join-Path $env:USERPROFILE ".tauri\critterdownloader.key"
$passwordFile = "$keyFile.password"

if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version must look like 1.2.3" }
if (-not (Test-Path $keyFile)) { throw "Missing signing key $keyFile" }
if (-not (Test-Path $passwordFile)) { throw "Missing signing key password file $passwordFile" }
foreach ($bin in "yt-dlp.exe", "ffmpeg.exe") {
    if (-not (Test-Path (Join-Path $tauri "binaries\$bin"))) { throw "Missing src-tauri\binaries\$bin (it's bundled into the installer)" }
}

# files are written without a BOM: the json parsers on the other end don't accept one
function Set-Text($path, $text) { [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding $false)) }
function Set-Version($path, $pattern, $replacement) {
    $text = [IO.File]::ReadAllText($path)
    $new = [regex]::new($pattern, 'Multiline').Replace($text, $replacement, 1)
    if ($new -eq $text -and $text -notmatch [regex]::Escape($Version)) { throw "Couldn't set the version in $path" }
    Set-Text $path $new
}

Write-Host "== version $Version"
Set-Version (Join-Path $tauri "tauri.conf.json") '"version": "[^"]*"' "`"version`": `"$Version`""
Set-Version (Join-Path $tauri "Cargo.toml") '^version = "[^"]*"' "version = `"$Version`""
Set-Version (Join-Path $root "package.json") '"version": "[^"]*"' "`"version`": `"$Version`""

Write-Host "== installer"
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content $keyFile -Raw
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = (Get-Content $passwordFile -Raw).Trim()
Push-Location $root
try {
    # --ci: never prompt; the key password comes from the env var above
    npm run tauri build -- --ci
    if ($LASTEXITCODE -ne 0) { throw "app build failed" }
} finally {
    Pop-Location
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY, Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD
}
$installer = Join-Path $tauri "target\release\bundle\msi\critterDownloader_${Version}_x64_en-US.msi"
if (-not (Test-Path "$installer.sig")) { throw "No signed installer at $installer" }

Write-Host "== release v$Version"
gh release create "v$Version" $installer --repo $repo --title "v$Version" --notes $Notes
if ($LASTEXITCODE -ne 0) { throw "gh release create failed" }
$installerName = Split-Path $installer -Leaf
$manifest = [ordered]@{
    version   = $Version
    notes     = $Notes
    pub_date  = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
    platforms = @{ "windows-x86_64" = @{
        signature = (Get-Content "$installer.sig" -Raw).Trim()
        url       = "https://github.com/$repo/releases/download/v$Version/$installerName"
    } }
}
$json = $manifest | ConvertTo-Json -Depth 5
$manifestFile = Join-Path $env:TEMP "latest.json"
Set-Text $manifestFile $json
gh release upload "v$Version" $manifestFile --repo $repo --clobber
if ($LASTEXITCODE -ne 0) { throw "uploading latest.json failed" }
# copies older than this updater (1.2.3 and before) read latest.json from the repo's main branch to say an update exists
Set-Text (Join-Path $root "latest.json") $json

Write-Host "== done: v$Version is live. Installed copies offer it on their next start."
Write-Host "   commit and push the version bump + latest.json so older copies see it too."

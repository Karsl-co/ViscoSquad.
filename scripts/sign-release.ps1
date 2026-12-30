param([switch]$UseExistingBuild)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
$config = Get-Content src-tauri\tauri.conf.json -Raw -Encoding UTF8 | ConvertFrom-Json
$v = $config.version
if ($v -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid version' }
if (!(Test-Path node_modules\.bin\tauri.cmd)) { throw 'Run npm ci first.' }
if (!$UseExistingBuild) {
    & npm.cmd run tauri:build
    if ($LASTEXITCODE) { throw 'Build failed' }
}
$dir = Join-Path $env:LOCALAPPDATA 'ViscoSquadSigning'
$key = Join-Path $dir 'viscosquad.key'
if ((Get-Content "$key.pub" -Raw).Trim() -cne $config.plugins.updater.pubkey) { throw 'Public key mismatch' }
$release = 'src-tauri\target\x86_64-pc-windows-msvc\release'
$app = Get-Item "$release\viscosquad-launcher.exe"
if ($app.VersionInfo.ProductVersion -ne $v) { throw 'The executable version differs from tauri.conf.json.' }
$files = @("$release\bundle\nsis\ViscoSquad_${v}_x64-setup.exe", "$release\bundle\msi\ViscoSquad_${v}_x64_en-US.msi")
$out = Join-Path (Split-Path (Get-Location)) "ViscoSquad-release\v$v"
New-Item -Type Directory -Path $out -Force | Out-Null
try {
    $env:TAURI_SIGNING_PRIVATE_KEY_PATH = $key
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = [Net.NetworkCredential]::new('', (Get-Content "$dir\password.dpapi" | ConvertTo-SecureString)).Password
    foreach ($file in $files) {
        if (!(Test-Path $file)) { throw "Missing $file" }
        & node_modules\.bin\tauri.cmd signer sign --app-version $v $file | Out-Null
        if ($LASTEXITCODE) { throw 'Signature failed' }
        Copy-Item $file,"$file.sig" -Destination $out -Force
    }
} finally {
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD,Env:TAURI_SIGNING_PRIVATE_KEY_PATH -ErrorAction SilentlyContinue
}
& node scripts\publish-release.mjs
if ($LASTEXITCODE) { throw 'Validation failed' }
Copy-Item "$release\viscosquad-launcher.exe" -Destination "$out\..\ViscoSquad.exe" -Force
Copy-Item $files -Destination "$out\.." -Force
Write-Host "Signed files: $out"

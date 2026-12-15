$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
& (Join-Path $root 'package-vsix.ps1')

$pkg = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$vsix = Join-Path $root "$($pkg.name)-$($pkg.version).vsix"
$ideCmd = "$env:LOCALAPPDATA\Programs\Antigravity IDE\bin\antigravity-ide.cmd"

if (-not (Test-Path $ideCmd)) {
  throw "Antigravity IDE CLI not found at: $ideCmd"
}

# Remove standalone local.mesh-viewer-ide if present to avoid duplicate default .stl/.3mf custom editor
$prevEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$installed = & $ideCmd --list-extensions 2>&1 | ForEach-Object { "$_" }
if ($installed -contains 'local.mesh-viewer-ide') {
  Write-Output "Removing standalone local.mesh-viewer-ide (now built into $($pkg.name))..."
  & $ideCmd --uninstall-extension local.mesh-viewer-ide 2>&1 | Out-Null
}

& $ideCmd --install-extension $vsix --force
$installCode = $LASTEXITCODE
$ErrorActionPreference = $prevEap
if ($installCode -ne 0) {
  exit $installCode
}

Write-Output "Installed $($pkg.name) v$($pkg.version). Press Ctrl+Shift+P -> 'Developer: Reload Window' in Antigravity IDE."

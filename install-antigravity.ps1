$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
& (Join-Path $root 'package-vsix.ps1')

$pkg = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$vsix = Join-Path $root "$($pkg.name)-$($pkg.version).vsix"
$ideCmd = "$env:LOCALAPPDATA\Programs\Antigravity IDE\bin\antigravity-ide.cmd"

if (-not (Test-Path $ideCmd)) {
  throw "Không tìm thấy Antigravity IDE CLI tại: $ideCmd"
}

& $ideCmd --install-extension $vsix --force
if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}

Write-Output "Đã cài đặt xong $($pkg.name) v$($pkg.version). Bấm Ctrl+Shift+P -> 'Developer: Reload Window' trong Antigravity IDE để áp dụng."

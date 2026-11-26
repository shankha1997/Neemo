# Copies the dev tunnel CLI (code-tunnel.exe) from a local VS Code or Cursor installation
# into bin\, where Neemo looks for it. Needed only for public links.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\get-tunnel-cli.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\get-tunnel-cli.ps1 -Source "C:\path\to\code-tunnel.exe"

param(
  [string]$Source,
  [string]$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
)

$ErrorActionPreference = 'Stop'

$candidates = @(
  (Join-Path $env:LOCALAPPDATA 'Programs\Microsoft VS Code\bin\code-tunnel.exe'),
  (Join-Path $env:ProgramFiles 'Microsoft VS Code\bin\code-tunnel.exe'),
  (Join-Path $env:LOCALAPPDATA 'Programs\Microsoft VS Code Insiders\bin\code-tunnel-insiders.exe'),
  (Join-Path $env:LOCALAPPDATA 'Programs\cursor\resources\app\bin\code-tunnel.exe'),
  (Join-Path $env:LOCALAPPDATA 'Programs\cursor\bin\code-tunnel.exe')
)
if ($Source) { $candidates = @($Source) }

$found = $candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
if (-not $found) {
  Write-Host 'code-tunnel.exe was not found in:' -ForegroundColor Yellow
  $candidates | ForEach-Object { Write-Host "  $_" }
  Write-Host ''
  Write-Host 'Install Visual Studio Code, or download its standalone CLI for Windows x64 from'
  Write-Host 'https://code.visualstudio.com/download and run this script again with'
  Write-Host '  -Source "<path to the unzipped code.exe>"'
  exit 1
}

$binDir = Join-Path $Root 'bin'
New-Item -ItemType Directory -Force -Path $binDir | Out-Null
$target = Join-Path $binDir 'code-tunnel.exe'
Copy-Item -LiteralPath $found -Destination $target -Force

$version = (Get-Item -LiteralPath $target).VersionInfo.FileVersion
Write-Host "Copied $found"
Write-Host "    to $target (version $version)" -ForegroundColor Green

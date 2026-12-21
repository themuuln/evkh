# evkh installer for Windows (PowerShell 5.1 & 7+).
# Usage:
#   irm https://raw.githubusercontent.com/themuuln/evkh/main/install.ps1 | iex
#   .\install.ps1 [-Ref main] [-InstallDir "$env:LOCALAPPDATA\evkh"] [-Uninstall]
[CmdletBinding()]
param(
  [string]$Ref = "main",
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "evkh"),
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
$RepoUrl = "https://github.com/themuuln/evkh"
$BinDir = Join-Path $InstallDir "bin"

if ($Uninstall) {
  if (Test-Path $InstallDir) {
    Remove-Item -Recurse -Force $InstallDir
  }
  Write-Host "evkh uninstalled from $InstallDir"
  exit 0
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "Node.js (>= 20 with Bun, or >= 22.18 standalone) is required. Install via: winget install OpenJS.NodeJS.LTS"
}

$nodeVer = (node -p "process.versions.node").Trim()
$parts = $nodeVer.Split(".")
$major = [int]$parts[0]
$minor = [int]$parts[1]
$hasBun = [bool](Get-Command bun -ErrorAction SilentlyContinue)

if ($major -lt 20) {
  throw "Node.js $nodeVer is too old (need >= 20 with Bun, or >= 22.18 standalone)."
}
if (-not $hasBun -and ($major -lt 22 -or ($major -eq 22 -and $minor -lt 18))) {
  throw "Node.js $nodeVer lacks stripTypeScriptTypes; upgrade to Node >= 22.18 or install Bun."
}

$tmpRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("evkh-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $tmpRoot | Out-Null

try {
  Write-Host "Installing evkh ($Ref) -> $InstallDir"
  if (Get-Command git -ErrorAction SilentlyContinue) {
    $srcDir = Join-Path $tmpRoot "src"
    git clone --depth 1 --branch $Ref "$RepoUrl.git" $srcDir | Out-Null
  } else {
    $zipPath = Join-Path $tmpRoot "evkh.zip"
    try {
      Invoke-WebRequest -UseBasicParsing -Uri "$RepoUrl/archive/refs/heads/$Ref.zip" -OutFile $zipPath
    } catch {
      Invoke-WebRequest -UseBasicParsing -Uri "$RepoUrl/archive/refs/tags/$Ref.zip" -OutFile $zipPath
    }
    $extractDir = Join-Path $tmpRoot "extract"
    Expand-Archive -Path $zipPath -DestinationPath $extractDir -Force
    $srcDir = (Get-ChildItem -Path $extractDir -Directory | Select-Object -First 1).FullName
  }

  if (Test-Path $InstallDir) {
    Remove-Item -Recurse -Force $InstallDir
  }
  $parent = Split-Path -Parent $InstallDir
  if (-not (Test-Path $parent)) {
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
  }
  Move-Item -Path $srcDir -Destination $InstallDir

  Push-Location $InstallDir
  try {
    node scripts/build.mjs
  } finally {
    Pop-Location
  }

  New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
  $cliJs = Join-Path $InstallDir "dist\cli.js"

  $cmdShim = "@echo off`r`nnode `"$cliJs`" %*`r`n"
  Set-Content -Path (Join-Path $BinDir "evkh.cmd") -Value $cmdShim -Encoding ASCII

  $psShim = "& node `"$cliJs`" @args`r`n"
  Set-Content -Path (Join-Path $BinDir "evkh.ps1") -Value $psShim -Encoding UTF8

  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if (-not $userPath) { $userPath = "" }
  if ($userPath -notlike "*$BinDir*") {
    $newPath = if ($userPath.Trim()) { "$userPath;$BinDir" } else { $BinDir }
    [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
    Write-Host "Added $BinDir to your User PATH (restart your terminal to pick it up)."
  }

  $version = & node $cliJs --version
  Write-Host "`nInstalled evkh v$version"
  & node $cliJs doctor
  Write-Host "`nNext step: run ``evkh detect`` then ``evkh install <harness> --dry-run``"
} finally {
  if (Test-Path $tmpRoot) {
    Remove-Item -Recurse -Force $tmpRoot
  }
}

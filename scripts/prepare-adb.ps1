$ErrorActionPreference = 'Stop'
$rootPath = Split-Path -Parent $PSScriptRoot
$toolsPath = Join-Path $rootPath 'tools'
New-Item -ItemType Directory -Path $toolsPath -Force | Out-Null
$zipPath = Join-Path $toolsPath 'platform-tools.zip'
Invoke-WebRequest -Uri 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip' -OutFile $zipPath
Expand-Archive -LiteralPath $zipPath -DestinationPath $toolsPath -Force
Remove-Item -LiteralPath $zipPath
& (Join-Path $toolsPath 'platform-tools/adb.exe') version

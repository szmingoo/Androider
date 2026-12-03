param([string]$ToolsPath = '')
$ErrorActionPreference = 'Stop'
if (-not $ToolsPath) { $ToolsPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'tools/android-build' }
New-Item -ItemType Directory -Path $ToolsPath -Force | Out-Null
$packages = @(
    @{ Name='build-tools.zip'; Url='https://dl.google.com/android/repository/build-tools_r35_windows.zip'; Sha1='af059bb67cf7786f45ee0db85e2d24985df1b4b6'; Ready='android-15/aapt2.exe' },
    @{ Name='platform.zip'; Url='https://dl.google.com/android/repository/platform-35_r02.zip'; Sha1='0bb560a90a7a2cbd0dd8348224d518b638fe7949'; Ready='android-35/android.jar' }
)
foreach ($package in $packages) {
    if (Test-Path -LiteralPath (Join-Path $ToolsPath $package.Ready)) { continue }
    $archive = Join-Path $ToolsPath $package.Name
    if ((-not (Test-Path -LiteralPath $archive)) -or (Get-FileHash -LiteralPath $archive -Algorithm SHA1).Hash.ToLower() -ne $package.Sha1) {
        Invoke-WebRequest -Uri $package.Url -OutFile $archive
    }
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA1).Hash.ToLower() -ne $package.Sha1) { throw "Android SDK checksum mismatch: $archive" }
    Expand-Archive -LiteralPath $archive -DestinationPath $ToolsPath -Force
}
Write-Output "Android build tools ready: $ToolsPath"

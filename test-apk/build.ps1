param(
    [string]$JdkPath = 'D:\software\DataGrip 2026.3\jbr',
    [string]$ToolsPath = '',
    [string]$OutputPath = ''
)
$ErrorActionPreference = 'Stop'
$projectRoot = $PSScriptRoot
if (-not $ToolsPath) { $ToolsPath = Join-Path (Split-Path -Parent $projectRoot) 'tools/android-build' }
$manifestPath = Join-Path $projectRoot 'AndroidManifest.xml'
if (-not $OutputPath) {
    $manifest = [xml](Get-Content -LiteralPath $manifestPath -Raw)
    $version = $manifest.DocumentElement.GetAttribute('versionName', 'http://schemas.android.com/apk/res/android')
    $OutputPath = Join-Path (Split-Path -Parent $projectRoot) "release/Androider-TestLab-$version.apk"
}
$androidJar = Join-Path $ToolsPath 'android-35/android.jar'
$buildTools = Join-Path $ToolsPath 'android-15'
$java = Join-Path $JdkPath 'bin/java.exe'
$javac = Join-Path $JdkPath 'bin/javac.exe'
$keytool = Join-Path $JdkPath 'bin/keytool.exe'
foreach ($file in @($java, $javac, $keytool, $androidJar, (Join-Path $buildTools 'aapt2.exe'))) {
    if (-not (Test-Path -LiteralPath $file)) { throw "Missing build tool: $file" }
}
function Invoke-Checked([string]$Executable, [string[]]$Arguments) {
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Build command failed: $Executable" }
}
$buildRoot = Join-Path $projectRoot 'build'
$generated = Join-Path $buildRoot 'generated'
$classes = Join-Path $buildRoot 'classes'
$dex = Join-Path $buildRoot 'dex'
if (Test-Path -LiteralPath $classes) {
    $buildItem = Get-Item -LiteralPath $buildRoot
    $classItem = Get-Item -LiteralPath $classes
    if (($buildItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or ($classItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $classItem.FullName -ne (Join-Path $projectRoot 'build/classes')) { throw 'Unexpected APK classes directory' }
    Remove-Item -LiteralPath $classItem.FullName -Recurse -Force
}
foreach ($directory in @($buildRoot, $generated, $classes, $dex, (Split-Path -Parent $OutputPath))) { New-Item -ItemType Directory -Path $directory -Force | Out-Null }
$resources = Join-Path $buildRoot 'resources.zip'
$unsigned = Join-Path $buildRoot 'unsigned.apk'
$aligned = Join-Path $buildRoot 'aligned.apk'
Invoke-Checked (Join-Path $buildTools 'aapt2.exe') @('compile', '--dir', (Join-Path $projectRoot 'res'), '-o', $resources)
Invoke-Checked (Join-Path $buildTools 'aapt2.exe') @('link', '-I', $androidJar, '--manifest', $manifestPath, '--java', $generated, '-o', $unsigned, $resources)
$sources = @(Get-ChildItem -LiteralPath (Join-Path $projectRoot 'src'),$generated -Filter '*.java' -Recurse | ForEach-Object { $_.FullName })
$bootClasspath = (Join-Path $buildTools 'core-lambda-stubs.jar') + ';' + $androidJar
Invoke-Checked $javac (@('-J-Duser.language=en', '-encoding', 'UTF-8', '-source', '8', '-target', '8', '-bootclasspath', $bootClasspath, '-d', $classes) + $sources)
$classJar = Join-Path $buildRoot 'classes.jar'
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.IO.Compression
$classStream = [System.IO.File]::Open($classJar, [System.IO.FileMode]::Create)
$classArchive = New-Object System.IO.Compression.ZipArchive($classStream, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    Get-ChildItem -LiteralPath $classes -Filter '*.class' -Recurse | ForEach-Object {
        $relative = $_.FullName.Substring($classes.Length + 1).Replace('\', '/')
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($classArchive, $_.FullName, $relative) | Out-Null
    }
} finally { $classArchive.Dispose(); $classStream.Dispose() }
Invoke-Checked $java @('-cp', (Join-Path $buildTools 'lib/d8.jar'), 'com.android.tools.r8.D8', '--lib', $androidJar, '--min-api', '23', '--output', $dex, $classJar)
$apkArchive = [System.IO.Compression.ZipFile]::Open($unsigned, [System.IO.Compression.ZipArchiveMode]::Update)
try { [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($apkArchive, (Join-Path $dex 'classes.dex'), 'classes.dex') | Out-Null }
finally { $apkArchive.Dispose() }
Invoke-Checked (Join-Path $buildTools 'zipalign.exe') @('-f', '4', $unsigned, $aligned)
$keystore = Join-Path $projectRoot 'debug.keystore'
if (-not (Test-Path -LiteralPath $keystore)) {
    Invoke-Checked $keytool @('-genkeypair', '-keystore', $keystore, '-storepass', 'android', '-keypass', 'android', '-alias', 'androider', '-dname', 'CN=Androider Test Lab, O=Local Development, C=CN', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000')
}
Invoke-Checked $java @('-jar', (Join-Path $buildTools 'lib/apksigner.jar'), 'sign', '--ks', $keystore, '--ks-key-alias', 'androider', '--ks-pass', 'pass:android', '--key-pass', 'pass:android', '--out', $OutputPath, $aligned)
Invoke-Checked $java @('-jar', (Join-Path $buildTools 'lib/apksigner.jar'), 'verify', '--verbose', $OutputPath)
Get-Item -LiteralPath $OutputPath | Select-Object FullName,Length

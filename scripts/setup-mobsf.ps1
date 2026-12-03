$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$dataRoot = Join-Path $env:APPDATA 'Androider'
New-Item -ItemType Directory -Path $dataRoot -Force | Out-Null
$serviceEnv = Join-Path $dataRoot 'mobsf-service.env'
if (-not (Test-Path -LiteralPath $serviceEnv)) {
    $randomBytes = New-Object byte[] 32
    $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $generator.GetBytes($randomBytes) } finally { $generator.Dispose() }
    $serviceKey = ([BitConverter]::ToString($randomBytes)).Replace('-', '').ToLowerInvariant()
    [IO.File]::WriteAllText($serviceEnv, "ANDROIDER_MOBSF_API_KEY=$serviceKey`n", [Text.UTF8Encoding]::new($false))
}
& docker compose --env-file $serviceEnv -f (Join-Path $projectRoot 'docker-compose.mobsf.yml') up -d
if ($LASTEXITCODE -ne 0) { throw 'MobSF 部署失败，请检查 Docker 是否已启动。' }
Write-Output 'MobSF 服务地址：http://127.0.0.1:18000'
Write-Output '本机连接凭据已保存，Androider 首次打开安全扫描时会自动导入并加密保存。'

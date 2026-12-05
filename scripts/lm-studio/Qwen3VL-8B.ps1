param(
    [ValidateRange(1, 262144)]
    [int]$ContextLength = 32768,
    [ValidateRange(1, 2147483647)]
    [int]$Parallel = 1,
    [ValidateRange(1, 2147483647)]
    [int]$EvalBatchSize = 2048,
    [ValidateRange(1, 2147483647)]
    [int]$PhysicalBatchSize = 512,
    [bool]$FlashAttention = $true,
    [bool]$OffloadKvCacheToGpu = $true,
    [ValidateRange(1, 65535)]
    [int]$Port = 1234,
    [ValidateSet('0.0.0.0', '127.0.0.1')]
    [string]$BindAddress = '127.0.0.1'
)

$ErrorActionPreference = 'Stop'
$lms = Join-Path $env:USERPROFILE '.lmstudio\bin\lms.exe'
$model = 'qwen3-vl-8b-instruct'

if (-not (Test-Path -LiteralPath $lms -PathType Leaf)) {
    throw "LM Studio CLI was not found at $lms"
}
if ($PhysicalBatchSize -gt $EvalBatchSize) {
    throw 'PhysicalBatchSize must be at most EvalBatchSize.'
}

$server = & $lms server status --json
if ($LASTEXITCODE -ne 0) {
    throw 'Could not check the LM Studio server status.'
}
$server = $server | ConvertFrom-Json
if (-not $server.running) {
    & $lms server start --port $Port --bind $BindAddress
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not start the LM Studio server.'
    }
} elseif ($server.port -ne $Port) {
    throw "LM Studio is already listening on port $($server.port). Use that port or stop the existing server first."
}

$baseUrl = "http://127.0.0.1:$Port"
$headers = @{}
if ($env:LM_API_TOKEN) {
    $headers.Authorization = "Bearer $env:LM_API_TOKEN"
}
$settings = @{
    context_length           = $ContextLength
    parallel                 = $Parallel
    eval_batch_size          = $EvalBatchSize
    physical_batch_size      = $PhysicalBatchSize
    flash_attention          = $FlashAttention
    offload_kv_cache_to_gpu  = $OffloadKvCacheToGpu
    speculative_draft_mtp    = $false
    speculative_draft_simple = $false
}

$catalog = Invoke-RestMethod "$baseUrl/api/v1/models" -Headers $headers -TimeoutSec 10
$entry = $catalog.models | Where-Object key -eq $model | Select-Object -First 1
if (-not $entry -or -not $entry.capabilities.vision) {
    throw "A vision-enabled copy of $model is required in LM Studio."
}
$loaded = $entry.loaded_instances | Where-Object id -eq $model | Select-Object -First 1
$changed = $settings.Keys | Where-Object { $loaded.config.$_ -ne $settings[$_] }

if (-not $loaded -or $changed) {
    if ($loaded) {
        & $lms unload $model
        if ($LASTEXITCODE -ne 0) {
            throw "Could not unload $model to apply the requested parameters."
        }
    }
    $body = $settings + @{ model = $model; echo_load_config = $true }
    $result = Invoke-RestMethod "$baseUrl/api/v1/models/load" -Method Post -Headers $headers -ContentType 'application/json' -Body ($body | ConvertTo-Json -Compress) -TimeoutSec 180
    if ($result.status -ne 'loaded') {
        throw "LM Studio did not report that $model was loaded."
    }
    $effective = $result.load_config
} else {
    $effective = $loaded.config
}

Write-Host "Model: $model"
Write-Host "API: $baseUrl/v1"
$settings.Keys | Sort-Object | ForEach-Object {
    Write-Host ('{0}: {1}' -f $_, $effective.$_)
}

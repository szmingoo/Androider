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

function Invoke-LmsCommand {
    param([string[]]$LmsArgs)
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $lms @LmsArgs 2>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.ToString() } else { $_ }
        }
    } finally {
        $ErrorActionPreference = $previous
    }
}

if (-not (Test-Path -LiteralPath $lms -PathType Leaf)) {
    throw "LM Studio CLI was not found at $lms"
}
if ($PhysicalBatchSize -gt $EvalBatchSize) {
    throw 'PhysicalBatchSize must be at most EvalBatchSize.'
}

$server = Invoke-LmsCommand -LmsArgs @('server', 'status', '--json')
if ($LASTEXITCODE -ne 0) {
    throw 'Could not check the LM Studio server status.'
}
$server = ($server -join "`n") | ConvertFrom-Json
if (-not $server.running) {
    Invoke-LmsCommand -LmsArgs @('server', 'start', '--port', "$Port", '--bind', $BindAddress) | Out-Host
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
if (-not $entry) {
    # Not found by exact key: try to match a vision-capable qwen3-vl-8b variant.
    $entry = $catalog.models | Where-Object {
        $_.key -match 'qwen3[-_.]?vl[-_.]?8b' -and $_.capabilities.vision
    } | Select-Object -First 1
    if ($entry) { $model = $entry.key }
}
if (-not $entry) {
    $available = ($catalog.models | ForEach-Object { $_.key }) -join ', '
    throw "$model was not found in LM Studio. Available: $available"
}
if (-not $entry.capabilities.vision) {
    throw "$model has no vision capability. Make sure the mmproj file (mmproj-Qwen3-VL-8B-Instruct-F16.gguf) is downloaded and in the same model folder."
}

$loaded = $entry.loaded_instances | Where-Object id -eq $model | Select-Object -First 1
$changed = $settings.Keys | Where-Object { $loaded.config.$_ -ne $settings[$_] }

if (-not $loaded -or $changed) {
    if ($loaded) {
        Invoke-LmsCommand -LmsArgs @('unload', $model) | Out-Host
        if ($LASTEXITCODE -ne 0) {
            throw 'Could not unload the model to apply the requested parameters.'
        }
    }
    $body = $settings + @{ model = $model; echo_load_config = $true }
    $result = Invoke-RestMethod "$baseUrl/api/v1/models/load" -Method Post -Headers $headers -ContentType 'application/json' -Body ($body | ConvertTo-Json -Compress) -TimeoutSec 180
    if ($result.status -ne 'loaded') {
        throw 'LM Studio did not report that the model was loaded.'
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

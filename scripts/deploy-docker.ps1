#Requires -Version 5.1
[CmdletBinding()]
param(
    [ValidateRange(15, 600)][int]$ReadyTimeout = 120,
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$stateDirectory = Join-Path $root '.workbuddy/docker-local'
$credentialsFile = Join-Path $stateDirectory 'credentials.json'
$docker = (Get-Command docker.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$context = 'desktop-linux'
$services = @(
    @{ Title='PostgreSQL'; Name='appauto-postgres'; Project='appauto'; Compose='docker-compose.yml'; Service='postgres'; Port=15432; Internal=5432
       Key='APPAUTO_DB_PASSWORD'; ContainerKey='POSTGRES_PASSWORD'; Image='postgres:16-alpine'; Volume='appauto-postgres16-data'; Destination='/var/lib/postgresql/data' }
    @{ Title='MobSF'; Name='appauto-mobsf'; Project='appauto-security'; Compose='docker-compose.mobsf.yml'; Service='mobsf'; Port=18000; Internal=8000
       Key='APPAUTO_MOBSF_API_KEY'; ContainerKey='MOBSF_API_KEY'; Image='opensecurity/mobile-security-framework-mobsf:v4.6.4'; Volume='appauto-security_appauto-mobsf-data'; Destination='/home/mobsf/.MobSF' }
    @{ Title='MinIO'; Name='appauto-minio'; Project='appauto-storage'; Compose='docker-compose.minio.yml'; Service='minio'; Port=19092; Internal=9000
       Key='APPAUTO_MINIO_SECRET'; ContainerKey='MINIO_ROOT_PASSWORD'; Image='cgr.dev/chainguard/minio@sha256:aea6c163749e1caca37f907976dcf337177ddf5f558808f2aa591618fd3a6eef'; Volume='appauto-minio-data'; Destination='/data' }
    @{ Title='Scanner'; Name='appauto-service'; Project='appauto-scan'; Compose='docker-compose.scan.yml'; Service='scanner'; Port=8090; Internal=8090
       Key='SCAN_SERVICE_TOKEN'; ContainerKey='SCAN_SERVICE_TOKEN'; Image='appauto-service:1'; Build=$true }
    @{ Title='TestLab'; Name='appauto-testlab'; Project='appauto-testlab'; Compose='docker-compose.testlab.yml'; Service='testlab'; Port=8765; Internal=8765
       Key='TESTLAB_INITIAL_PASSWORD'; ContainerKey='TESTLAB_INITIAL_PASSWORD'; Image='appauto-testlab:local'; LegacyImage='appauto-testlab-testlab'; Volume='appauto-testlab-data'; Destination='/data'; Build=$true }
)

function Invoke-Docker([string[]]$Arguments) {
    & $docker --context $context @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Docker command failed: $($Arguments[0])" }
}

function Get-Engine() {
    $output = & $docker --context $context info --format '{{.OSType}}' 2>$null
    if ($LASTEXITCODE -eq 0) { return ($output -join '').Trim() }
}

function Wait-For([string]$Title, [scriptblock]$Probe) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        try { & $Probe; return }
        catch { $message = $_.Exception.Message }
        Start-Sleep -Seconds 2
    } while ($timer.Elapsed.TotalSeconds -lt $ReadyTimeout)
    throw "${Title}: $message"
}

function Open-Engine() {
    $engine = Get-Engine
    if (-not $engine -and -not $CheckOnly) {
        $install = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $docker))
        $desktop = Join-Path $install 'Docker Desktop.exe'
        if (-not (Test-Path -LiteralPath $desktop -PathType Leaf)) {
            $desktop = Join-Path $env:LOCALAPPDATA 'Programs/DockerDesktop/Docker Desktop.exe'
        }
        if ((Test-Path -LiteralPath $desktop -PathType Leaf) -and -not (Get-Process 'Docker Desktop' -ErrorAction SilentlyContinue)) {
            Write-Host 'Starting Docker Desktop...'
            Start-Process -FilePath $desktop -WindowStyle Hidden
        }
        Wait-For 'Docker Desktop' {
            if (-not (Get-Engine)) { throw 'Start Docker Desktop and wait for its Linux engine.' }
        }
        $engine = Get-Engine
    }
    if ($engine -ne 'linux') { throw 'The Docker Desktop Linux engine (desktop-linux) is unavailable.' }
    Invoke-Docker @('compose', 'version') | Out-Null
}

function Get-Container($Spec) {
    $id = Invoke-Docker @('ps', '-a', '--filter', "name=^/$($Spec.Name)$", '--format', '{{.ID}}')
    if (-not $id) { return }
    $container = (Invoke-Docker @('inspect', '--type', 'container', '--format', '{{json .}}', $id) -join '') | ConvertFrom-Json
    $portKey = "$($Spec.Internal)/tcp"
    $binding = @($container.HostConfig.PortBindings.$portKey | Where-Object {
        $_.HostPort -eq [string]$Spec.Port -and $_.HostIp -in @('127.0.0.1', '0.0.0.0', '')
    })
    $image = $container.Config.Image
    if (($image -ne $Spec.Image -and $image -ne $Spec.LegacyImage) -or $binding.Count -ne 1) {
        throw "Container $($Spec.Name) already exists with unexpected image or port bindings."
    }
    if ($Spec.Volume -and -not ($container.Mounts | Where-Object {
        $_.Type -eq 'volume' -and $_.Destination -eq $Spec.Destination -and $_.Name -eq $Spec.Volume
    })) {
        throw "Container $($Spec.Name) does not use the expected data volume $($Spec.Volume)."
    }
    return $container
}

function Get-ContainerValue($Container, [string]$Key) {
    $prefix = "$Key="
    $entry = $Container.Config.Env | Where-Object { $_.StartsWith($prefix, [StringComparison]::Ordinal) } | Select-Object -First 1
    if ($entry) { return $entry.Substring($prefix.Length) }
}

function New-Secret([int]$Length) {
    $bytes = New-Object byte[] $Length
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $random.GetBytes($bytes) }
    finally { $random.Dispose() }
    return ([BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
}

function Save-Credentials($Secrets) {
    $temporary = Join-Path $stateDirectory ([guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllText($temporary, ($Secrets | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
        if ([IO.File]::Exists($credentialsFile)) { [IO.File]::Replace($temporary, $credentialsFile, [NullString]::Value) }
        else { [IO.File]::Move($temporary, $credentialsFile) }
    } finally {
        if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
    }
}

function Get-DatabasePasswordForExistingVolume() {
    $envFile = Join-Path $root '.env'
    if (Test-Path -LiteralPath $envFile -PathType Leaf) {
        foreach ($line in (Get-Content -LiteralPath $envFile)) {
            if ($line -match '^APPAUTO_DB_PASSWORD=([A-Za-z0-9_-]+)$') { return $Matches[1] }
        }
    }
    throw 'PostgreSQL data already exists. Set APPAUTO_DB_PASSWORD to its current password and run again.'
}

function Resolve-Credential($Spec, $Container, $Secrets) {
    if ($Container) {
        $existing = Get-ContainerValue $Container $Spec.ContainerKey
        if ($existing) { return $existing }
        if ($Spec.Service -eq 'testlab') { return '123456' }
        throw "Container $($Spec.Name) has no $($Spec.ContainerKey) value."
    }
    $supplied = [Environment]::GetEnvironmentVariable($Spec.Key, 'Process')
    if ($supplied) { return $supplied }
    if ($Secrets[$Spec.Key]) { return [string]$Secrets[$Spec.Key] }
    if ($Spec.Service -eq 'testlab') { return '123456' }
    if ($Spec.Service -eq 'postgres') {
        $volumes = Invoke-Docker @('volume', 'ls', '--filter', "name=$($Spec.Volume)", '--format', '{{.Name}}')
        if ($volumes -contains $Spec.Volume) { return Get-DatabasePasswordForExistingVolume }
    }
    if ($Spec.Service -eq 'mobsf') { return New-Secret 32 }
    return New-Secret 24
}

function Start-ServiceContainer($Spec, $Container, [string]$Secret) {
    if ($Container) {
        if (-not $Container.State.Running) { Invoke-Docker @('start', $Spec.Name) | Out-Null }
        return
    }
    $variables = @{ APPAUTO_BIND_ADDRESS='127.0.0.1' }
    $variables[$Spec.Key] = $Secret
    if ($Spec.Service -eq 'postgres') {
        $variables.APPAUTO_DB_VOLUME = $Spec.Volume
        $variables.APPAUTO_DB_VOLUME_EXTERNAL = 'false'
    }
    $previous = @{}
    try {
        foreach ($key in $variables.Keys) {
            $previous[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
            [Environment]::SetEnvironmentVariable($key, $variables[$key], 'Process')
        }
        $arguments = @('compose', '--project-directory', $root, '-p', $Spec.Project, '-f', (Join-Path $root $Spec.Compose),
                       'up', '-d', '--no-recreate')
        if ($Spec.Build) { $arguments += '--build' }
        Invoke-Docker ($arguments + $Spec.Service) | Out-Null
    } finally {
        foreach ($key in $previous.Keys) { [Environment]::SetEnvironmentVariable($key, $previous[$key], 'Process') }
    }
}

function Test-ServiceContainer($Spec, [string]$Secret) {
    $url = "http://127.0.0.1:$($Spec.Port)"
    switch ($Spec.Service) {
        'postgres' {
            $previous = [Environment]::GetEnvironmentVariable('PGPASSWORD', 'Process')
            try {
                $env:PGPASSWORD = $Secret
                $initialized = Invoke-Docker @('exec', '--env', 'PGPASSWORD', $Spec.Name, 'psql', '-w', '-h', '127.0.0.1',
                    '-U', 'appauto', '-d', 'appauto', '-Atqc', "SELECT to_regclass('public.appauto_test_cases')")
                if ($initialized -ne 'appauto_test_cases') { throw 'PostgreSQL schema is missing.' }
            } finally { [Environment]::SetEnvironmentVariable('PGPASSWORD', $previous, 'Process') }
        }
        'mobsf' {
            $result = Invoke-RestMethod "$url/api/v1/scans?page=1&page_size=1" -Headers @{Authorization=$Secret} -TimeoutSec 5
            if ($null -eq $result.count -or $null -eq $result.content) { throw 'Unexpected MobSF response.' }
        }
        'minio' { Invoke-WebRequest "$url/minio/health/ready" -UseBasicParsing -TimeoutSec 5 | Out-Null }
        'scanner' {
            $health = Invoke-RestMethod "$url/health" -TimeoutSec 5
            if (-not $health.ok -or $health.service -ne 'appauto') { throw 'Unexpected scanner health response.' }
            # An empty request is rejected as invalid after bearer authentication. It launches no job.
            try {
                Invoke-WebRequest "$url/scan" -Method Post -ContentType 'application/json' -Body '{}' -Headers @{Authorization="Bearer $Secret"} -UseBasicParsing -TimeoutSec 5 | Out-Null
                throw 'The scanner unexpectedly accepted an empty task.'
            } catch {
                if (-not $_.Exception.Response -or [int]$_.Exception.Response.StatusCode -ne 400) { throw }
            }
        }
        'testlab' {
            $health = Invoke-RestMethod "$url/health" -TimeoutSec 5
            if ($health.status -ne 'ok') { throw 'Unexpected TestLab health response.' }
        }
    }
}

$lock = $null
$failed = @()
$results = @()
try {
    if (-not $CheckOnly) {
        New-Item -ItemType Directory -Path $stateDirectory -Force | Out-Null
        try { $lock = [IO.File]::Open((Join-Path $stateDirectory 'deploy.lock'), 'OpenOrCreate', 'ReadWrite', 'None') }
        catch { throw 'Another deployment is running or the local deployment directory is unavailable.' }
    }
    Open-Engine
    $secrets = [ordered]@{}
    if (Test-Path -LiteralPath $credentialsFile -PathType Leaf) {
        $saved = Get-Content -LiteralPath $credentialsFile -Raw | ConvertFrom-Json
        foreach ($property in $saved.PSObject.Properties) { $secrets[$property.Name] = $property.Value }
    }
    foreach ($spec in $services) {
        Write-Host "Checking $($spec.Title) ($($spec.Name))..."
        $secret = ''
        try {
            $container = Get-Container $spec
            if ($CheckOnly -and (-not $container -or -not $container.State.Running)) { throw 'Container is absent or stopped.' }
            $secret = Resolve-Credential $spec $container $secrets
            if (-not $CheckOnly) {
                if ($secrets[$spec.Key] -cne $secret) {
                    $secrets[$spec.Key] = $secret
                    Save-Credentials $secrets
                }
                Start-ServiceContainer $spec $container $secret
            }
            Wait-For $spec.Title { Test-ServiceContainer $spec $secret }
            $results += [pscustomobject]@{ Service=$spec.Title; Container=$spec.Name; Address="127.0.0.1:$($spec.Port)"; Status='Ready' }
        } catch {
            $detail = $_.Exception.Message
            if ($secret) { $detail = $detail.Replace($secret, '[redacted]') }
            $failed += "$($spec.Title) ($($spec.Name)): $detail"
            $results += [pscustomobject]@{ Service=$spec.Title; Container=$spec.Name; Address="127.0.0.1:$($spec.Port)"; Status='Failed' }
        }
    }
    $results | Format-Table -AutoSize
    if (Test-Path -LiteralPath $credentialsFile -PathType Leaf) { Write-Host "Local credentials: $credentialsFile" }
    foreach ($failure in $failed) { Write-Warning $failure }
    if ($failed.Count) { exit 1 }
} finally {
    if ($lock) { $lock.Dispose() }
}

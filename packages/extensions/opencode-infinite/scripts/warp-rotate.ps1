<#
    warp-rotate.ps1 - rotate the Cloudflare WARP exit IP.

    Sequence: warp-cli disconnect -> registration delete -> restart the
    CloudflareWARP service -> registration new -> connect -> wait until
    Cloudflare's trace reports warp=on, then record "before -> after" in
    rotations.log inside -LogDir. Must run elevated: registration changes and
    the service restart need administrator rights. ASCII only (PS 5.1).
#>
[CmdletBinding()]
param(
    [string]$LogDir = (Join-Path $env:LOCALAPPDATA 'SnapyShock\opencode-infinite')
)

$ErrorActionPreference = 'Continue'
$cli = Join-Path $env:ProgramFiles 'Cloudflare\Cloudflare WARP\warp-cli.exe'
$svc = 'CloudflareWARP'

try { New-Item -ItemType Directory -Force -Path $LogDir | Out-Null } catch { }
$hist = Join-Path $LogDir 'rotations.log'

function Get-Trace {
    foreach ($u in @('https://1.1.1.1/cdn-cgi/trace', 'https://cloudflare.com/cdn-cgi/trace')) {
        try {
            $content = (Invoke-WebRequest -Uri $u -UseBasicParsing -TimeoutSec 8).Content
            $h = @{}
            foreach ($line in ($content -split "`n")) {
                $eq = $line.IndexOf('=')
                if ($eq -gt 0) { $h[$line.Substring(0, $eq).Trim()] = $line.Substring($eq + 1).Trim() }
            }
            if ($h.ContainsKey('ip') -and $h['ip']) {
                $warp = if ($h.ContainsKey('warp')) { $h['warp'] } else { '' }
                return @{ ip = $h['ip']; warp = $warp }
            }
        } catch { }
    }
    return @{ ip = 'unknown'; warp = '' }
}

function Invoke-Cli {
    param([string[]]$CliArgs, [int]$TimeoutSeconds = 25)
    $id = "warp-cli-$PID-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
    $out = Join-Path $env:TEMP "$id.out"
    $err = Join-Path $env:TEMP "$id.err"
    try {
        $p = Start-Process -FilePath $cli -ArgumentList $CliArgs -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
        if (-not $p.WaitForExit($TimeoutSeconds * 1000)) {
            try { $p.Kill() } catch { }
            return @{ ok = $false; text = "timeout after ${TimeoutSeconds}s" }
        }
        $parts = @()
        if (Test-Path -LiteralPath $out) { $parts += [IO.File]::ReadAllText($out) }
        if (Test-Path -LiteralPath $err) { $parts += [IO.File]::ReadAllText($err) }
        $text = ((($parts -join ' ') -replace '\s+', ' ').Trim())
        $ok = ($p.ExitCode -eq 0) -or ($text -match '\bSuccess\b')
        return @{ ok = $ok; text = $text }
    } catch {
        return @{ ok = $false; text = ($_.Exception.Message -replace '\s+', ' ') }
    } finally {
        Remove-Item -LiteralPath $out, $err -Force -ErrorAction SilentlyContinue
    }
}

function Wait-Daemon {
    param([int]$Seconds = 25)
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        $r = Invoke-Cli -CliArgs @('status') -TimeoutSeconds 6
        if ($r.text -and $r.text -notmatch 'Unable to connect' -and $r.text -notmatch 'timeout') { return $true }
        Start-Sleep -Milliseconds 900
    }
    return $false
}

if (-not (Test-Path $cli)) { Write-Host 'warp-cli not found'; exit 2 }

$elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $elevated) { Write-Host 'not elevated'; exit 3 }

$mutex = New-Object System.Threading.Mutex($false, 'Global\SnapyShockWarpRotate')
$owned = $false
try { $owned = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $owned = $true }
if (-not $owned) { Write-Host 'another rotation is running'; exit 0 }

try {
    $stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
    $tb = Get-Trace
    $startIp = $tb.ip

    [void](Invoke-Cli -CliArgs @('disconnect') -TimeoutSeconds 15)
    [void](Invoke-Cli -CliArgs @('registration', 'delete') -TimeoutSeconds 15)
    try {
        Restart-Service -Name $svc -Force -ErrorAction Stop
        Start-Sleep -Seconds 2
        [void](Wait-Daemon -Seconds 25)
    } catch { }

    $regOk = $false
    for ($i = 1; $i -le 3; $i++) {
        $r = Invoke-Cli -CliArgs @('--accept-tos', 'registration', 'new') -TimeoutSeconds 35
        if ($r.ok -or $r.text -match 'Success') { $regOk = $true; break }
        if ($i -lt 3) {
            try { Restart-Service -Name $svc -Force -ErrorAction Stop } catch { }
            [void](Wait-Daemon -Seconds 20)
            Start-Sleep -Seconds 2
        }
    }

    $connected = $false
    for ($i = 0; $i -lt 30 -and -not $connected; $i++) {
        [void](Invoke-Cli -CliArgs @('connect') -TimeoutSeconds 15)
        Start-Sleep -Seconds 2
        $st = Invoke-Cli -CliArgs @('status') -TimeoutSeconds 8
        $connected = ([string]$st.text -match '(?im)^\s*(Status update:\s*)?Connected\b')
    }

    $after = 'not-connected'
    $warpOn = $false
    for ($i = 0; $i -lt 15; $i++) {
        $t = Get-Trace
        if ($t.ip -ne 'unknown') { $after = $t.ip }
        if ($t.warp -eq 'on') { $warpOn = $true; break }
        Start-Sleep -Seconds 2
    }

    if ($warpOn) {
        $line = "{0}  {1} -> {2}" -f $stamp, $startIp, $after
        try { Add-Content -LiteralPath $hist -Value $line -Encoding UTF8 } catch { }
        Write-Host ("rotated {0} -> {1}" -f $startIp, $after)
        exit 0
    }

    $line = "{0}  {1} -> not-connected" -f $stamp, $startIp
    try { Add-Content -LiteralPath $hist -Value $line -Encoding UTF8 } catch { }
    Write-Host ("WARP did not come up (connected={0}, registration={1})" -f $connected, $regOk)
    exit 1
} finally {
    try { if ($owned) { $mutex.ReleaseMutex() } } catch { }
    $mutex.Dispose()
}

<#
    tor-route.ps1 - start local Tor and rotate its exit IP.

    -Action start   : start tor.exe hidden (HTTPTunnelPort 8118, SocksPort 9050,
                      ControlPort 9051 with cookie auth) and wait until it is usable.
    -Action rotate  : ask Tor for a new circuit (SIGNAL NEWNYM), return the new exit IP.
    -Action status  : return whether Tor is running and the current exit IP.

    ASCII only. No admin rights needed. The HTTP tunnel on 127.0.0.1:8118 speaks
    HTTP CONNECT, so the existing proxy layer can apply it as http://127.0.0.1:8118.
#>
[CmdletBinding()]
param(
    [ValidateSet('start', 'rotate', 'status')]
    [string]$Action = 'status',
    [string]$TorRoot = (Join-Path $env:LOCALAPPDATA 'SnapyShock\tor\tor')
)

$ErrorActionPreference = 'Stop'
$torExe = Join-Path $TorRoot 'tor.exe'
$dataDir = Join-Path $TorRoot 'data'
$logFile = Join-Path $TorRoot 'tor.log'
$cookie = Join-Path $dataDir 'control_auth_cookie'
$httpPort = 8118
$controlPort = 9051

function Test-Port([int]$Port) {
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $iar = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
        $ok = $iar.AsyncWaitHandle.WaitOne(400)
        if ($ok -and $client.Connected) { $client.EndConnect($iar); $client.Close(); return $true }
        $client.Close(); return $false
    } catch { return $false }
}

function Get-TorProcesses {
    return @(Get-CimInstance Win32_Process -Filter "Name = 'tor.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.ExecutablePath -and ($_.ExecutablePath -ieq $torExe) } |
        Sort-Object CreationDate)
}

function Get-TorRunning {
    return @(Get-TorProcesses).Count -gt 0
}

function Stop-DuplicateTor {
    $procs = @(Get-TorProcesses)
    if ($procs.Count -gt 1) {
        foreach ($p in $procs | Select-Object -Skip 1) {
            Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
        }
    }
}

function Get-ExitIp {
    foreach ($u in @('https://check.torproject.org/api/ip', 'https://1.1.1.1/cdn-cgi/trace')) {
        try {
            $raw = & curl.exe -s --max-time 15 -x "http://127.0.0.1:$httpPort" $u
            if (-not $raw) { continue }
            if ($raw -match '"IP"\s*:\s*"([^"]+)"') { return $Matches[1] }
            foreach ($line in ($raw -split "`n")) {
                if ($line -match '^ip=(.+)$') { return $Matches[1].Trim() }
            }
        } catch { }
    }
    return 'unknown'
}

function Start-Tor {
    if (-not (Test-Path -LiteralPath $torExe)) { throw "tor.exe not found at $torExe" }
    Stop-DuplicateTor
    if (-not (Get-TorRunning)) {
        $args = @(
            '--DataDirectory', $dataDir,
            '--SocksPort', '9050',
            '--HTTPTunnelPort', "$httpPort",
            '--ControlPort', "$controlPort",
            '--CookieAuthentication', '1'
        )
        Start-Process -FilePath $torExe -ArgumentList $args -WindowStyle Hidden -RedirectStandardOutput $logFile -RedirectStandardError (Join-Path $TorRoot 'tor.err.log') | Out-Null
    }
    for ($i = 0; $i -lt 45; $i++) {
        if ((Test-Port $httpPort) -and (Test-Port $controlPort)) {
            $ip = Get-ExitIp
            if ($ip -ne 'unknown') { return $ip }
        }
        Start-Sleep -Milliseconds 1000
    }
    throw 'Tor did not become ready'
}

function Send-NewNym {
    $bytes = [IO.File]::ReadAllBytes($cookie)
    $hex = -join ($bytes | ForEach-Object { $_.ToString('x2') })
    $client = New-Object System.Net.Sockets.TcpClient('127.0.0.1', $controlPort)
    try {
        $stream = $client.GetStream()
        $writer = New-Object IO.StreamWriter($stream, [Text.Encoding]::ASCII)
        $reader = New-Object IO.StreamReader($stream, [Text.Encoding]::ASCII)
        $writer.AutoFlush = $true
        $writer.WriteLine("AUTHENTICATE $hex")
        $auth = $reader.ReadLine()
        if ($auth -notmatch '^250') { throw "Tor control auth failed: $auth" }
        $writer.WriteLine('SIGNAL NEWNYM')
        $sig = $reader.ReadLine()
        if ($sig -notmatch '^250') { throw "Tor NEWNYM failed: $sig" }
    } finally {
        $client.Close()
    }
}

$mutex = New-Object System.Threading.Mutex($false, 'Local\SnapyShockTorRoute')
$owned = $false
try {
    try { $owned = $mutex.WaitOne(90000) } catch [System.Threading.AbandonedMutexException] { $owned = $true }
    if (-not $owned) { throw 'Another Tor operation is still running' }
    switch ($Action) {
        'start' {
            $ip = Start-Tor
            Write-Output "tor ready exit=$ip"
        }
        'rotate' {
            $before = Start-Tor
            Send-NewNym
            Start-Sleep -Seconds 3
            $after = Get-ExitIp
            Write-Output "$before -> $after"
        }
        'status' {
            $running = Get-TorRunning
            $ip = if ($running -and (Test-Port $httpPort)) { Get-ExitIp } else { 'disconnected' }
            Write-Output ("running={0} exit={1}" -f $running, $ip)
        }
    }
} catch {
    Write-Output ("error: " + $_.Exception.Message)
    exit 1
} finally {
    if ($owned) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}

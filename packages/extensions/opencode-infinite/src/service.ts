// OpenCode Infinite built-in service.
//
// Two rotation engines sit behind one panel:
// 1. Cloudflare WARP (automatic, no app restart). A background watcher tails
//    the OpenCode log for the free-limit line and rotates the WARP exit IP
//    through an elevated scheduled task registered once from the panel.
// 2. Free proxy pool (prepared in the background, applied on demand). A proxy
//    lives in the environment of the OpenCode process, so applying one needs
//    one restart of SnapyShock/OpenCode.
import './store-env.ts';
import * as core from '../../../electron/resources/opencode-infinite/server.mjs';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import http from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const port = Number(process.env.SNAPYSHOCK_SERVICE_PORT);
const token = process.env.SNAPYSHOCK_SERVICE_TOKEN ?? '';
const dataDir = process.env.SNAPYSHOCK_SERVICE_DATA_DIR || path.join(process.env.APPDATA || process.env.TEMP || '.', 'opencode', 'opencode-infinite');
if (!port || !token) {
  console.error('SNAPYSHOCK_SERVICE_PORT and SNAPYSHOCK_SERVICE_TOKEN are required');
  process.exit(1);
}
mkdirSync(dataDir, { recursive: true });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROTATE_SCRIPT = path.resolve(HERE, '..', 'scripts', 'warp-rotate.ps1');
const SETTINGS_PATH = path.join(dataDir, 'settings.json');
const HIST_PATH = path.join(dataDir, 'rotations.log');
const WATCHER_PATH = path.join(dataDir, 'watcher.json');
const TASK_NAME = 'SnapyShockWarpRotate';
const OPENCODE_LOG = path.join(homedir(), '.local', 'share', 'opencode', 'log', 'opencode.log');
const LIMIT_PATTERN = /Free usage limit reached|used today's free messages|QuotaExceeded/;
const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const WARP_CLI = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Cloudflare', 'Cloudflare WARP', 'warp-cli.exe');
const TOR_SCRIPT = path.resolve(HERE, '..', 'scripts', 'tor-rotate.ps1');
const TOR_PROXY = 'http://127.0.0.1:8118';
const URBAN_ADAPTER = 'UrbanVPN';
const URBAN_SWITCH_MESSAGE = 'Urban VPN is active. Switch to another server in the Urban VPN app to get a new IP.';

type Settings = { autoRotate: boolean };
const defaultSettings: Settings = { autoRotate: true };

function readJson<T>(file: string, fallback: T): T {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? { ...fallback, ...parsed } : fallback;
  } catch {
    return fallback;
  }
}

function readSettings(): Settings {
  const parsed = readJson<Settings>(SETTINGS_PATH, defaultSettings);
  return { autoRotate: parsed.autoRotate !== false };
}

function writeSettings(settings: Settings): void {
  writeFileSync(SETTINGS_PATH, `${JSON.stringify(settings, null, 2)}\n`);
}

function readWatcher(): Record<string, unknown> {
  return readJson<Record<string, unknown>>(WATCHER_PATH, {});
}

function writeWatcher(patch: Record<string, unknown>): void {
  writeFileSync(WATCHER_PATH, `${JSON.stringify({ ...readWatcher(), ...patch }, null, 2)}\n`);
}

function readHistory(): Array<{ at: string; before: string; after: string; changed: boolean; auto: boolean }> {
  try {
    return readFileSync(HIST_PATH, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.match(/^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\s+(\S+)\s+->\s+(\S+)/))
      .filter((m): m is RegExpMatchArray => Boolean(m))
      .map((m) => ({ at: m[1], before: m[2], after: m[3], changed: m[2] !== m[3] && m[3] !== 'not-connected', auto: m[3] === 'auto' }))
      .slice(-20);
  } catch {
    return [];
  }
}

function traceDirect(): Promise<{ ip: string; warp: string }> {
  return new Promise((resolve) => {
    const req = https.get('https://1.1.1.1/cdn-cgi/trace', { timeout: 8000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        const fields: Record<string, string> = {};
        for (const line of body.split('\n')) {
          const eq = line.indexOf('=');
          if (eq > 0) fields[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
        }
        resolve({ ip: fields.ip || 'unknown', warp: fields.warp || '' });
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ip: 'unknown', warp: '' }); });
    req.on('error', () => resolve({ ip: 'unknown', warp: '' }));
  });
}

function run(command: string, args: string[], timeoutMs = 30000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => { clearTimeout(timer); resolve({ code: 1, stdout, stderr: String(error?.message || error) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout: stdout.slice(0, 4000), stderr: stderr.slice(0, 4000) }); });
  });
}

function runPowerShell(script: string, timeoutMs = 30000): Promise<{ code: number; stdout: string; stderr: string }> {
  return run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], timeoutMs);
}

let cachedUrban: { at: number; installed: boolean; connected: boolean } | null = null;

async function urbanInfo(force = false): Promise<{ installed: boolean; connected: boolean }> {
  if (!force && cachedUrban && Date.now() - cachedUrban.at < 10000) return cachedUrban;
  const result = await runPowerShell(
    `$a = Get-NetAdapter -Name '${URBAN_ADAPTER}' -ErrorAction SilentlyContinue; if ($a) { if ($a.Status -eq 'Up' -or $a.Status -eq 2) { 'up' } else { 'down' } } else { 'missing' }`,
    8000,
  );
  const value = result.stdout.trim();
  cachedUrban = { at: Date.now(), installed: value !== 'missing', connected: value === 'up' };
  return cachedUrban;
}

let cachedWarp: { at: number; installed: boolean; state: string; task: boolean } | null = null;

async function warpInfo(force = false): Promise<{ installed: boolean; state: string; task: boolean }> {
  if (!force && cachedWarp && Date.now() - cachedWarp.at < 10000) return cachedWarp;
  const installed = existsSync(WARP_CLI);
  let state = 'not installed';
  let task = false;
  if (installed) {
    const result = await run(WARP_CLI, ['status'], 8000);
    const text = `${result.stdout} ${result.stderr}`;
    if (/Connected\b/.test(text) && !/Disconnected\b/.test(text)) state = 'Connected';
    else if (/Disconnected\b/.test(text)) state = 'Disconnected';
    else state = 'Unknown';
    const taskResult = await runPowerShell(`if (Get-ScheduledTask -TaskName '${TASK_NAME}' -ErrorAction SilentlyContinue) { 'yes' } else { 'no' }`, 10000);
    task = taskResult.stdout.trim() === 'yes';
  }
  cachedWarp = { at: Date.now(), installed, state, task };
  return cachedWarp;
}

type TorState = { running: boolean; exitIp: string };

function parseTorState(text: string): TorState {
  const match = text.match(/exit=(\S+)/);
  return { running: /running=True/.test(text), exitIp: match ? match[1] : 'unknown' };
}

async function runTorScript(action: 'start' | 'rotate' | 'status'): Promise<{ ok: boolean; text: string }> {
  const script = TOR_SCRIPT.replace(/'/g, "''");
  const result = await runPowerShell(`& '${script}' -Action ${action}`, 90000);
  const text = result.stdout.trim();
  return { ok: result.code === 0 && !/^error:/i.test(text), text };
}

async function torInfo(): Promise<TorState> {
  return parseTorState((await runTorScript('status')).text);
}

async function rotateTor(source: 'manual' | 'auto'): Promise<Record<string, unknown>> {
  if (busy) return { rotated: false, error: `A ${busy} operation is already running.` };
  if ((await urbanInfo()).connected) return { rotated: false, error: URBAN_SWITCH_MESSAGE };
  busy = 'tor';
  try {
    const result = await runTorScript('rotate');
    const pair = result.text.match(/^(\S+) -> (\S+)/);
    if (!result.ok || !pair) {
      writeWatcher({ lastRotateAt: new Date().toISOString(), lastRotateSource: source, lastResult: 'tor rotation failed', lastError: result.text });
      return { rotated: false, error: result.text || 'Tor rotation failed.' };
    }
    const [, before, after] = pair;
    const changed = after !== 'unknown' && after !== before;
    writeFileSync(HIST_PATH, `${new Date().toISOString().slice(0, 19).replace('T', ' ')}  ${before} -> ${after}\n`, { flag: 'a' });
    writeWatcher({ lastRotateAt: new Date().toISOString(), lastRotateSource: source, lastResult: changed ? `tor new IP ${after}` : 'tor same exit', lastError: null });
    return { rotated: changed, before, after, route: 'tor', source };
  } finally {
    busy = null;
  }
}

let busy: string | null = null;
let lastTriggerAt = 0;
const triggerTimes: number[] = [];

async function rotateWarp(source: 'manual' | 'auto'): Promise<Record<string, unknown>> {
  if (busy) return { rotated: false, error: `A ${busy} operation is already running.` };
  if ((await urbanInfo()).connected) return { rotated: false, error: URBAN_SWITCH_MESSAGE };
  if (core.loadState().currentProxy === TOR_PROXY) {
    return { rotated: false, error: 'Tor is the active route. Rotate Tor instead.' };
  }
  busy = 'rotate';
  try {
    const info = await warpInfo(true);
    if (!info.installed) {
      return { rotated: false, error: 'Cloudflare WARP is not installed on this machine. Install the 1.1.1.1 app to rotate the exit IP.' };
    }
    if (!info.task) {
      return { rotated: false, needsSetup: true, error: 'WARP rotation is not set up yet. Press "Set up WARP rotation" once and approve the Windows prompt.' };
    }
    const before = await traceDirect();
    const attempts: Array<{ attempt: number; before: string; after: string; warp: string; changed: boolean }> = [];
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await runPowerShell(`Start-ScheduledTask -TaskName '${TASK_NAME}'`, 15000);
      // Wait for the elevated task to start and finish.
      const started = Date.now();
      let ran = false;
      for (let i = 0; i < 280; i += 1) {
        await new Promise((r) => setTimeout(r, 700));
        const state = await runPowerShell(`(Get-ScheduledTask -TaskName '${TASK_NAME}' -ErrorAction SilentlyContinue).State`, 8000);
        const value = state.stdout.trim();
        if (value === 'Running') ran = true;
        else if (ran || Date.now() - started > 20000) break;
      }
      const after = await traceDirect();
      const changed = after.warp === 'on' && after.ip !== 'unknown' && after.ip !== before.ip;
      attempts.push({ attempt, before: before.ip, after: after.ip, warp: after.warp, changed });
      if (changed) {
        writeFileSync(HIST_PATH, `${new Date().toISOString().slice(0, 19).replace('T', ' ')}  ${before.ip} -> ${after.ip}\n`, { flag: 'a' });
        writeWatcher({ lastRotateAt: new Date().toISOString(), lastRotateSource: source, lastResult: `new IP ${after.ip}`, lastAttempts: attempts, lastError: null });
        return { rotated: true, before: before.ip, after: after.ip, attempts, source };
      }
    }
    const final = await traceDirect();
    writeFileSync(HIST_PATH, `${new Date().toISOString().slice(0, 19).replace('T', ' ')}  ${before.ip} -> ${final.warp === 'on' ? final.ip : 'not-connected'}\n`, { flag: 'a' });
    writeWatcher({ lastRotateAt: new Date().toISOString(), lastRotateSource: source, lastResult: 'same edge or WARP not routing', lastAttempts: attempts });
    return { rotated: false, error: 'WARP came back but the exit IP did not change, or WARP is not routing. Check that the Cloudflare WARP app can connect.', before: before.ip, after: final.ip, attempts };
  } finally {
    busy = null;
  }
}

async function setupWarp(): Promise<Record<string, unknown>> {
  if (!existsSync(WARP_CLI)) return { ok: false, error: 'Cloudflare WARP is not installed. Install the 1.1.1.1 app first.' };
  const setupScript = path.join(dataDir, 'setup-warp-task.ps1');
  const quotedScript = ROTATE_SCRIPT.replace(/'/g, "''");
  const quotedLog = dataDir.replace(/'/g, "''");
  writeFileSync(setupScript, [
    `$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \`"${quotedScript}\`" -LogDir \`"${quotedLog}\`""`,
    "$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew",
    '$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name',
    "$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest",
    `Register-ScheduledTask -TaskName '${TASK_NAME}' -Action $action -Settings $settings -Principal $principal -Force | Out-Null`,
    '',
  ].join('\n'));
  const result = await runPowerShell(
    `Start-Process -FilePath '${POWERSHELL}' -Verb RunAs -Wait -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','${setupScript.replace(/'/g, "''")}'); 'done'`,
    120000,
  );
  const info = await warpInfo(true);
  if (info.task) return { ok: true };
  return { ok: false, error: `Could not register the elevated task (cancelled or failed). ${result.stderr || ''}`.trim() };
}

function statusPayload(): Promise<Record<string, unknown>> {
  return (async () => {
    const [info, urban, trace, pool, tor] = await Promise.all([warpInfo(), urbanInfo(), traceDirect(), core.toolStatus(), torInfo()]);
    const history = readHistory();
    const today = new Date().toISOString().slice(0, 10);
    return {
      warp: {
        installed: info.installed,
        state: info.state,
        taskInstalled: info.task,
        egressIp: trace.ip,
        route: trace.warp || 'unknown',
        routing: trace.warp === 'on',
      },
      settings: readSettings(),
      watcher: {
        ...readWatcher(),
        logPath: OPENCODE_LOG,
        logFound: existsSync(OPENCODE_LOG),
        busy,
        lastTriggerAt: lastTriggerAt ? new Date(lastTriggerAt).toISOString() : null,
      },
      history,
      rotationsToday: history.filter((entry) => entry.at.startsWith(today) && entry.after !== 'not-connected').length,
      pool,
      urban: {
        installed: urban.installed,
        connected: urban.connected,
        adapter: URBAN_ADAPTER,
        egressIp: urban.connected ? trace.ip : null,
        active: urban.connected,
      },
      tor: { ...tor, proxy: TOR_PROXY, active: pool.currentProxy === TOR_PROXY },
      updatedAt: new Date().toISOString(),
    };
  })();
}

// --- background free-limit watcher ------------------------------------------------

// Start at the current end of the log so old limit lines never trigger a rotation.
let offset = (() => {
  try { return statSync(OPENCODE_LOG).size; } catch { return 0; }
})();

async function tailOnce(): Promise<void> {
  try {
    const stat = statSync(OPENCODE_LOG);
    if (stat.size < offset) offset = 0;
    if (stat.size <= offset) return;
    const buffer = readFileSync(OPENCODE_LOG);
    const chunk = buffer.subarray(offset, Math.min(buffer.length, stat.size)).toString('utf8');
    offset = buffer.length;
    if (!LIMIT_PATTERN.test(chunk)) return;
    const now = Date.now();
    if (now - lastTriggerAt < 2 * 60 * 1000) return;
    if ((await urbanInfo(true)).connected) {
      lastTriggerAt = now;
      writeWatcher({ lastTriggerAt: new Date(now).toISOString(), lastTriggerReason: 'free usage limit in OpenCode log', lastResult: URBAN_SWITCH_MESSAGE, lastError: null });
      return;
    }
    const settings = readSettings();
    if (!settings.autoRotate) return;
    while (triggerTimes.length && now - triggerTimes[0] > 60 * 60 * 1000) triggerTimes.shift();
    if (triggerTimes.length >= 6) {
      writeWatcher({ lastSkip: 'hourly cap (6) reached', lastSkipAt: new Date(now).toISOString() });
      return;
    }
    lastTriggerAt = now;
    triggerTimes.push(now);
    writeWatcher({ lastTriggerAt: new Date(now).toISOString(), lastTriggerReason: 'free usage limit in OpenCode log', lastError: null });
    const state = core.loadState();
    const torRoute = state.currentProxy === TOR_PROXY;
    void (torRoute ? rotateTor('auto') : rotateWarp('auto'))
      .then((result) => {
        if (result && typeof result === 'object' && 'error' in result && result.error) {
          writeWatcher({ lastError: String(result.error) });
        }
      })
      .catch((error) => writeWatcher({ lastError: String(error?.message || error) }));
  } catch {
    // log missing or locked: try again next tick
  }
}

setInterval(() => { void tailOnce(); }, 3000).unref?.();

// --- HTTP surface ------------------------------------------------------------------

const json = (res: http.ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let raw = '';
  for await (const chunk of req) {
    raw += String(chunk);
    if (raw.length > 64 * 1024) break;
  }
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

const server = http.createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${token}`) {
    json(res, 401, { error: 'unauthorized' });
    return;
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const route = `${req.method} ${url.pathname}`;
  try {
    if (url.pathname === '/health') return json(res, 200, { ok: true });
    if (route === 'GET /status') return json(res, 200, await statusPayload());
    if (route === 'POST /rotate') return json(res, 200, await rotateWarp('manual'));
    if (route === 'GET /tor/status' || route === 'POST /tor/status') return json(res, 200, { ...(await torInfo()), proxy: TOR_PROXY });
    if (route === 'POST /tor/start') {
      const result = await runTorScript('start');
      return json(res, 200, { ok: result.ok, text: result.text, ...(await torInfo()), proxy: TOR_PROXY });
    }
    if (route === 'POST /tor/rotate') return json(res, 200, await rotateTor('manual'));
    if (route === 'POST /tor/apply') {
      if ((await urbanInfo()).connected) return json(res, 200, { ok: false, error: URBAN_SWITCH_MESSAGE });
      const result = await runTorScript('start');
      if (!result.ok) return json(res, 200, { ok: false, error: result.text || 'Tor did not start.' });
      const applied = await core.applyProxy(TOR_PROXY, { setUserEnv: true });
      return json(res, 200, { ok: true, proxy: TOR_PROXY, note: 'Tor proxy saved to user environment and proxy.env. Restart SnapyShock/OpenCode once.', envResult: applied.envResult });
    }
    if (route === 'POST /setup') return json(res, 200, await setupWarp());
    if (route === 'POST /settings') {
      const body = await readBody(req);
      writeSettings({ autoRotate: body.autoRotate !== false });
      return json(res, 200, { ok: true, settings: readSettings() });
    }
    if (route === 'POST /pool/refresh') {
      if (busy) return json(res, 409, { error: `A ${busy} operation is already running.` });
      busy = 'pool';
      try { return json(res, 200, await core.toolRefreshPool(await readBody(req))); } finally { busy = null; }
    }
    if (route === 'POST /pool/test') return json(res, 200, await core.toolTestProxy(await readBody(req)));
    if (route === 'POST /pool/add') return json(res, 200, await core.toolAddCustomProxy(await readBody(req)));
    if (route === 'POST /pool/change') {
      if (busy) return json(res, 409, { error: `A ${busy} operation is already running.` });
      busy = 'pool';
      try { return json(res, 200, await core.toolChangeProxy(await readBody(req))); } finally { busy = null; }
    }
    if (route === 'POST /pool/auto-rotate') {
      if (busy) return json(res, 409, { error: `A ${busy} operation is already running.` });
      busy = 'pool';
      try { return json(res, 200, await core.toolAutoRotate(await readBody(req))); } finally { busy = null; }
    }
    if (route === 'POST /pool/remove') {
      const body = await readBody(req);
      const proxy = typeof body.proxy === 'string' ? body.proxy.trim() : '';
      const state = core.loadState();
      state.customProxies = state.customProxies.filter((entry: string) => entry !== proxy);
      core.saveState(state);
      return json(res, 200, { ok: true, customProxies: state.customProxies });
    }
    json(res, 404, { error: 'not-found' });
  } catch (error) {
    const message = String((error as Error)?.message || error);
    json(res, error instanceof core.ToolError ? 400 : 500, { ok: false, error: message });
  }
});

server.listen(port, '127.0.0.1');

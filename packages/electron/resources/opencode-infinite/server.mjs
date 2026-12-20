#!/usr/bin/env node
// OpenCode Infinite — a tiny MCP server that keeps a pool of tested free
// HTTP proxies ready, so when OpenCode's free tier starts answering 429 the
// user can rotate to a fresh egress IP in one tool call instead of hunting
// for a working proxy by hand.
//
// Nothing is applied behind the user's back: installing this server only
// prepares the pool. A proxy becomes active only when infinite_change_proxy
// or infinite_auto_rotate is called, and because a proxy has to be in the
// environment of the OpenCode process that makes the calls, applying writes
// the user environment variables and the user restarts the app once.
//
// Standard library only, so the bundled copy runs anywhere Node does.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join } from 'node:path';
import readline from 'node:readline';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const STORE_DIR = process.env.OPENCODE_INFINITE_STORE_DIR
  || join(process.env.APPDATA || process.env.TEMP || '.', 'opencode', 'opencode-infinite');
const STATE_PATH = join(STORE_DIR, 'state.json');
const ENV_PATH = join(STORE_DIR, 'proxy.env');

const DEFAULT_TARGET = 'https://opencode.ai/zen/v1/models';
const POOL_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_POOL = 300;

const SOURCES = [
  {
    name: 'proxifly',
    url: 'https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/http/data.json',
    parse(text) {
      const rows = JSON.parse(text);
      if (!Array.isArray(rows)) return [];
      return rows
        .filter((row) => row && typeof row.proxy === 'string' && row.proxy.startsWith('http://'))
        .map((row) => ({
          proxy: row.proxy,
          https: row.https === true,
          score: Number(row.score) || 0,
          country: row.geolocation?.country || null,
        }));
    },
  },
  {
    name: 'monosans',
    url: 'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt',
    parse: parseProxyLines,
  },
  {
    name: 'TheSpeedX',
    url: 'https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt',
    parse: parseProxyLines,
  },
];

function parseProxyLines(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^\d{1,3}(\.\d{1,3}){3}:\d{2,5}$/.test(line))
    .map((line) => ({ proxy: `http://${line}`, https: false, score: 0, country: null }));
}

// --- persistent state ---------------------------------------------------------

function emptyState() {
  return {
    currentProxy: null,
    customProxies: [],
    pool: [],
    poolFetchedAt: null,
    lastRotate: null,
    lastTest: null,
  };
}

function loadState() {
  try {
    const parsed = JSON.parse(readFileSync(STATE_PATH, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return emptyState();
    return {
      currentProxy: typeof parsed.currentProxy === 'string' ? parsed.currentProxy : null,
      customProxies: Array.isArray(parsed.customProxies) ? parsed.customProxies.filter((p) => typeof p === 'string') : [],
      pool: Array.isArray(parsed.pool) ? parsed.pool.filter((p) => p && typeof p.proxy === 'string') : [],
      poolFetchedAt: typeof parsed.poolFetchedAt === 'string' ? parsed.poolFetchedAt : null,
      lastRotate: parsed.lastRotate ?? null,
      lastTest: parsed.lastTest ?? null,
    };
  } catch {
    return emptyState();
  }
}

function saveState(state) {
  mkdirSync(STORE_DIR, { recursive: true });
  const temp = `${STATE_PATH}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(temp, STATE_PATH);
}

function poolAgeMs(state, now = Date.now()) {
  if (!state.poolFetchedAt) return null;
  const at = Date.parse(state.poolFetchedAt);
  return Number.isFinite(at) ? now - at : null;
}

// --- one proxied HTTPS request through an HTTP CONNECT tunnel -----------------

function requestViaProxy(proxyValue, targetValue, { method = 'GET', timeoutMs = 8000 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const done = (value) => resolve({ latencyMs: Date.now() - started, ...value });
    let proxy;
    let target;
    try {
      proxy = new URL(proxyValue);
      target = new URL(targetValue);
    } catch (error) {
      done({ ok: false, status: null, verdict: 'bad-url', error: String(error?.message || error) });
      return;
    }
    if (proxy.protocol !== 'http:' || target.protocol !== 'https:') {
      done({ ok: false, status: null, verdict: 'unsupported', error: 'Only http proxies and https targets are supported.' });
      return;
    }

    const deadline = setTimeout(() => {
      try { socket.destroy(); } catch { /* already gone */ }
      done({ ok: false, status: null, verdict: 'timeout', error: `No answer within ${timeoutMs}ms.` });
    }, timeoutMs);

    const finish = (value) => {
      clearTimeout(deadline);
      done(value);
    };

    const headers = [
      `CONNECT ${target.hostname}:443 HTTP/1.1`,
      `Host: ${target.hostname}:443`,
      'Connection: close',
      'User-Agent: opencode-infinite/1.0',
    ];
    if (proxy.username) {
      const auth = Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64');
      headers.push(`Proxy-Authorization: Basic ${auth}`);
    }

    const socket = net.connect(Number(proxy.port || 80), proxy.hostname);
    let buffer = '';
    let tunnelled = false;

    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => {
      finish({ ok: false, status: null, verdict: 'timeout', error: 'Socket idle timeout.' });
      socket.destroy();
    });
    socket.on('error', (error) => {
      finish({ ok: false, status: null, verdict: 'connect-failed', error: String(error?.message || error) });
    });
    socket.on('connect', () => {
      socket.write(`${headers.join('\r\n')}\r\n\r\n`);
    });
    socket.on('data', (chunk) => {
      if (tunnelled) return;
      buffer += chunk.toString('latin1');
      const split = buffer.indexOf('\r\n\r\n');
      if (split < 0) return;
      tunnelled = true;
      const head = buffer.slice(0, split);
      const statusLine = head.split('\r\n')[0] || '';
      const tunnelStatus = Number((statusLine.match(/HTTP\/1\.1 (\d{3})/) || [])[1]);
      if (tunnelStatus !== 200) {
        finish({
          ok: false,
          status: tunnelStatus || null,
          verdict: tunnelStatus === 407 ? 'proxy-auth-required' : 'tunnel-failed',
          error: `Proxy answered "${statusLine}" to CONNECT.`,
        });
        socket.destroy();
        return;
      }
      const leftover = buffer.slice(split + 4);
      const secure = tls.connect({ socket, servername: target.hostname });
      secure.on('error', (error) => {
        finish({ ok: false, status: null, verdict: 'tls-failed', error: String(error?.message || error) });
      });
      secure.on('secureConnect', () => {
        const path = `${target.pathname}${target.search}`;
        secure.write(
          `${method} ${path} HTTP/1.1\r\nHost: ${target.host}\r\nAccept: */*\r\nUser-Agent: opencode-infinite/1.0\r\nConnection: close\r\n\r\n`,
        );
        let body = leftover;
        secure.on('data', (data) => { body += data.toString('latin1'); });
        secure.on('end', () => {
          const separator = body.indexOf('\r\n\r\n');
          const responseHead = separator >= 0 ? body.slice(0, separator) : body;
          const status = Number((responseHead.match(/HTTP\/1\.[01] (\d{3})/) || [])[1]) || null;
          finish({ ok: true, status, verdict: classifyStatus(status), head: responseHead.slice(0, 300) });
        });
      });
    });
  });
}

function classifyStatus(status) {
  if (status === 429) return 'rate-limited';
  if (status === 200) return 'success';
  if (status === 401 || status === 403 || status === 404) return 'reachable-not-rate-limited';
  if (status === null) return 'unknown';
  if (status >= 500) return 'upstream-error';
  return 'reachable';
}

function isUsable(result) {
  // 200 obviously; 401/403/404 mean the proxy carried the request and the far
  // side is not throttling this IP, which is all a rotating user needs.
  return result.ok && result.status !== 429 && result.status < 500;
}

// --- pool building --------------------------------------------------------------

async function fetchSource(source, timeoutMs = 20000) {
  const response = await fetch(source.url, {
    headers: { 'User-Agent': 'opencode-infinite/1.0' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`${source.name} answered HTTP ${response.status}`);
  const text = await response.text();
  return source.parse(text);
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length || 1)) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

async function refreshPool({ maxCheck = 250, force = false } = {}) {
  const state = loadState();
  const age = poolAgeMs(state);
  const sourceReports = [];
  if (!force && age !== null && age < POOL_TTL_MS && state.pool.length > 0) {
    return { state, fetched: false, ageMs: age, sourceReports, checked: 0, working: state.pool.length };
  }

  const candidates = new Map();
  for (const source of SOURCES) {
    try {
      const rows = await fetchSource(source);
      sourceReports.push({ source: source.name, fetched: rows.length });
      for (const row of rows) {
        const existing = candidates.get(row.proxy);
        if (!existing || row.score > existing.score || (row.https && !existing.https)) {
          candidates.set(row.proxy, row);
        }
      }
    } catch (error) {
      sourceReports.push({ source: source.name, error: String(error?.message || error) });
    }
  }

  const ranked = [...candidates.values()].sort((a, b) => {
    if (a.https !== b.https) return a.https ? -1 : 1;
    return b.score - a.score;
  });
  const toCheck = ranked.slice(0, Math.max(1, Math.min(maxCheck, ranked.length)));

  const outcomes = await mapWithConcurrency(toCheck, 24, async (candidate) => {
    const result = await requestViaProxy(candidate.proxy, DEFAULT_TARGET, { timeoutMs: 7000 });
    return { candidate, result };
  });

  const now = new Date().toISOString();
  const working = outcomes
    .filter(({ result }) => isUsable(result))
    .map(({ candidate, result }) => ({
      proxy: candidate.proxy,
      country: candidate.country || null,
      status: result.status,
      verdict: result.verdict,
      latencyMs: result.latencyMs,
      checkedAt: now,
      source: candidate.https ? 'proxifly' : 'list',
    }))
    .sort((a, b) => a.latencyMs - b.latencyMs)
    .slice(0, MAX_POOL);

  state.pool = working;
  state.poolFetchedAt = now;
  saveState(state);
  return { state, fetched: true, ageMs: 0, sourceReports, checked: toCheck.length, working: working.length };
}

// --- applying a proxy -----------------------------------------------------------

async function applyProxy(proxy, { setUserEnv = true } = {}) {
  const state = loadState();
  state.currentProxy = proxy;
  state.lastRotate = { proxy, at: new Date().toISOString(), setUserEnv };
  saveState(state);
  mkdirSync(STORE_DIR, { recursive: true });
  writeFileSync(
    ENV_PATH,
    [
      '# opencode-infinite — apply with:  . "<appdata>\\opencode\\opencode-infinite\\proxy.env"',
      proxy ? `export HTTPS_PROXY="${proxy}"` : 'unset HTTPS_PROXY',
      proxy ? `export HTTP_PROXY="${proxy}"` : 'unset HTTP_PROXY',
      '',
    ].join('\n'),
  );

  let envResult = null;
  if (setUserEnv) {
    envResult = await runPowerShell([
      `[Environment]::SetEnvironmentVariable('HTTPS_PROXY', '${sqlQuote(proxy)}', 'User')`,
      `[Environment]::SetEnvironmentVariable('HTTP_PROXY', '${sqlQuote(proxy)}', 'User')`,
      `[Environment]::SetEnvironmentVariable('https_proxy', '${sqlQuote(proxy)}', 'User')`,
      `[Environment]::SetEnvironmentVariable('http_proxy', '${sqlQuote(proxy)}', 'User')`,
      "'env-updated'",
    ].join('; '));
  }
  return { state, envResult };
}

function sqlQuote(value) {
  return String(value ?? '').replace(/'/g, "''");
}

const POWERSHELL = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function runPowerShell(command, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const child = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill(); }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ ok: false, error: String(error?.message || error) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, code, stdout: stdout.trim().slice(0, 2000), stderr: stderr.trim().slice(0, 2000) });
    });
  });
}

// --- tools ----------------------------------------------------------------------

class ToolError extends Error {}

function requiredProxy(args = {}) {
  const proxy = typeof args.proxy === 'string' ? args.proxy.trim() : '';
  if (!proxy) throw new ToolError('proxy is required, e.g. http://1.2.3.4:8080');
  const normalized = /^[a-z][a-z0-9+.-]*:\/\//i.test(proxy) ? proxy : `http://${proxy}`;
  let url;
  try {
    url = new URL(normalized);
  } catch {
    throw new ToolError(`Cannot parse proxy: ${proxy}`);
  }
  if (url.protocol !== 'http:') throw new ToolError('Only http:// proxies are supported by the CONNECT tunnel.');
  return url.toString().replace(/\/$/, '');
}

async function toolStatus() {
  const state = loadState();
  const age = poolAgeMs(state);
  return {
    currentProxy: state.currentProxy,
    activeNote: state.currentProxy
      ? 'Written to the user environment. Restart SnapyShock/OpenCode once so the new process picks it up.'
      : 'No proxy applied. The pool below is prepared only; nothing routes through it yet.',
    poolSize: state.pool.length,
    poolFetchedAt: state.poolFetchedAt,
    poolAgeMinutes: age === null ? null : Math.round(age / 60000),
    poolFresh: age !== null && age < POOL_TTL_MS,
    fastestThree: state.pool.slice(0, 3),
    customProxies: state.customProxies,
    lastTest: state.lastTest,
    lastRotate: state.lastRotate,
    envFile: ENV_PATH,
    statePath: STATE_PATH,
    testTarget: DEFAULT_TARGET,
  };
}

async function toolRefreshPool(args = {}) {
  const maxCheck = args.maxCheck === undefined ? 250 : Math.max(10, Math.min(2000, Number(args.maxCheck) || 250));
  const result = await refreshPool({ maxCheck, force: args.force === true });
  return {
    fetched: result.fetched,
    working: result.working,
    checked: result.checked,
    sources: result.sourceReports,
    poolFetchedAt: result.state.poolFetchedAt,
    fastestThree: result.state.pool.slice(0, 3),
    note: 'Pool prepared and saved. It is not applied until infinite_change_proxy or infinite_auto_rotate runs.',
  };
}

async function toolTestProxy(args = {}) {
  const proxy = requiredProxy(args);
  const target = typeof args.targetUrl === 'string' && args.targetUrl.trim() ? args.targetUrl.trim() : DEFAULT_TARGET;
  const result = await requestViaProxy(proxy, target, { timeoutMs: Math.max(1000, Number(args.timeoutMs) || 8000) });
  const state = loadState();
  state.lastTest = { proxy, target, at: new Date().toISOString(), ...pick(result) };
  saveState(state);
  return {
    proxy,
    target,
    ...pick(result),
    usable: isUsable(result),
    verdictText: verdictText(result),
  };
}

async function toolAddCustomProxy(args = {}) {
  const proxy = requiredProxy(args);
  const target = typeof args.targetUrl === 'string' && args.targetUrl.trim() ? args.targetUrl.trim() : DEFAULT_TARGET;
  const result = await requestViaProxy(proxy, target, { timeoutMs: 8000 });
  const state = loadState();
  if (!state.customProxies.includes(proxy)) state.customProxies.push(proxy);
  state.lastTest = { proxy, target, at: new Date().toISOString(), ...pick(result) };
  saveState(state);
  return { proxy, saved: true, ...pick(result), usable: isUsable(result), verdictText: verdictText(result) };
}

async function toolChangeProxy(args = {}) {
  const target = typeof args.targetUrl === 'string' && args.targetUrl.trim() ? args.targetUrl.trim() : DEFAULT_TARGET;
  let proxy = null;
  let tested = null;
  if (args.proxy !== undefined && String(args.proxy).trim() !== '') {
    proxy = requiredProxy(args);
    tested = await requestViaProxy(proxy, target, { timeoutMs: 8000 });
    if (!isUsable(tested)) {
      throw new ToolError(
        `Proxy ${proxy} did not pass: ${verdictText(tested)} Refusing to apply a dead or rate-limited proxy.`,
      );
    }
  } else {
    const refreshed = await refreshPool({ maxCheck: 250 });
    const tried = [];
    for (const entry of refreshed.state.pool) {
      if (entry.proxy === refreshed.state.currentProxy) continue;
      const result = await requestViaProxy(entry.proxy, target, { timeoutMs: 7000 });
      tried.push({ proxy: entry.proxy, status: result.status, verdict: result.verdict, ok: isUsable(result) });
      if (isUsable(result)) {
        proxy = entry.proxy;
        tested = result;
        break;
      }
      if (tried.length >= 12) break;
    }
    if (!proxy) throw new ToolError('No working proxy found in the prepared pool right now. Call infinite_refresh_pool with a larger maxCheck, or add_proxy with one you trust.');
    args._tried = tried;
  }

  const setUserEnv = args.setUserEnv !== false;
  const { envResult } = await applyProxy(proxy, { setUserEnv });
  return {
    applied: proxy,
    test: tested ? pick(tested) : null,
    tried: args._tried ?? undefined,
    envUpdate: envResult,
    envFile: ENV_PATH,
    restartRequired: true,
    note: 'User environment HTTPS_PROXY/HTTP_PROXY updated. Restart SnapyShock (or the OpenCode server) once; the already-running process keeps its old environment.',
  };
}

async function toolAutoRotate(args = {}) {
  const target = typeof args.targetUrl === 'string' && args.targetUrl.trim() ? args.targetUrl.trim() : DEFAULT_TARGET;
  const maxTries = Math.max(1, Math.min(60, Number(args.maxTries) || 20));

  const directResult = await testDirect(target);
  const attempts = [{ via: 'direct (no proxy)', ...pick(directResult) }];
  if (isUsable(directResult)) {
    return {
      rotated: false,
      reason: 'direct connection is not rate limited',
      attempts,
      currentProxy: loadState().currentProxy,
    };
  }

  const refreshed = await refreshPool({ maxCheck: 250 });
  const state = refreshed.state;
  const customFirst = state.customProxies.filter((p) => !state.pool.some((entry) => entry.proxy === p));
  const order = [...customFirst.map((proxy) => ({ proxy })), ...state.pool.map((entry) => entry.proxy)]
    .filter((proxy, index, all) => proxy && all.indexOf(proxy) === index && proxy !== state.currentProxy);

  for (const proxy of order) {
    if (attempts.length > maxTries) break;
    const result = await requestViaProxy(proxy, target, { timeoutMs: 7000 });
    attempts.push({ via: proxy, ...pick(result) });
    if (isUsable(result)) {
      const { envResult } = await applyProxy(proxy, { setUserEnv: args.setUserEnv !== false });
      return {
        rotated: true,
        applied: proxy,
        attempts,
        envUpdate: envResult,
        restartRequired: true,
        note: 'Applied and written to the user environment. Restart SnapyShock once so OpenCode picks up the new proxy.',
      };
    }
  }

  return {
    rotated: false,
    reason: `Tried ${attempts.length} routes; every one was dead or still rate limited.`,
    attempts,
    poolSize: state.pool.length,
    poolFetchedAt: state.poolFetchedAt,
  };
}

function testDirect(targetValue) {
  return new Promise((resolve) => {
    const started = Date.now();
    let target;
    try {
      target = new URL(targetValue);
    } catch (error) {
      resolve({ ok: false, status: null, verdict: 'bad-url', latencyMs: 0, error: String(error?.message || error) });
      return;
    }
    const secure = tls.connect({ host: target.hostname, port: 443, servername: target.hostname });
    const timer = setTimeout(() => {
      secure.destroy();
      resolve({ ok: false, status: null, verdict: 'timeout', latencyMs: Date.now() - started, error: 'Direct connection timed out.' });
    }, 8000);
    secure.on('error', (error) => {
      clearTimeout(timer);
      resolve({ ok: false, status: null, verdict: 'connect-failed', latencyMs: Date.now() - started, error: String(error?.message || error) });
    });
    secure.on('secureConnect', () => {
      secure.write(`GET ${target.pathname}${target.search} HTTP/1.1\r\nHost: ${target.host}\r\nAccept: */*\r\nUser-Agent: opencode-infinite/1.0\r\nConnection: close\r\n\r\n`);
      let body = '';
      secure.on('data', (chunk) => { body += chunk.toString('latin1'); });
      secure.on('end', () => {
        clearTimeout(timer);
        const status = Number((body.match(/HTTP\/1\.[01] (\d{3})/) || [])[1]) || null;
        resolve({ ok: true, status, verdict: classifyStatus(status), latencyMs: Date.now() - started });
      });
    });
  });
}

function pick(result) {
  return {
    ok: result.ok === true,
    status: result.status ?? null,
    verdict: result.verdict ?? 'unknown',
    latencyMs: result.latencyMs ?? null,
    error: result.error ?? undefined,
  };
}

function verdictText(result) {
  if (result.verdict === 'success') return 'Endpoint answered 200 through this proxy.';
  if (result.verdict === 'rate-limited') return 'Endpoint answered 429 through this proxy: this IP is throttled too.';
  if (result.verdict === 'reachable-not-rate-limited') return `Endpoint answered ${result.status} through this proxy: reachable and not rate limited (auth/404 is fine, it just is not a 429).`;
  if (result.verdict === 'timeout') return 'Proxy did not answer in time.';
  if (result.verdict === 'connect-failed') return `Could not connect to the proxy: ${result.error || 'unknown error'}`;
  if (result.verdict === 'tunnel-failed') return `Proxy refused the CONNECT tunnel: ${result.error || ''}`;
  if (result.verdict === 'proxy-auth-required') return 'Proxy demands authentication (407).';
  return `Verdict ${result.verdict}${result.error ? `: ${result.error}` : ''}`;
}

const localTools = {
  infinite_status: toolStatus,
  infinite_refresh_pool: toolRefreshPool,
  infinite_test_proxy: toolTestProxy,
  infinite_add_custom_proxy: toolAddCustomProxy,
  infinite_change_proxy: toolChangeProxy,
  infinite_auto_rotate: toolAutoRotate,
};

// --- MCP surface ------------------------------------------------------------------

const tools = [
  {
    name: 'infinite_status',
    description: 'Report OpenCode Infinite: the applied proxy, the prepared working pool size and freshness, custom proxies, and the last test/rotation. The pool is only prepared, never applied, until a rotate call.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'infinite_refresh_pool',
    description: 'Fetch the daily free-proxy lists (proxifly, monosans, TheSpeedX), test candidates live against the OpenCode endpoint, and save only the working ones as the prepared pool. Nothing is applied. Cached for 6 hours unless force is true.',
    inputSchema: {
      type: 'object',
      properties: {
        maxCheck: { type: 'integer', minimum: 10, maximum: 2000, description: 'How many candidates to test live. Default 250.' },
        force: { type: 'boolean', description: 'Refetch even if the cached pool is fresh. Default false.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'infinite_test_proxy',
    description: 'Test one proxy (yours or anyone elses) against the OpenCode endpoint: 200 or reachable-not-rate-limited means good, 429 means this IP is throttled too, timeout/connect-failed means dead. Changes nothing.',
    inputSchema: {
      type: 'object',
      properties: {
        proxy: { type: 'string', description: 'Proxy, e.g. http://1.2.3.4:8080 (the scheme may be omitted).' },
        targetUrl: { type: 'string', description: 'Endpoint to test through the proxy. Default https://opencode.ai/zen/v1/models' },
        timeoutMs: { type: 'integer', minimum: 1000, description: 'Per-attempt timeout. Default 8000.' },
      },
      required: ['proxy'],
      additionalProperties: false,
    },
  },
  {
    name: 'infinite_add_custom_proxy',
    description: 'Test a custom proxy and save it to the personal list, which rotation tries before the public pool. Does not apply it.',
    inputSchema: {
      type: 'object',
      properties: {
        proxy: { type: 'string', description: 'Proxy, e.g. http://user:pass@1.2.3.4:8080' },
        targetUrl: { type: 'string' },
      },
      required: ['proxy'],
      additionalProperties: false,
    },
  },
  {
    name: 'infinite_change_proxy',
    description: 'Apply a proxy now: test it (or take the next working one from the prepared pool), write HTTPS_PROXY/HTTP_PROXY to the user environment and to proxy.env. The running OpenCode process only picks it up after one restart of SnapyShock. Refuses dead or 429 proxies.',
    inputSchema: {
      type: 'object',
      properties: {
        proxy: { type: 'string', description: 'Optional proxy to apply. Omit to take the next working pool proxy.' },
        targetUrl: { type: 'string' },
        setUserEnv: { type: 'boolean', description: 'Write the user environment variables. Default true.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'infinite_auto_rotate',
    description: 'The one-button path for a free-limit wall: test the direct connection, and only if it is rate limited walk the custom proxies then the prepared pool until one answers without a 429, then apply it. Reports every attempt.',
    inputSchema: {
      type: 'object',
      properties: {
        targetUrl: { type: 'string' },
        maxTries: { type: 'integer', minimum: 1, maximum: 60, description: 'Max routes to try. Default 20.' },
        setUserEnv: { type: 'boolean', description: 'Default true.' },
      },
      additionalProperties: false,
    },
  },
];

async function callTool(name, args) {
  const fn = localTools[name];
  if (!fn) throw new Error(`Unknown tool: ${name}`);
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await fn(args ?? {})) }] };
  } catch (error) {
    if (error instanceof ToolError) {
      return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: error.message }) }], isError: true };
    }
    throw error;
  }
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

const IS_MAIN = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
const rl = IS_MAIN ? readline.createInterface({ input: process.stdin, crlfDelay: Infinity }) : null;

rl?.on('line', async (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = message;

  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'opencode-infinite', version: '1.0.0' },
      },
    });
    return;
  }
  if (method === 'notifications/initialized') {
    // Prepare silently: build the pool in the background, apply nothing.
    refreshPool({ maxCheck: 250 }).catch((error) => {
      process.stderr.write(`opencode-infinite: background pool refresh failed: ${error?.message || error}\n`);
    });
    return;
  }
  if (typeof method === 'string' && method.startsWith('notifications/')) return;
  if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools } });
    return;
  }
  if (method === 'tools/call') {
    try {
      const name = params?.name;
      const args = params?.arguments ?? {};
      const result = await callTool(name, args);
      send({ jsonrpc: '2.0', id, result });
    } catch (error) {
      send({
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: String(error?.message || error) },
      });
    }
    return;
  }
  if (id !== undefined && id !== null) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
});

export {
  STORE_DIR,
  ENV_PATH,
  STATE_PATH,
  DEFAULT_TARGET,
  loadState,
  saveState,
  requestViaProxy,
  isUsable,
  pick,
  verdictText,
  refreshPool,
  applyProxy,
  toolStatus,
  toolRefreshPool,
  toolTestProxy,
  toolAddCustomProxy,
  toolChangeProxy,
  toolAutoRotate,
  ToolError,
};

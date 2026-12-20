import { connectHost, HostRequestError } from '@snapyshock/sdk';
import { applyHostReady } from '@snapyshock/sdk/ui';
import type { HostReadyContext } from '@snapyshock/sdk';

const host = connectHost();
const root = document.querySelector<HTMLElement>('#root');
if (!root) throw new Error('Missing #root');

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

const banner = el('div', 'banner');
banner.hidden = true;
const head = el('div', 'head');
const title = el('div', 'title', 'OpenCode Infinite');
const routePill = el('span', 'pill', 'Checking…');
head.append(title, routePill);

const urbanCard = el('div', 'card');
const urbanLabel = el('div', 'label', 'Urban VPN route');
const urbanEgress = el('div', 'big', '—');
const urbanMeta = el('div', 'sub', 'Reading Urban VPN state…');
urbanCard.append(urbanLabel, urbanEgress, urbanMeta);

// --- WARP card ---
const warpCard = el('div', 'card');
const warpLabel = el('div', 'label', 'Automatic rotation (Cloudflare WARP)');
const egress = el('div', 'big', '—');
const warpMeta = el('div', 'sub', 'Reading WARP state…');
const warpRow = el('div', 'row');
const rotateBtn = el('button', 'primary', 'Rotate now');
const setupBtn = el('button', '', 'Set up WARP rotation');
const autoLabel = el('label', 'row');
const autoCheck = document.createElement('input');
autoCheck.type = 'checkbox';
autoLabel.append(autoCheck, document.createTextNode('Auto-rotate when OpenCode hits the free limit'));
warpCard.append(warpLabel, egress, warpMeta, warpRow, autoLabel);

// --- Tor card ---
const torCard = el('div', 'card');
const torLabel = el('div', 'label', 'Tor route (manual, no admin needed)');
const torEgress = el('div', 'big', '—');
const torMeta = el('div', 'sub', 'Reading Tor state…');
const torRow = el('div', 'row');
const torRotateBtn = el('button', 'primary', 'Rotate now');
const torApplyBtn = el('button', '', 'Apply Tor proxy');
torRow.append(torRotateBtn, torApplyBtn);
torCard.append(torLabel, torEgress, torMeta, torRow);

// --- watcher + history ---
const watchCard = el('div', 'card');
const watchLabel = el('div', 'label', 'Watcher');
const watchBody = el('dl', 'kv');
watchCard.append(watchLabel, watchBody);

// --- proxy pool card ---
const poolCard = el('div', 'card');
const poolLabel = el('div', 'label', 'Proxy pool (manual fallback, needs restart)');
const poolMeta = el('div', 'sub', 'Reading pool…');
const poolRow = el('div', 'row');
const nextBtn = el('button', '', 'Next working proxy');
const poolRotateBtn = el('button', '', 'Auto-rotate proxy');
const refreshBtn = el('button', '', 'Refresh pool');
poolRow.append(nextBtn, poolRotateBtn, refreshBtn);
const customRow = el('div', 'row');
const customInput = el('input');
customInput.type = 'text';
customInput.placeholder = 'http://user:pass@host:port';
const testBtn = el('button', '', 'Test');
const addBtn = el('button', '', 'Save custom');
const applyBtn = el('button', '', 'Apply custom');
customRow.append(customInput, testBtn, addBtn, applyBtn);
poolCard.append(poolLabel, poolMeta, poolRow, customRow);

const outputLabel = el('div', 'label', 'Activity');
const output = el('pre', '', 'Ready.');
const foot = el('div', 'foot', 'Everything runs locally. Nothing is applied until a rotation runs or you press a proxy button.');

root.append(banner, head, urbanCard, warpCard, torCard, watchCard, poolCard, outputLabel, output, foot);

type Status = {
  warp: { installed: boolean; state: string; taskInstalled: boolean; egressIp: string; route: string; routing: boolean };
  settings: { autoRotate: boolean };
  watcher: Record<string, unknown>;
  history: Array<{ at: string; before: string; after: string; changed: boolean }>;
  rotationsToday: number;
  pool: {
    currentProxy: string | null;
    poolSize: number;
    poolFetchedAt: string | null;
    poolAgeMinutes: number | null;
    poolFresh: boolean;
    customProxies: string[];
    lastRotate: unknown;
    lastTest: unknown;
  };
  tor: { running: boolean; exitIp: string; proxy: string; active: boolean };
  urban?: { installed: boolean; connected: boolean; adapter: string; egressIp: string | null; active: boolean };
};

let busy = false;

function setBusy(value: boolean): void {
  busy = value;
  for (const button of [rotateBtn, setupBtn, torRotateBtn, torApplyBtn, nextBtn, poolRotateBtn, refreshBtn, testBtn, addBtn, applyBtn]) {
    button.disabled = value;
  }
  rotateBtn.textContent = value ? 'Working…' : 'Rotate now';
  torRotateBtn.textContent = value ? 'Working…' : 'Rotate now';
}

function showOutput(value: unknown): void {
  try {
    output.textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  } catch {
    output.textContent = String(value);
  }
}

function showBanner(text: string, isError = false): void {
  banner.hidden = !text;
  banner.className = isError ? 'banner err' : 'banner';
  banner.textContent = text;
}

async function request(pathName: string, body?: Record<string, unknown>): Promise<unknown> {
  const result = await host.serviceRequest({
    method: body === undefined ? 'GET' : 'POST',
    path: pathName,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let parsed: unknown = result.body;
  try {
    parsed = JSON.parse(result.body);
  } catch {
    // plain text answer
  }
  if (result.status >= 400) {
    const message = parsed && typeof parsed === 'object' && 'error' in parsed ? String((parsed as { error: unknown }).error) : `HTTP ${result.status}`;
    throw new Error(message);
  }
  return parsed;
}

function render(status: Status): void {
  const { warp, watcher, pool } = status;
  const tor = status.tor;
  const urban = status.urban ?? { installed: false, connected: false, adapter: 'UrbanVPN', egressIp: null, active: false };

  urbanEgress.textContent = urban.connected && urban.egressIp ? urban.egressIp : '—';
  if (urban.connected) {
    urbanMeta.textContent = `Adapter ${urban.adapter} is connected. OpenCode uses this IP. When a limit hits, switch to another server in the Urban VPN app.`;
  } else if (urban.installed) {
    urbanMeta.textContent = `Adapter ${urban.adapter} is not connected. Connect Urban VPN in its app to route OpenCode through it.`;
  } else {
    urbanMeta.textContent = 'Urban VPN is not installed on this machine.';
  }

  torEgress.textContent = tor.exitIp === 'unknown' ? '—' : tor.exitIp;
  if (tor.active) {
    torMeta.textContent = `OpenCode is set to use Tor (${tor.proxy}). ${tor.running ? 'Tor is running.' : 'Tor is not running yet.'}`;
  } else if (tor.running) {
    torMeta.textContent = `Tor is running at ${tor.proxy}, but the active proxy is ${pool.currentProxy ?? 'none'}. Press Apply Tor proxy to route through it.`;
  } else {
    torMeta.textContent = `Tor is not running. Press Rotate now or Apply Tor proxy to start it.`;
  }

  const urbanMode = urban.connected;
  const warpBanner = (text: string, isError = false): void => {
    if (!urbanMode) showBanner(text, isError);
  };
  if (!warp.installed) {
    routePill.textContent = 'WARP missing';
    routePill.className = 'pill warn';
    egress.textContent = '—';
    warpMeta.textContent = 'Cloudflare WARP (the 1.1.1.1 app) is not installed on this machine.';
    warpBanner('Install Cloudflare WARP to rotate the exit IP automatically. Without it, use the proxy pool below.');
    setupBtn.hidden = true;
    rotateBtn.hidden = true;
  } else {
    setupBtn.hidden = warp.taskInstalled;
    rotateBtn.hidden = !warp.taskInstalled;
    egress.textContent = warp.egressIp;
    if (warp.routing) {
      routePill.textContent = 'Routing via WARP';
      routePill.className = 'pill ok';
      warpMeta.textContent = `WARP is ${warp.state} and the exit IP is routed through it. Rotations today: ${status.rotationsToday}.`;
      if (!warp.taskInstalled) warpBanner('Approve the Windows prompt once to enable automatic rotation and the Rotate now button.');
    } else if (warp.state === 'Connected') {
      routePill.textContent = 'Tunnel up, not routing';
      routePill.className = 'pill warn';
      warpMeta.textContent = 'WARP is connected but Cloudflare trace does not report warp=on. Rotate to re-register.';
      if (warp.taskInstalled) warpBanner('The tunnel is up but traffic is not using WARP. Press Rotate now.', true);
      else warpBanner('Set up WARP rotation once to fix routing automatically.');
    } else {
      routePill.textContent = 'WARP off';
      routePill.className = 'pill err';
      warpMeta.textContent = `WARP state: ${warp.state}. Egress IP is your direct connection.`;
      if (warp.taskInstalled) warpBanner('WARP is not connected. Press Rotate now to reconnect it.', true);
      else warpBanner('Set up WARP rotation once to reconnect and rotate automatically.');
    }
    if (warp.taskInstalled) warpBanner('');
  }
  if (urbanMode) {
    routePill.textContent = 'Routing via Urban VPN';
    routePill.className = 'pill ok';
    egress.textContent = urban.egressIp ?? '—';
    warpMeta.textContent = 'WARP is inactive while Urban VPN is the active route. Switch servers in the Urban VPN app instead.';
    const lastResult = watcher.lastResult == null ? '' : String(watcher.lastResult);
    showBanner(lastResult.startsWith('Urban VPN is active') ? lastResult : '');
  }

  autoCheck.checked = status.settings.autoRotate;
  const logFound = watcher.logFound === true;
  const rows: Array<[string, string]> = [
    ['OpenCode log', logFound ? 'watching' : 'not found'],
    ['Last limit hit', String(watcher.lastTriggerAt ?? 'never')],
    ['Last rotation', String(watcher.lastRotateAt ?? 'never')],
    ['Last result', String(watcher.lastResult ?? '—')],
    ['Operating', String(watcher.busy ?? 'idle')],
  ];
  if (watcher.lastError) rows.push(['Last error', String(watcher.lastError)]);
  watchBody.replaceChildren();
  for (const [key, value] of rows) {
    watchBody.append(el('dt', '', key), el('dd', '', value));
  }

  poolMeta.textContent = `${pool.poolSize} working proxies · ${pool.poolFresh ? 'fresh' : 'stale or empty'}${pool.poolAgeMinutes === null ? '' : ` (${pool.poolAgeMinutes} min old)`} · active: ${pool.currentProxy ?? 'none'}`;
  if (pool.currentProxy) {
    foot.textContent = 'Proxy applied: restart SnapyShock/OpenCode once so the new HTTPS_PROXY reaches the OpenCode process.';
  }
}

async function refresh(): Promise<void> {
  try {
    const status = await request('/status') as Status;
    render(status);
  } catch (error) {
    if (error instanceof HostRequestError) {
      if (error.code === 'NO_SERVICE' || error.code === 'SERVICE_FAILED') {
        routePill.textContent = 'Service starting…';
        routePill.className = 'pill warn';
        if (error.code === 'SERVICE_FAILED') showBanner('The OpenCode Infinite service stopped. It restarts on the next refresh.', true);
        return;
      }
      if (error.code === 'DISABLED') {
        routePill.textContent = 'Paused';
        routePill.className = 'pill warn';
        return;
      }
    }
    routePill.textContent = 'Unavailable';
    routePill.className = 'pill err';
    showBanner(String((error as Error)?.message || error), true);
  }
}

async function act(pathName: string, body: Record<string, unknown> | undefined, label: string): Promise<void> {
  if (busy) return;
  setBusy(true);
  showOutput(`${label}…`);
  try {
    const result = await request(pathName, body);
    showOutput(result);
    if (result && typeof result === 'object' && 'error' in result && (result as { error?: unknown }).error) {
      showBanner(String((result as { error: unknown }).error), true);
    }
  } catch (error) {
    showOutput(String((error as Error)?.message || error));
    showBanner(String((error as Error)?.message || error), true);
  } finally {
    setBusy(false);
    await refresh();
  }
}

rotateBtn.addEventListener('click', () => { void act('/rotate', {}, 'Rotating WARP…'); });
torRotateBtn.addEventListener('click', () => { void act('/tor/rotate', {}, 'Getting a new Tor exit IP…'); });
torApplyBtn.addEventListener('click', () => { void act('/tor/apply', {}, 'Starting Tor and applying its proxy…'); });
setupBtn.addEventListener('click', () => { void act('/setup', {}, 'Registering the elevated task (approve the Windows prompt)…'); });
autoCheck.addEventListener('change', () => { void act('/settings', { autoRotate: autoCheck.checked }, 'Saving settings…'); });
nextBtn.addEventListener('click', () => { void act('/pool/change', {}, 'Testing the next working proxy…'); });
poolRotateBtn.addEventListener('click', () => { void act('/pool/auto-rotate', {}, 'Checking the direct route, then rotating proxies…'); });
refreshBtn.addEventListener('click', () => { void act('/pool/refresh', { force: true }, 'Fetching and testing free proxies…'); });
testBtn.addEventListener('click', () => {
  const proxy = customInput.value.trim();
  if (!proxy) return;
  void act('/pool/test', { proxy }, 'Testing proxy…');
});
addBtn.addEventListener('click', () => {
  const proxy = customInput.value.trim();
  if (!proxy) return;
  void act('/pool/add', { proxy }, 'Testing and saving custom proxy…');
});
applyBtn.addEventListener('click', () => {
  const proxy = customInput.value.trim();
  if (!proxy) return;
  void act('/pool/change', { proxy }, 'Testing and applying custom proxy…');
});
banner.addEventListener('click', (event) => {
  if ((event.target as HTMLElement)?.tagName === 'A') {
    event.preventDefault();
    void host.openUrl('https://1.1.1.1/').catch(() => undefined);
  }
});
foot.addEventListener('click', (event) => {
  if ((event.target as HTMLElement)?.tagName === 'A') {
    event.preventDefault();
    void host.openUrl('https://1.1.1.1/').catch(() => undefined);
  }
});

host.onReady((context: HostReadyContext) => {
  applyHostReady(context, document.documentElement);
  void refresh();
});

setInterval(() => {
  if (busy) return;
  if (document.hidden || root.getBoundingClientRect().width === 0) return;
  void refresh();
}, 4000);

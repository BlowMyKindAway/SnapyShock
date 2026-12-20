# OpenCode Infinite

Ships with SnapyShock. Install it from the Integrations catalog and it runs
locally with Node — no account, no key, no extra downloads beyond the daily
free-proxy lists it fetches itself.

## What it does

When OpenCode's free tier starts answering `429`, requests from your IP are
throttled. Routing through a different egress IP makes them pass again.
OpenCode Infinite keeps a pool of free HTTP proxies **tested and ready** so
you rotate in one call instead of hunting for a working proxy by hand.

Nothing is applied behind your back:

- **Install** only adds the MCP server. No proxy is set.
- **`infinite_refresh_pool`** fetches the daily free-proxy lists
  (proxifly, monosans, TheSpeedX), sends a tiny free-model request through
  each candidate to OpenCode, and saves only the proxies that get HTTP 200
  instead of a 429 free-limit error. The pool is cached for 6 hours and
  refreshed on demand.
- **`infinite_test_proxy`** sends the same free-model request through any
  proxy you give it: `200` means that IP has quota left, `429` means that
  IP is throttled too, timeout/connect-failed means dead.
- **`infinite_add_custom_proxy`** tests and saves your own proxy; rotation
  tries your proxies before the public pool.
- **`infinite_change_proxy`** applies a tested proxy: it writes
  `HTTPS_PROXY`/`HTTP_PROXY` (both cases) to your user environment and to
  `proxy.env` next to the state file. Dead or `429` proxies are refused.
- **`infinite_auto_rotate`** is the one-button path: test the direct
  connection, and only if it is rate limited, walk your custom proxies then
  the pool until one answers without a `429`, then apply it. Every attempt
  is reported.

Applying a proxy needs **one restart of SnapyShock** (or the OpenCode
server): a running process keeps the environment it started with, so the
new proxy only takes effect in the next process. That is the only manual
step, and the tool says so.

## State

Kept in `%APPDATA%/opencode/opencode-infinite/`:

- `state.json` — current proxy, prepared pool, your custom proxies, last
  test/rotation.
- `proxy.env` — shell snippet for manually applying the current proxy.

## Honest limits

- Free proxies die fast and vary by the hour; the pool is retested live, and
  `infinite_refresh_pool` with `force: true` rebuilds it.
- A proxy that answers the free-model request with `200` counts as usable
  for rotation. Public proxy IPs and datacenter VPN IPs are often already
  throttled, so the pool can come back empty; that result is accurate.
- Only `http://` proxies are used, over an HTTPS CONNECT tunnel, so traffic
  stays TLS-encrypted end to end. A proxy operator can still see the
  destination host and timing; treat free proxies as untrusted for anything
  sensitive.

## Tools

| Tool | Does |
|---|---|
| `infinite_status` | Applied proxy, pool size/freshness, custom proxies, last test/rotation |
| `infinite_refresh_pool` | Fetch daily lists, test live, save working pool (prepares only) |
| `infinite_test_proxy` | Test one proxy against the endpoint; changes nothing |
| `infinite_add_custom_proxy` | Test and save a personal proxy (applied only by rotation) |
| `infinite_change_proxy` | Apply a tested proxy to the user environment + `proxy.env` |
| `infinite_auto_rotate` | Direct test, then walk custom + pool until a non-429 route applies |

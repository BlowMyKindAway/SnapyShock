<div align="center">
  <img src="packages/ui/src/assets/snapyshock-logo.png" width="72" height="72" alt="SnapyShock Logo" />
  <h1>SnapyShock</h1>
  <p><strong>Run agent work. Keep control. Ship from anywhere.</strong></p>

  [![GitHub stars](https://img.shields.io/github/stars/BlowMyKindAway/SnappyShock?style=flat&labelColor=100F0F&color=66800B)](https://github.com/BlowMyKindAway/SnapyShock/stargazers)
  [![GitHub release](https://img.shields.io/github/v/release/BlowMyKindAway/SnappyShock?style=flat&labelColor=100F0F&color=205EA6)](https://github.com/BlowMyKindAway/SnapyShock/releases/latest)
  [![Discord](https://img.shields.io/badge/Discord-join.svg?style=flat&labelColor=100F0F&color=8B7EC8&logo=discord&logoColor=FFFCF0)](https://discord.gg/7z3y2Tpey4)
  [![License: MIT](https://img.shields.io/badge/License-MIT-black?style=flat&labelColor=100F0F&color=555555)](LICENSE)
</div>

---

**SnapyShock** is a high-control AI coding workspace for desktop and web. Start agent work, inspect live diffs, run autonomous workflows, and ship from anywhere.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/references/desktop_dark.png">
  <img src="docs/references/desktop_light.png" alt="SnapyShock Desktop Workspace">
</picture>

## Key Capabilities

| Feature | Description |
| :--- | :--- |
| **Background Operations** | Agents, schedules, and terminals keep running even after you close the desktop window. |
| **Session Goals** | Give a session a finish line — SnapyShock verifies each turn until the goal is complete. |
| **Multi-Run & Fusion** | Dispatch the same task to multiple models in parallel and combine the strongest results. |
| **Autonomous Workflows** | Trigger workflows on schedules, pull requests, or webhooks (GitHub, GitLab, Linear, Sentry, Stripe, Slack). |
| **Saux Unblocker (AI)** | Built-in captcha & WAF unblocker integration (`Integrations → AI → Saux Unblocker`) with `X-API-Key` support. |
| **Changes Walkthrough** | Turn large diffs into an AI-guided, step-by-step tour. |
| **Preview & Inspect** | Open your app beside the conversation and point at elements to send screenshots, styles, and errors. |
| **Private Remote Access** | Pair devices with a one-time QR code over end-to-end encrypted Private Relay. |

## Quick Start

### Windows / Desktop Installer
Download the latest installer from [GitHub Releases](https://github.com/BlowMyKindAway/SnapyShock/releases/latest), or build locally:

```bash
bun run electron:build
```

### Development (Desktop & Web)
Requires **Node.js 24.14+**, **Bun**, and **pnpm**.

```bash
pnpm install
bun run build:web
bun run electron:dev:bundled
```

### Web Server Only

```bash
bun run start:web
```

### Remote & Mobile Access (LAN / External Tunnel)
To connect from Android or start a Cloudflare Quick Tunnel, launch the server with `--ui-password`:

```bash
bun run --cwd packages/web start -- --ui-password your-password --lan
```
Then open `http://127.0.0.1:3000` → **Settings → External Tunnel → Start tunnel**, or connect your mobile app directly using your PC's LAN IP (`http://<PC-IP>:3000`).

## Links & Legal

- **GitHub:** [BlowMyKindAway/SnappyShock](https://github.com/BlowMyKindAway/SnapyShock)
- **Discord:** [Join SnapyShock Community](https://discord.gg/7z3y2Tpey4)
- **Privacy Policy:** [PRIVACY_POLICY.md](PRIVACY_POLICY.md)
- **Terms of Service:** [TERMS_OF_SERVICE.md](TERMS_OF_SERVICE.md)

## Attribution
SnapyShock is built upon and based on [OpenChamber](https://github.com/openchamber/openchamber) (MIT License).

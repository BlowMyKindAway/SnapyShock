<div align="center">
  <img src="packages/ui/src/assets/snapyshock-logo.png" width="72" height="72" alt="SnapyShock Logo" />
  <h1>SnapyShock</h1>
  <p><strong>Run agent work. Keep control. Ship from anywhere.</strong></p>

  [![GitHub stars](https://img.shields.io/github/stars/BlowMyKindAway/SnapyShock?style=flat&labelColor=100F0F&color=66800B)](https://github.com/BlowMyKindAway/SnapyShock/stargazers)
  [![GitHub release](https://img.shields.io/github/v/release/BlowMyKindAway/SnapyShock?style=flat&labelColor=100F0F&color=205EA6)](https://github.com/BlowMyKindAway/SnapyShock/releases/latest)
  [![Discord](https://img.shields.io/badge/Discord-join.svg?style=flat&labelColor=100F0F&color=8B7EC8&logo=discord&logoColor=FFFCF0)](https://discord.gg/7z3y2Tpey4)
  [![License: MIT](https://img.shields.io/badge/License-MIT-black?style=flat&labelColor=100F0F&color=555555)](LICENSE)
</div>

---

**SnapyShock** is an AI coding workspace for desktop, web, VS Code and mobile. Start agent work, follow live diffs, run workflows on a schedule or a webhook, and keep the work going after the window closes.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/BlowMyKindAway/SnapyShock/blob/main/65e07f32-c130-4564-a350-697307c89ef7.png?raw=true">
  <img src="docs/references/desktop_light.png" alt="SnapyShock Desktop Workspace">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/BlowMyKindAway/SnapyShock/blob/main/docs/references/desktop_dark.png">
  <img src="docs/references/desktop_light.png" alt="SnapyShock Desktop Workspace">
</picture>


## Key Capabilities

| Feature | Description |
| :--- | :--- |
| **Background Operations** | Agents, schedules, and terminals keep running even after you close the desktop window. |
| **Session Goals** | Give a session a finish line. SnapyShock verifies each turn until the goal is complete. |
| **Multi-Run & Fusion** | Dispatch the same task to multiple models in parallel and combine the strongest results. |
| **Autonomous Workflows** | Trigger workflows on schedules, pull requests, or webhooks (GitHub, GitLab, Linear, Sentry, Stripe, Slack). |
| **Saux Unblocker (AI)** | Built-in captcha & WAF unblocker integration (`Integrations → AI → Saux Unblocker`) with `X-API-Key` support. |
| **Changes Walkthrough** | Turn large diffs into an AI-guided, step-by-step tour. |
| **Preview & Inspect** | Open your app beside the conversation and point at elements to send screenshots, styles, and errors. |
| **Private Remote Access** | Pair devices with a one-time QR code over end-to-end encrypted Private Relay. |

## Quick Start

### Desktop installer

Download the latest installer from [GitHub Releases](https://github.com/BlowMyKindAway/SnapyShock/releases/latest), or build it locally:

```bash
bun run electron:build
```

### Development (desktop and web)

Requires Node.js 24.14+, Bun and pnpm.

```bash
pnpm install
bun run build:web
bun run electron:dev:bundled
```

### Web server only

```bash
bun run start:web
```

### Remote and mobile access

Launch the server with a UI password to connect from Android or to start a Cloudflare Quick Tunnel:

```bash
bun run --cwd packages/web start -- --ui-password your-password --lan
```

Then open `http://127.0.0.1:3000` and go to **Settings → External Tunnel → Start tunnel**, or connect the mobile app to your PC's LAN address (`http://<PC-IP>:3000`).

## Links & Legal

- **GitHub:** [BlowMyKindAway/SnappyShock](https://github.com/BlowMyKindAway/SnapyShock)
- **Discord:** [Join SnapyShock Community](https://discord.gg/7z3y2Tpey4)
- **Privacy Policy:** [PRIVACY_POLICY.md](PRIVACY_POLICY.md)
- **Terms of Service:** [TERMS_OF_SERVICE.md](TERMS_OF_SERVICE.md)

## Attribution
SnapyShock is built upon and based on [OpenChamber](https://github.com/openchamber/openchamber) (MIT License).

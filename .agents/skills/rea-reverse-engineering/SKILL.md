---
name: rea-reverse-engineering
description: Reverse engineer a shipped app, binary, APK, .NET assembly, website or Electron bundle with the REA framework. Use when a claim needs a binary, decompilation or runtime evidence instead of source.
---

# REA: reverse engineer anything

Entry point for the REA framework (`morluto/rea`, npm package `rea-agents`). It
works the same on Windows, macOS and Linux: every path below is relative or
built from `npx`, so no machine-specific absolute path is stored anywhere.

## What it covers

- Native binaries: PE, ELF, Mach-O through Ghidra, Hopper, IDA or Kuna hooks.
- Electron and JavaScript apps: `.asar` unpack, bundle analysis, deobfuscation.
- Android APKs: manifest, resources, string tables, classes and API endpoints.
- Managed .NET assemblies: decompile to readable C# or VB.
- Web apps: network traces, client-side logic, payload encoders.

## Connect the MCP server

Add this entry to the MCP configuration of the client you use:

```json
"rea": {
  "command": "npx",
  "args": ["-y", "rea-agents@latest", "mcp"],
  "env": { "REA_MCP_INPUT_SCHEMA_PROFILE": "compact" }
}
```

Windows needs no change: `npx` resolves through `npx.cmd`. On a shell without
Node.js in `PATH`, run `npx` with its full path instead of installing anything
else. After you change this entry, restart the MCP client.

## Command line

The CLI needs no MCP registration and no analysis engine for JavaScript work:

```bash
npx -y rea-agents@latest setup                  # write the client configuration
npx -y rea-agents@latest doctor --client opencode --json
npx -y rea-agents@latest inspect <target-path>
npx -y rea-agents@latest electron unpack <app.asar>
npx -y rea-agents@latest analyze-javascript-application <app-dir> --json
```

Pass paths as they are on the host: `C:\work\app.asar` on Windows, an
`/home/...` or `/mnt/...` path on Linux. Quote a path that holds spaces.

## Method

1. Recon: file type, architecture, packing, obfuscation.
2. Decompile or unpack: extract resources, bundles and symbols.
3. Trace logic: the routine under study, such as auth, keys, network APIs, licence checks.
4. Rebuild: write a clean implementation that matches the observed behaviour.

Keep observations, inferences and unknowns apart, and cite the evidence each
claim rests on.

## Sibling skills in this folder

- `../reverse-engineer-anything/SKILL.md`: when to use REA, target routing, tool list.
- `../rea-tool-design/SKILL.md`: design or change REA tools and contracts.
- `../rea-analysis-optimization/SKILL.md`: performance work on REA analysis.
- `../rea-ci-tests-audit/SKILL.md`: REA test and CI review.
- `../rea-changelog-update/SKILL.md`: REA release notes.

The full REA source (CLI, bridge, native bindings, docs) is not vendored here.
Read it from the package (`npx -y rea-agents@latest --help`) or clone it to any
folder you choose and work there:

```bash
git clone https://github.com/morluto/rea
```

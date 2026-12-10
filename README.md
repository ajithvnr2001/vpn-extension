# SwiftTunnel Browser

> **Ultra-lightweight Chromium Manifest V3 NordVPN Extension + Rust WASM Core, Tokio Native Helper & Swiss Carbon Companion Workbench.**

Inspired by [`ajithvnr2001/litevpn`](https://github.com/ajithvnr2001/litevpn), **SwiftTunnel Browser** brings instant NordVPN API integration, **simultaneous per-website multi-country routing** (e.g., Site 1 → United States, Site 2 → India, Site 3 → Direct ISP), Cloudflare `1.1.1.1` / Google `8.8.8.8` / AdGuard / Quad9 / Custom DoH, real-time **D3 visualizations** (Server Latency Heatmap, Routing Topology Map, Tunnel Health Sparkline), and a **fail-closed Kill Switch** directly into Chrome, Brave, Edge, Arc, and Vivaldi.

![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-38BDF8?style=flat-square)
![Version](https://img.shields.io/badge/Version-4.0.0-22C55E?style=flat-square)
![Agentic](https://img.shields.io/badge/Agents-Claude%20%7C%20ChatGPT%20%7C%20MCP-38BDF8?style=flat-square)
![Rust Core](https://img.shields.io/badge/Core-Rust%20WASM%20%2B%20Tokio-F59E0B?style=flat-square)
![License](https://img.shields.io/badge/License-Apache%202.0-9CA3AF?style=flat-square)

---

## Table of Contents

- [Key Features](#key-features)
- [Architecture Overview](#architecture-overview)
- [Repository Structure](#repository-structure)
- [Quick Start — Load the Chrome Extension (Zero Build)](#quick-start--load-the-chrome-extension-zero-build)
- [Quick Start — Run the Companion Workbench Locally](#quick-start--run-the-companion-workbench-locally)
- [End-to-End Usage Guide](#end-to-end-usage-guide)
  - [1. Authenticate with NordVPN](#1-authenticate-with-nordvpn)
  - [2. Connection Modes & DoH DNS](#2-connection-modes--doh-dns)
  - [3. Server Search & D3 Server Latency Heatmap](#3-server-search--d3-server-latency-heatmap)
  - [4. Per-Website Focus & Multi-Country Routing](#4-per-website-focus--multi-country-routing)
  - [5. D3 Routing Visualization Map](#5-d3-routing-visualization-map)
  - [6. Real-Time Tunnel Health Monitor & Fail-Closed Kill Switch](#6-real-time-tunnel-health-monitor--fail-closed-kill-switch)
  - [7. Import / Export Websites & Secret-Free Backups](#7-import--export-websites--secret-free-backups)
- [Optional: Build the Rust WASM Core & Tokio Native Helper](#optional-build-the-rust-wasm-core--tokio-native-helper)
- [Companion Workbench API Endpoints](#companion-workbench-api-endpoints)
- [Security & Privacy Architecture](#security--privacy-architecture)
- [Troubleshooting & Verification](#troubleshooting--verification)
- [License](#license)

---

## Key Features

- **Native NordVPN API Integration**: Authenticate with a NordVPN Access Token (automatically exchanges via `api.nordvpn.com` for official SSL proxy & NordLynx credentials) or manual service credentials.
- **Per-Website Multi-Country Routing**: Assign different NordVPN exit countries to individual websites simultaneously in one browser session (e.g., `site1.com` → **United States**, `site2.com` → **India**, everything else → **Direct ISP**).
- **Three Routing Modes**:
  - **Focus Only**: Only listed websites go through VPN; all other traffic stays fast `DIRECT`.
  - **All Websites**: All traffic uses your default VPN server, while listed websites override with their pinned countries.
  - **Exclude List**: All traffic uses VPN except listed domains, which always bypass `DIRECT`.
- **5 Connection Modes & Encrypted DoH**: `VPN Only`, `1.1.1.1 + VPN`, `8.8.8.8 + VPN`, `1.1.1.1 Only`, and `8.8.8.8 Only`, plus **Cloudflare `1.1.1.1`**, **Google `8.8.8.8`**, **AdGuard `94.140.14.14`**, **Quad9 `9.9.9.9`**, and **Custom HTTPS DoH**.
- **Built-In D3 Visualizations (Inside Both Extension & Workbench)**:
  - **D3 Server Latency Heatmap**: Concurrent direct RTT probes to `*.proxy.nordvpn.com:89` nodes rendered as a color-coded emerald → cyan → amber → crimson matrix with one-click **Fastest** connect.
  - **D3 Routing Visualization Map**: Interactive 3-column SVG topology (`Chrome PAC → Active Sites → Exit Countries / Direct / Kill Switch`) with hover path tracing.
  - **Real-Time Tunnel Health Bar & D3 Sparkline**: Visibility-aware heartbeat monitor (`15s` / `30s` / `Pause` / `Ping Now`) tracking both NordVPN TLS `:89` stability and DoH latency with zero idle CPU usage.
- **Fail-Closed Kill Switch & Leak Protection**: Enforced across Rust core (`swifttunnel-core`), Rust helper (`swifttunnel-helper`), Chrome extension (`background.js`), and Workbench. Drops all traffic to `PROXY 127.0.0.1:1` if the tunnel drops or `chrome.proxy.onProxyError` fires, alongside Chrome WebRTC Leak Shield (`disable_non_proxied_udp`) and zero-DNS-leak LAN bypass.
- **Zero-Dependency Unpacked Extension + Optional Rust Workspace**: Runs immediately in Chromium with a tree-shaken local MV3-safe D3 bundle (`59 KB`), plus full Rust WASM (`opt-level = "z"`, LTO) and Tokio native helper crates.

---

## Architecture Overview

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                        Chromium Browser (MV3 Extension)                    │
│  ┌──────────────────────────────────────────────────────────────────────┐  │
│  │ Popup UI (popup.html / popup.js / core/d3-lite.js)                   │  │
│  │  • Tunnel Health Bar + D3 Sparkline   • Servers + D3 Latency Heatmap │  │
│  │  • Sites + Per-Site Country + D3 Map  • Tools (Token, DoH, Kill Sw.) │  │
│  └───────────────────────────────┬──────────────────────────────────────┘  │
│                                  │ chrome.runtime.sendMessage              │
│  ┌───────────────────────────────▼──────────────────────────────────────┐  │
│  │ Service Worker (background.js + core/engine.js)                      │  │
│  │  • Compiles zero-DNS-leak PAC script (per-site *.proxy.nordvpn.com)  │  │
│  │  • Per-request onAuthRequired proxy auth (no global counter bug)     │  │
│  │  • Fail-closed Kill Switch (PROXY 127.0.0.1:1 on drop/onProxyError)  │  │
│  │  • Live concurrent RTT prober, heartbeat monitor & DoH leak checker  │  │
│  └───────────┬────────────────────────────────────────────┬─────────────┘  │
└──────────────┼────────────────────────────────────────────┼────────────────┘
               │ HTTPS TLS :89 (SNI *.proxy.nordvpn.com)    │ Native Messaging (Optional)
               ▼                                            ▼
┌──────────────────────────────┐             ┌───────────────────────────────┐
│   NordVPN Global Edge Nodes  │             │ Rust Workspace (rust/)        │
│  • Site 1 → us*.proxy...:89  │             │  • swifttunnel-core (WASM)    │
│  • Site 2 → in*.proxy...:89  │             │  • swifttunnel-helper (Tokio) │
│  • Unlisted → DIRECT (ISP)   │             │    Local SOCKS5 + DoH + KS    │
└──────────────────────────────┘             └───────────────────────────────┘
```

---

## Repository Structure

```text
.
├── extension/                       # Ready-to-load Chromium Manifest V3 extension
│   ├── manifest.json                # MV3 manifest (v4.0.0)
│   ├── background.js                # Service worker: PAC, auth, heartbeat, batch ping, Kill Switch, Agent Dispatcher
│   ├── popup.html / popup.css       # Swiss Carbon 4-tab popup UI + D3 cards + Agent Access card
│   ├── popup.js                     # Extension UI logic + D3 Heatmap, Routing Map & Sparkline
│   ├── agent.html / agent.css       # Dedicated Browser Agent Console tab (DOM/Playwright/Batch Runner)
│   ├── agent.js                     # Agent Console controller + Live Audit Log viewer (secret-redacted)
│   ├── core/
│   │   ├── engine.js                # 1:1 JS mirror of Rust swifttunnel-core (PAC, route evaluator, #code search, DoH)
│   │   ├── agent.js                 # Canonical 19-tool registry, permission tiers, token sanitizer
│   │   └── d3-lite.js               # Local tree-shaken MV3-CSP-compliant D3 ES module (~59 KB)
│   ├── icons/                       # Extension icons (16, 48, 128 px)
│   └── README.md                    # Bundled offline user manual inside downloadable ZIP
├── mcp/
│   └── swifttunnel-mcp.mjs          # Zero-dependency stdio MCP bridge for Claude Desktop / Code / Cursor
├── rust/                            # Optional Rust WASM core & Tokio native helper workspace
│   ├── Cargo.toml                   # Workspace root
│   ├── build.sh                     # Compiles WASM (opt-level="z", LTO) & release helper binary
│   ├── crates/
│   │   ├── swifttunnel-core/        # Rust PAC compiler, domain normalizer, #code search, Kill Switch
│   │   └── swifttunnel-helper/      # Tokio native messaging daemon (SOCKS5 bridge, DoH, KS, MCP :3939)
│   └── native-messaging/
│       └── com.swifttunnel.helper.json
├── src/                             # React + TypeScript + Tailwind + D3 Companion Workbench
│   ├── App.tsx                      # Workbench shell, Agent Hub, Route Tester, Rust Inspector, Docs & Guide
│   ├── components/                  # ExtensionPopup, AgentHubView, RoutingVisualizationCard, ServerLatencyHeatmap,
│   │                                # TunnelHealthIndicator, RouteTester, RustInspector, InstallGuideView
│   ├── hooks/useHeartbeatMonitor.ts # Visibility-aware real-time heartbeat hook
│   └── lib/                         # Core TypeScript routing engine, NordVPN API client & Agent OpenAPI schema
├── server.ts                        # Express + WS backend: NordVPN API proxy, MCP/OpenAPI bridge, TCP :89 pinger, ZIP packager
├── package.json
└── .env.example
```

---

## Quick Start — Load the Chrome Extension (Zero Build)

You can load the extension directly from this repository without installing Node or Rust:

1. Open your Chromium browser and navigate to:
   - Chrome: `chrome://extensions`
   - Brave: `brave://extensions`
   - Edge: `edge://extensions`
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the **`extension/`** directory from this repo.
4. Pin **SwiftTunnel** to your toolbar and open **Tools** to verify your NordVPN Access Token (or switch to `1.1.1.1 Only` / `8.8.8.8 Only` for zero-token DNS mode).

---

## Quick Start — Run the Companion Workbench Locally

The web Workbench includes an interactive popup simulator, **Agent Hub** (Claude MCP / Chrome Agent Tab / ChatGPT Actions / Rust Native), live PAC route tester, D3 topology/heatmap views, Rust source inspector, end-to-end Docs & Guide, and one-click **Extension v4.0 ZIP packager**. Set `PORT=3100` (optional) if port `3000` is occupied.

### Prerequisites
- Node.js `>= 20`

### Run in Development
```bash
npm install
npm run dev
```
Open [http://localhost:3000](http://localhost:3000).

### Production Build & Type Check
```bash
npm run lint
npm run build
NODE_ENV=production npm start
```

---

## End-to-End Usage Guide

### 1. Authenticate with NordVPN
1. Go to **Nord Account → Services → NordVPN → Manual setup → Generate new token**.
2. Open the SwiftTunnel popup → **Tools** tab → paste your token and click **Verify**.
   - Alternatively, enter your Nord **Service username** and **Service password** under **Manual Service Credentials**.
3. Credentials are stored strictly in `chrome.storage.local` and are never written into exports or backups.

### 2. Connection Modes & DoH DNS
In the **Tunnel** tab, choose one of five connection modes:

| Mode | VPN Proxy (`:89`) | Default DNS / DoH |
| --- | --- | --- |
| `VPN Only` | Enabled | NordVPN Tunnel DNS |
| `1.1.1.1 + VPN` | Enabled | Cloudflare `1.1.1.1` DoH |
| `8.8.8.8 + VPN` | Enabled | Google `8.8.8.8` DoH |
| `1.1.1.1 Only` | Direct | Cloudflare `1.1.1.1` DoH |
| `8.8.8.8 Only` | Direct | Google `8.8.8.8` DoH |

You can also override DoH with **AdGuard (`94.140.14.14`)**, **Quad9 (`9.9.9.9`)**, or any public `https://.../dns-query` URL in **Tools**.

### 3. Server Search & D3 Server Latency Heatmap
1. Open the **Servers** tab and search by:
   - Country or city: `united states`, `india`, `japan`, `singapore`, `london`
   - Server code: `#5645`, `us#5645`, `in217`
   - Code range: `100-115`, `us 5000-5020`
2. Click **Heatmap** to concurrently ping up to 18 visible `*.proxy.nordvpn.com:89` nodes directly.
3. Inspect color-coded latency tiles (**Emerald `<120ms`** → **Cyan `120–240ms`** → **Amber `240–400ms`** → **Crimson `400ms+`**) and click **Fastest** (or any tile) to connect immediately.

### 4. Per-Website Focus & Multi-Country Routing
To route **Site 1 through the United States** and **Site 2 through India** at the exact same time:
1. Ensure **Tunnel** is **Connected** (in `VPN Only`, `1.1.1.1 + VPN`, or `8.8.8.8 + VPN` mode).
2. Go to the **Sites** tab and pick **Focus Only** (unlisted sites stay Direct) or **All Websites** (unlisted sites use the primary VPN server).
3. Add **Site 1** (e.g., `ipinfo.io` or click **Focus Current Tab**), then select **United States (US)** from its **Location** dropdown.
4. Add **Site 2** (e.g., `ifconfig.me`), then select **India (IN)** from its **Location** dropdown.
5. SwiftTunnel automatically resolves the fastest online `proxy_ssl` node in each country, recompiles Chrome's PAC script, and applies both exit locations simultaneously. Click **Test** on either site to verify live routing.

### 5. D3 Routing Visualization Map
Located at the top of the **Sites** tab (and in the Workbench):
- Visualizes `Chrome PAC` → `Active Websites` → `Assigned Exit Countries / Direct / Kill Switch`.
- Color legend: **Green** (custom per-site country), **Cyan** (default VPN tunnel), **Gray** (Direct ISP bypass), **Red** (Kill Switch locked).
- Hover any website or country pill to highlight its route.

### 6. Real-Time Tunnel Health Monitor & Fail-Closed Kill Switch
- Click the **Tunnel Health** status bar at the top of the popup (visible on every tab) to view the expandable **D3 Latency Sparkline** (NordVPN TLS `:89` RTT + DoH RTT across the last 16 samples), rolling stability %, and `15s` / `30s` / `Pause` / `Ping Now` controls.
- Enable **Kill Switch** in **Tools**: if Chrome reports a proxy drop (`chrome.proxy.onProxyError`) or a heartbeat fails, SwiftTunnel switches PAC to `PROXY 127.0.0.1:1` (fail-closed sinkhole) and sets the toolbar badge to red `BLK` until you reconnect to a healthy server or disable Kill Switch.

### 7. Import / Export Websites & Secret-Free Backups
- **Sites → Export / Import**: Plain-text `.txt` / `.csv` domain lists (supports `#` comments and `*.wildcard.com`).
- **Tools → Export JSON / Import JSON**: Full secret-free configuration backup including all per-site country assignments, DNS preset, and Kill Switch / Leak Shield preferences.

### 8. Universal Agentic Control (Claude · ChatGPT · MCP · Headless Chromium)
1. Enable **Agent Control** inside the Chrome extension (**Tools → Agent Access**), pick a permission tier (**Read-Only**, **Standard**, or **Full**), optionally set a custom loopback **Bridge URL** (`ws://127.0.0.1:<port>/api/agent/ws`), and copy your **Agent Pairing Token** (`st_agent_*`).
2. Remember there are **two separate credentials**: `st_agent_*` authorizes AI agents to talk to the extension, while opening a VPN tunnel still requires NordVPN credentials verified in **Tools** (or via Full-tier write-only `configure_nord_credentials`).
3. Connect using whichever AI environment you run:
   - **Claude Desktop / Claude Code / Cursor (MCP)**: Run `mcp/swifttunnel-mcp.mjs` with `SWIFTTUNNEL_BRIDGE_URL=http://127.0.0.1:3000` and `SWIFTTUNNEL_TOKEN=<token>`.
   - **Claude in Chrome / ChatGPT Browser / Playwright**: Click **Open Agent Console Tab** (`agent.html`) to use accessible DOM controls or the secret-redacted JSON Batch Command Runner.
   - **ChatGPT Custom GPT Actions / OpenAI SDK**: Import `/api/agent/openapi.json` with Bearer token auth (or call `POST /api/agent/tools/:tool`). Supports single-call atomic `connect({ country: "US", siteRoutingMode: "focus_only", domains: ["example.com"] })`.
   - **Pure-Rust Native Helper**: Enable **Rust Native Messaging Bridge** for an always-on loopback MCP endpoint on `http://127.0.0.1:3939/api/agent/mcp`.
   - **Headless Chromium (`--headless=new`)**: Launch Playwright/Puppeteer with full Chromium (`launchPersistentContext`), `--headless=new`, and `--load-extension=/path/to/extension` (`chrome-headless-shell` does not load MV3 extensions). SwiftTunnel keeps the MV3 worker awake with a 20s WebSocket keepalive and handles `onAuthRequired` silently.
4. Open **Agent Hub** in the Workbench to monitor bridge pairing status, copy client configs, or test any of the 19 tools live.

---

## Optional: Build the Rust WASM Core & Tokio Native Helper

Requires Rust (`rustup`), Cargo, and `wasm-pack`:

```bash
cargo install wasm-pack
cd rust
chmod +x build.sh
./build.sh
```

To register the local native messaging helper on Linux/macOS:

```bash
sudo cp rust/target/release/swifttunnel-helper /usr/local/bin/
cp rust/native-messaging/com.swifttunnel.helper.json \
   ~/.config/google-chrome/NativeMessagingHosts/
```

Update `REPLACE_WITH_YOUR_EXTENSION_ID` inside `com.swifttunnel.helper.json` with your extension ID from `chrome://extensions`.

---

## Companion Workbench API Endpoints

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/api/nord/countries` | `GET` | Cached NordVPN country directory (150 countries) |
| `/api/nord/recommendations` | `GET` | Fastest online `proxy_ssl` servers (optional `countryId`) |
| `/api/nord/search` | `GET` | Smart location / `#code` / range search over cached NordVPN catalog |
| `/api/nord/verify-token` | `POST` | Live NordVPN Access Token verification (credentials never stored server-side) |
| `/api/servers/ping` | `POST` | Concurrent TCP `:89` latency probe for up to 24 `*.proxy.nordvpn.com` hosts |
| `/api/heartbeat` | `POST` | Parallel NordVPN TLS `:89` + DoH resolver health probe |
| `/api/verify-site` | `POST` | Live focused-site reachability & PAC route verifier |
| `/api/diagnostics/leak-check` | `POST` | Cloudflare `1.1.1.1` trace + DoH resolver check |
| `/api/agent/ws` | `WS` | Persistent loopback extension pairing socket |
| `/api/agent/bridge-status` | `GET` | Redacted pairing status for connected Chrome extension |
| `/api/agent/tools` | `GET` | Canonical 19-tool JSON schema catalog |
| `/api/agent/tools/:tool` | `POST` | Execute an agent tool via Bearer token (`401`/`403`/`412`/`400` status codes) |
| `/api/agent/mcp` | `POST` | Streamable MCP JSON-RPC 2.0 endpoint (`initialize`, `ping`, `tools/list`, `tools/call`) |
| `/api/agent/openapi.json` | `GET` | OpenAPI 3.1.0 specification for ChatGPT Actions / OpenAI tools |
| `/api/extension/download` | `POST` | Packages ready-to-load `swifttunnel-chrome-extension-v4.0.zip` (secret-free) |

---

## Security & Privacy Architecture

- **TLS-Exact NordVPN Proxy Mapping**: Converts `*.nordvpn.com` to `*.proxy.nordvpn.com:89` so Chrome validates NordVPN's SSL proxy certificate cleanly without TLS mismatch errors.
- **Per-Request `onAuthRequired`**: Tracks proxy auth attempts per `requestId` (canceling after 2 failures on invalid credentials) so concurrent page assets never collide or spawn infinite login popups.
- **Zero-DNS-Leak PAC**: Uses hostname/IP-literal regex checks instead of `dnsResolve()` / `isInNet()` so Chrome never leaks tunneled hostnames to your ISP resolver.
- **Strict MV3 CSP**: Zero remote `<script>` tags or external CDN dependencies; D3 is tree-shaken and bundled locally in `extension/core/d3-lite.js`.
- **SSRF & Secret Protection**: Server-side ping/DoH endpoints strictly allowlist `*.proxy.nordvpn.com` and public HTTPS resolvers, blocking private/loopback IP ranges. No tokens or passwords are ever logged, committed, or exported.

---

## Troubleshooting & Verification

| Issue | Solution |
| --- | --- |
| **Proxy login prompt or sites fail to load** | Re-verify your NordVPN Access Token (or re-save Manual Service Credentials) in **Tools** and reconnect. |
| **Red `BLK` badge / `ERR_PROXY_CONNECTION_FAILED`** | The **Kill Switch** engaged after a tunnel drop. Select a healthy low-ping server in **Servers → Heatmap**, click **Hop Node**, or disable Kill Switch in **Tools**. |
| **Focused site still shows ISP IP** | Confirm **Tunnel** is Connected, mode includes VPN (`VPN Only`, `1.1.1.1 + VPN`, or `8.8.8.8 + VPN`), and **Sites** is in `Focus Only` or `All Websites` mode. |
| **Verify multi-country routing** | Add `ipinfo.io` → **United States (US)** and `ifconfig.me` → **India (IN)** in **Sites**, then open both in separate tabs simultaneously. |
| **Verify DNS & WebRTC privacy** | Open **Tools → Run Leak & DoH Check** to inspect exit IP, Cloudflare trace POP, TLS version, and DoH latency. |

---

## License

Released under the **Apache-2.0** License.

# SwiftTunnel Browser v4.0 — Complete End-to-End Documentation & User Guide

Ultra-lightweight **Chromium Manifest V3 Extension** (Chrome, Brave, Edge, Arc, Vivaldi) + **Rust WASM Core & Tokio Helper** + **Hardened Universal Agent Control (Claude, ChatGPT, MCP, Headless Chromium)**, built around NordVPN's live API, per-website multi-country routing, Cloudflare `1.1.1.1` / Google `8.8.8.8` / AdGuard / Quad9 / Custom DoH, real-time D3 telemetry, and a fail-closed Kill Switch.

---

## Table of Contents

1. [Installation & Upgrading](#1-installation--upgrading)
2. [Connecting NordVPN (Token or Manual Credentials)](#2-connecting-nordvpn-token-or-manual-credentials)
3. [Connection Modes & DNS-over-HTTPS (DoH)](#3-connection-modes--dns-over-https-doh)
4. [Server Search & D3 Server Latency Heatmap](#4-server-search--d3-server-latency-heatmap)
5. [Per-Website Focus & Multi-Country Routing (Site 1 = US, Site 2 = India)](#5-per-website-focus--multi-country-routing)
6. [D3 Routing Visualization Map](#6-d3-routing-visualization-map)
7. [Real-Time Tunnel Health Monitor & D3 Sparkline](#7-real-time-tunnel-health-monitor--d3-sparkline)
8. [Fail-Closed Kill Switch, WebRTC Shield & LAN Bypass](#8-fail-closed-kill-switch-webrtc-shield--lan-bypass)
9. [Importing & Exporting Websites and Secret-Free Backups](#9-importing--exporting-websites-and-secret-free-backups)
10. [Universal Agentic Control (Claude · ChatGPT · MCP · Headless Chromium)](#10-universal-agentic-control)
11. [Optional: Building the Rust WASM Core & Native Helper](#11-optional-building-the-rust-wasm-core--native-helper)
12. [Architecture & Security Guarantees](#12-architecture--security-guarantees)
13. [Troubleshooting & Live Verification Checklist](#13-troubleshooting--live-verification-checklist)

---

## 1. Installation & Upgrading

### Fresh Install (Zero Dependencies Required)
1. Click **Download Extension v4.0** in the SwiftTunnel Workbench and unzip `swifttunnel-chrome-extension-v4.0.zip`.
2. Open your Chromium browser's extension page:
   - Chrome: `chrome://extensions`
   - Brave: `brave://extensions`
   - Edge: `edge://extensions`
3. Toggle **Developer mode** ON (top-right corner).
4. Click **Load unpacked** and select the extracted **`extension/`** directory (the folder containing `manifest.json`).
5. Pin **SwiftTunnel** to your browser toolbar for one-click access.

### Upgrading from v2.x / v3.x → v4.0
1. Unzip the new `swifttunnel-chrome-extension-v4.0.zip` and replace the old `extension/` folder (or load the new `extension/` folder).
2. In `chrome://extensions`, click the **Reload (↻)** icon on the SwiftTunnel card and confirm the version shows **`4.0.0`**.

---

## 2. Connecting NordVPN (Token or Manual Credentials)

To tunnel browser traffic through NordVPN's SSL proxy (`*.proxy.nordvpn.com:89`), authenticate once inside the extension:

### Option A — NordVPN Access Token (Recommended)
1. Log into your Nord Account dashboard → **Services** → **NordVPN** → **Manual setup** → **Generate new token**.
2. Open the SwiftTunnel extension popup → go to the **Tools** tab.
3. Paste the token into **NordVPN Access Token** and click **Verify**.
4. SwiftTunnel exchanges the token directly with `https://api.nordvpn.com/v1/users/services/credentials` to obtain your official proxy service username/password and NordLynx key, stores them locally in `chrome.storage.local`, and immediately clears the input field.

### Option B — Manual Service Credentials
1. From Nord Account → **Manual setup**, copy your **Service username** and **Service password**.
2. In the extension's **Tools** tab, paste both under **Manual Service Credentials** and click **Save Credentials**.

### Option C — DNS-Only Mode (No NordVPN Account Needed)
Switch the **Tunnel** tab mode to **`1.1.1.1 Only`** or **`8.8.8.8 Only`** to use DoH health checks and privacy tools without entering any NordVPN credentials.

---

## 3. Connection Modes & DNS-over-HTTPS (DoH)

Open the **Tunnel** tab to switch modes at any time:

| Mode | VPN Proxy Tunnel | Default DNS / DoH | Best For |
| --- | --- | --- | --- |
| **`VPN Only`** | NordVPN HTTPS Proxy (`:89`) | NordVPN Tunnel DNS (no DoH override) | Pure NordVPN routing with minimal overhead |
| **`1.1.1.1 + VPN`** | NordVPN HTTPS Proxy (`:89`) | Cloudflare `1.1.1.1` DoH | Fast global DNS + encrypted NordVPN exit |
| **`8.8.8.8 + VPN`** | NordVPN HTTPS Proxy (`:89`) | Google `8.8.8.8` DoH | Google Public DNS + encrypted NordVPN exit |
| **`1.1.1.1 Only`** | Direct (no proxy) | Cloudflare `1.1.1.1` DoH | Lightweight encrypted DNS diagnostics without VPN |
| **`8.8.8.8 Only`** | Direct (no proxy) | Google `8.8.8.8` DoH | Google DoH diagnostics without VPN |

### Additional DNS Presets (Tunnel & Tools Tabs)
- **Mode Default**: Follows the active Connection Mode above.
- **Cloudflare `1.1.1.1`** (`https://cloudflare-dns.com/dns-query`)
- **Google `8.8.8.8`** (`https://dns.google/resolve`)
- **AdGuard Ad-Block `94.140.14.14`** (`https://dns.adguard-dns.com/dns-query`)
- **Quad9 Security `9.9.9.9`** (`https://dns.quad9.net:5053/dns-query`)
- **Custom DoH**: Enter any valid public `https://.../dns-query` URL in the **Tools** tab (private/localhost URLs are blocked for SSRF safety).

---

## 4. Server Search & D3 Server Latency Heatmap

Open the **Servers** tab to browse, search, benchmark, and switch NordVPN nodes:

### Smart Search Syntax
The Rust-mirrored search engine supports:
- **Country / City**: `united states`, `india`, `japan`, `singapore`, `london`, `frankfurt`
- **Exact Server Code**: `#5645`, `us#5645`, `us5645`, `in217`
- **Server Ranges**: `100-115`, `us 5000-5020` (capped at 50 expansions for instant response)
- **Hostname**: `us13599.nordvpn.com` or `us13599.proxy.nordvpn.com`

### Using the D3 Server Latency Heatmap
1. In the **Servers** tab, click **Heatmap** (top-right of the search card).
2. SwiftTunnel pings up to 18 visible NordVPN `*.proxy.nordvpn.com:89` nodes concurrently (bypassing any active VPN tunnel so measurements reflect true direct latency from your connection).
3. Each node tile is shaded on a continuous D3 scale:
   - **Emerald (`#22C55E`)**: `< 120 ms` (Fastest)
   - **Cyan (`#38BDF8`)**: `120–240 ms` (Good)
   - **Amber (`#F59E0B`)**: `240–400 ms` (Moderate)
   - **Crimson (`#EF4444`)**: `> 400 ms` or Timeout
4. Hover any tile to inspect its country, city, server load %, and ping in milliseconds.
5. Click **Fastest** to immediately connect to the lowest-latency server, or click any individual tile / row **Connect** button.
6. Use **Hop Node** in the **Tunnel** tab to jump to a fresh low-load server in the same country.

---

## 5. Per-Website Focus & Multi-Country Routing

SwiftTunnel lets you route **different websites through different countries simultaneously** inside the same Chrome window.

### Three Website Routing Modes (Sites Tab)
1. **Focus Only**: **ONLY** websites in your list use the VPN tunnel. Every other tab, download, and website stays on your fast Direct ISP connection.
2. **All Websites**: All websites route through your primary VPN server, **while** any listed website with a custom country overrides the default and exits through its pinned country.
3. **Exclude List**: All websites route through your primary VPN server **except** the listed domains, which always go `DIRECT` (useful for local banking or streaming).

### Step-by-Step: Site 1 → United States, Site 2 → India
1. Verify your NordVPN token in **Tools**, and click **Connect** in the **Tunnel** tab (using `VPN Only`, `1.1.1.1 + VPN`, or `8.8.8.8 + VPN`).
2. Switch to the **Sites** tab and pick **Focus Only** (or **All Websites**).
3. Add **Site 1** (for example `ipinfo.io` or click **Focus Current Tab** while on that site).
4. Open the **Location** dropdown directly underneath Site 1 and select **United States (US)**.
   - SwiftTunnel fetches the fastest online US `proxy_ssl` node (e.g. `us13599.proxy.nordvpn.com:89`) and pins it to Site 1.
5. Add **Site 2** (for example `ifconfig.me`).
6. Open the **Location** dropdown directly underneath Site 2 and select **India (IN)**.
   - SwiftTunnel fetches the fastest online India `proxy_ssl` node (e.g. `in217.proxy.nordvpn.com:89`) and pins it to Site 2.
7. Both rules compile into a single Chrome PAC script immediately:
   - Opening **Site 1** exits in the **United States**.
   - Opening **Site 2** exits in **India**.
   - Opening any unlisted site in **Focus Only** mode stays on your **Direct ISP** connection.

### Domain Matching Rules
- Typing `https://www.example.com/page` automatically normalizes to `example.com` (covering both `example.com` and all subdomains like `www.example.com`, `api.example.com`).
- Wildcard entries like `*.example.com` are also supported.
- Click **Test** on any site card (or **Verify Site** on the Tunnel tab) to perform a live reachability check and confirm the exact PAC decision (`HTTPS <node>.proxy.nordvpn.com:89` vs `DIRECT`).

---

## 6. D3 Routing Visualization Map

Located at the top of the **Sites** tab (and mirrored in the web Workbench):
- Draws a live 3-column D3 SVG topology: **`Chrome PAC`** → **`Active Sites`** → **`Exit Nodes`**.
- **Color Key**:
  - **Green (`#22C55E`)**: Site pinned to a dedicated per-site country node (e.g. Site 1 → US, Site 2 → IN).
  - **Cyan (`#38BDF8`)**: Site routed through the primary default VPN server.
  - **Gray (`#6B7280`)**: Direct ISP bypass (excluded sites or unlisted traffic in Focus Only mode).
  - **Red (`#EF4444`)**: Kill Switch engaged (`127.0.0.1:1` fail-closed sinkhole).
- Hover any site or exit country pill to highlight its exact end-to-end path and inspect the target proxy hostname. Click **Hide / Show** to collapse the card anytime.

---

## 7. Real-Time Tunnel Health Monitor & D3 Sparkline

Visible in the **top status bar across all 4 extension tabs**:
- Displays live tunnel health (`Healthy`, `Degraded`, `Offline`, `Locked`, or `Standby`), current NordVPN TLS `:89` RTT in milliseconds, and DoH latency.
- Click the **Tunnel Health** bar to expand the live diagnostics drawer:
  - **D3 Latency Sparkline**: Plots the last 16 heartbeat samples for both **Tunnel RTT** (cyan/green line) and **DoH RTT** (amber dashed line).
  - **Stability %**: Rolling percentage of healthy heartbeats.
  - **Interval Controls**: Switch between `15s`, `30s`, `Pause / Resume`, or trigger an instant **`Ping Now`**.
- Heartbeat loops only run while the popup is open (or while the Workbench tab is visible), ensuring **zero idle background CPU or battery drain**.

---

## 8. Fail-Closed Kill Switch, WebRTC Shield & LAN Bypass

Configure all three protection switches in the **Tools** tab:

### Fail-Closed Kill Switch
- When **armed** (`Kill Switch` ON) and the VPN mode is active:
  - If Chrome reports a proxy error (`chrome.proxy.onProxyError`) OR a live heartbeat fails to reach the NordVPN node, SwiftTunnel marks the tunnel unhealthy and immediately compiles a **fail-closed PAC script**:
    ```js
    function FindProxyForURL(url, host) {
      return "PROXY 127.0.0.1:1";
    }
    ```
  - All browser traffic is blocked at the non-listening local sinkhole so your real ISP IP never leaks while the tunnel is down.
  - The extension badge turns red (`BLK`), and the status bar shows **Kill Switch Locked**.
- **How to Recover**: Switch to another healthy server in **Servers** (or click **Hop Node** / reconnect in **Tunnel**), or toggle **Kill Switch** OFF in **Tools**.

### WebRTC Leak Shield
- Sets Chrome's `chrome.privacy.network.webRTCIPHandlingPolicy` to `disable_non_proxied_udp` while connected, preventing websites from discovering your local or ISP IP via STUN/WebRTC.

### LAN Bypass
- Keeps `localhost`, `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, and `.local` hosts `DIRECT` using zero-DNS-leak regex rules (never calling `dnsResolve()` inside PAC), unless Kill Switch is tripped.

---

## 9. Importing & Exporting Websites and Secret-Free Backups

### Website Lists (Sites Tab)
- **Export**: Downloads `swifttunnel-websites.txt` (one domain per line).
- **Import**: Accepts `.txt`, `.csv`, or `.json` files. Supports one domain per line, comma/semicolon-separated values, or `#` comments.

### Full Configuration Backup (Tools Tab)
- **Export JSON**: Downloads `swifttunnel-browser-backup.json` containing your connection mode, DNS preset, routing mode, all focus rules **including per-site country overrides**, excluded domains, Kill Switch, WebRTC Shield, and LAN Bypass settings.
- **Guaranteed Secret-Free**: NordVPN Access Tokens, service usernames, passwords, and NordLynx private keys are **never** written into any exported file or ZIP package.
- **Import JSON**: Restores your entire setup in one click on another browser or device.

---

## 10. Universal Agentic Control

SwiftTunnel **v4.0** lets AI coding agents, desktop assistants, and headless/browser-use agents operate the Chromium extension end-to-end across **19 unified tools** — while remaining **disabled by default** and guarded by a revocable pairing token (`st_agent_*`), 3 permission tiers, strict UI/Console secret redaction, 20-second MV3 WebSocket keepalive, and a live 30-entry Audit Log.

### Security Guardrails
- **Disabled by Default**: Toggle **Enable Agent Access** ON inside the extension **Tools** tab (or `extension/agent.html`) only when an agent needs control.
- **Two Separate Credentials**: The `st_agent_*` pairing token authorizes agents to call extension tools; connecting a NordVPN tunnel still requires verified NordVPN credentials (saved via **Tools** or via `configure_nord_credentials` under **Full** tier).
- **Revocable Pairing Token (`st_agent_*`)**: Auto-generated token stored in `chrome.storage.local` (never written to backups, exported ZIPs, or `#agent-batch-output`). Click **Revoke & Lock** at any time to immediately disable access, rotate the token, and close bridges.
- **3 Permission Tiers**:
  - `read_only`: Status, site rules, fast server search, latency pings, exact PAC route verification, heartbeat, leak checks.
  - `standard` (default): Adds atomic `connect` (supports optional `siteRoutingMode` and `domains[]`), `disconnect`, `hop_server`, `connect_fastest`, `set_connection_mode`, `set_site_routing_mode`, `set_site_rule`, `remove_site_rule`, `focus_active_tab`, `configure_dns`.
  - `full`: Adds `set_security_controls` (Kill Switch, WebRTC Shield, LAN Bypass), custom DoH URLs, and write-only `configure_nord_credentials` for headless provisioning.
- **Custom Loopback Bridge URL**: Running the Companion Server on another port (`PORT=3100 npm start`)? Update the loopback **Bridge URL** (`ws://127.0.0.1:3100/api/agent/ws`) directly inside **Tools** or `agent.html`.
- **Strict Proxy Allowlist**: Agents can only select or hop to verified NordVPN servers or countries (`*.proxy.nordvpn.com:89`); arbitrary proxy hostnames are rejected.

### 5 Ways Agents Connect

#### Option A — Browser Agent Console Tab (`chrome-extension://<id>/agent.html`)
Ideal for **Claude in Chrome**, **ChatGPT Browser**, **Playwright**, or **Computer Use** agents running inside Chromium:
1. Open the extension **Tools** tab → click **Open Agent Console Tab** (or navigate directly to `chrome-extension://<your-extension-id>/agent.html`).
2. Use labeled accessible controls (`#btn-connect`, `#btn-disconnect`, `#btn-connect-fastest`, `#btn-add-site-rule`, `#btn-verify-first`, `#btn-leak`) or paste a JSON tool batch into **`#agent-batch-input`** and click **Execute JSON Command** (`#btn-run-batch`).

#### Option B — Claude Desktop / Claude Code / Cursor (MCP Bridge)
1. Enable **Agent Access** in the extension **Tools** tab and copy the **Pairing Token** (`st_agent_*`).
2. Keep the SwiftTunnel Companion Workbench running (`http://127.0.0.1:3000`, or set `PORT=3100`). The server sends 20-second keepalive pings over `ws://127.0.0.1:<port>/api/agent/ws` to keep Chrome's MV3 service worker responsive.
3. Either point your MCP HTTP client at `http://127.0.0.1:3000/api/agent/mcp` (with header `Authorization: Bearer <token>`) or add the bundled stdio bridge (`mcp/swifttunnel-mcp.mjs`) to `claude_desktop_config.json`:
   ```json
   {
     "mcpServers": {
       "swifttunnel": {
         "command": "node",
         "args": ["/path/to/swifttunnel/mcp/swifttunnel-mcp.mjs"],
         "env": {
           "SWIFTTUNNEL_BRIDGE_URL": "http://127.0.0.1:3000",
           "SWIFTTUNNEL_TOKEN": "st_agent_your_token"
         }
       }
     }
   }
   ```

#### Option C — ChatGPT Custom GPT Actions / OpenAI SDK
1. Point ChatGPT Actions or your agent runner at the live OpenAPI 3.1 schema: `GET http://127.0.0.1:3000/api/agent/openapi.json` (expose via an encrypted tunnel if calling from cloud ChatGPT).
2. Authenticate requests with `Authorization: Bearer <token>` against `POST /api/agent/tools/:tool` or `POST /api/agent/mcp`.

#### Option D — Rust Native Helper Direct MCP (`127.0.0.1:3939`)
When **Allow Rust Native Agent Bridge** is enabled in the extension **Tools** tab and `swifttunnel-helper` is installed, the Rust daemon maintains a persistent `connectNative` port and exposes a full MCP listener (`initialize`, `ping`, `tools/list`, `tools/call`) at `http://127.0.0.1:3939/api/agent/mcp` (`Authorization: Bearer <token>`) — no Node server required.

#### Option E — Headless Chromium Automation (Playwright / Puppeteer `--headless=new`)
1. Launch **full Chromium** with a persistent profile directory (`launchPersistentContext` / `--user-data-dir`) and flags `--headless=new`, `--disable-extensions-except=/abs/path/to/extension`, and `--load-extension=/abs/path/to/extension` (`chrome-headless-shell` ignores Chrome extensions and will not load MV3 workers).
2. Ensure NordVPN credentials are saved in that persistent profile (either once via **Tools** or via Full-tier write-only `configure_nord_credentials`), then connect and route targets in one call (`connect({ country: "US", siteRoutingMode: "focus_only", domains: ["example.com"] })`)—`onAuthRequired` authenticates proxy requests silently with zero browser dialogs.

---

## 11. Optional: Building the Rust WASM Core & Native Helper

The Chrome extension works out-of-the-box with zero build steps. If you also want the compiled Rust WebAssembly engine and local Tokio WireGuard/DoH/Agent helper binary:

```bash
# 1. Install wasm-pack if needed
cargo install wasm-pack

# 2. Build swifttunnel-core (WASM, opt-level = "z" + LTO) and swifttunnel-helper
cd rust
chmod +x build.sh
./build.sh

# 3. Install the native messaging helper (Linux/macOS)
sudo cp target/release/swifttunnel-helper /usr/local/bin/
cp native-messaging/com.swifttunnel.helper.json \
   ~/.config/google-chrome/NativeMessagingHosts/
```

Open `~/.config/google-chrome/NativeMessagingHosts/com.swifttunnel.helper.json` and replace `REPLACE_WITH_YOUR_EXTENSION_ID` with the extension ID shown in `chrome://extensions`.

---

## 12. Architecture & Security Guarantees

- **Strict TLS Certificate Pinning Compatibility**: NordVPN's SSL proxy servers present certificates for `*.proxy.nordvpn.com:89` (not `*.nordvpn.com`). SwiftTunnel automatically maps every server (e.g. `us13599.nordvpn.com` → `us13599.proxy.nordvpn.com:89`) so Chrome never hits TLS mismatch errors.
- **Per-Request Proxy Auth (`onAuthRequired`)**: Tracks retry attempts per `requestId` (never a global counter), so complex multi-asset pages load in parallel without breaking auth or popping infinite Chrome login dialogs.
- **Zero-DNS-Leak PAC Compilation**: Avoids `isInNet()` / `dnsResolve()` in PAC so Chrome never performs local ISP DNS lookups for tunneled domains.
- **100% MV3 CSP Compliant**: Bundles a tree-shaken local D3 ES module (`extension/core/d3-lite.js`, ~59 KB) with zero remote CDN scripts.
- **Identical Rust & Extension Core**: `rust/crates/swifttunnel-core/src/lib.rs` and `extension/core/engine.js` share the same PAC compiler, domain normalizer, `#code` search parser, and fail-closed Kill Switch logic.
- **Constant-Time Token Verification & Zero Credential Exposure**: Pairing tokens are verified with timing-safe comparisons across JS, Node, and Rust; agent status and tool outputs strictly exclude NordVPN tokens, proxy passwords, and NordLynx private keys.

---

## 13. Troubleshooting & Live Verification Checklist

| Symptom | Cause | Fix |
| --- | --- | --- |
| **Sites won't load / Chrome asks for proxy login** | Missing or invalid NordVPN service credentials | Open **Tools**, re-verify your NordVPN Access Token (or save Manual Service Credentials), then reconnect. |
| **All pages fail with proxy connection error** | **Kill Switch** is engaged after a dropped tunnel | Check the red `BLK` badge / **Tunnel Health** bar → pick a healthy node in **Servers** or click **Hop Node** (or toggle Kill Switch off in **Tools**). |
| **Focused site still shows ISP IP** | Site Routing Mode is set to `Exclude List` or the VPN toggle is off | Confirm **Tunnel** shows `Connected`, mode is `VPN Only` / `1.1.1.1 + VPN` / `8.8.8.8 + VPN`, and the domain is enabled in **Sites** under **Focus Only** or **All Websites**. |
| **Want to verify multi-country routing live** | Testing 2 countries at once | Add `ipinfo.io` → **United States (US)** and `ifconfig.me` → **India (IN)** in **Sites**. Open both in separate tabs — each reports its own country IP simultaneously. |
| **Agent returns `401 Unauthorized` or `503 Extension offline`** | Pairing disabled, token rotated, or WS bridge not paired | In the extension **Tools** tab, ensure **Enable Agent Access** is ON, copy the current `st_agent_*` token, and confirm the Workbench bridge shows `Paired`. |
| **Check for DNS / WebRTC leaks** | Verifying privacy | Open **Tools** → click **Run Leak & DoH Check** to verify exit IP, Cloudflare trace location, TLS status, and DoH latency. |

// SwiftTunnel Browser v4.0 — Canonical Agent Tool Registry, Permission Guard & Safe State Redaction
// Shared across extension service worker, full-tab Agent Console, MCP bridge, and OpenAPI schema.

export const AGENT_PERMISSION_TIERS = ['read_only', 'standard', 'full'];

export const AGENT_TOOLS = [
  {
    name: 'get_status',
    tier: 'read_only',
    description:
      'Get current VPN connection state, active server, exit country, DNS/DoH preset, site routing rules, Kill Switch state, tunnel health, and agent permission tier (all secrets redacted).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'connect',
    tier: 'standard',
    description:
      'Connect SwiftTunnel VPN. Optionally target a country ("US", "India"), server query ("#5645", "us13599"), connectionMode, siteRoutingMode ("focus_only"|"all_traffic"|"exclude"), or domains[] to auto-focus in one atomic call.',
    inputSchema: {
      type: 'object',
      properties: {
        country: { type: 'string', description: 'Optional country name or ISO code, e.g. "United States", "US", "India", "IN".' },
        serverQuery: { type: 'string', description: 'Optional server query or #code, e.g. "#5645" or "us13599".' },
        connectionMode: {
          type: 'string',
          enum: ['vpn_only', 'cf_vpn', 'google_vpn', 'cf_only', 'google_only'],
          description: 'Optional connection mode to apply while connecting.',
        },
        siteRoutingMode: {
          type: 'string',
          enum: ['focus_only', 'all_traffic', 'exclude'],
          description: 'Optional site routing mode to apply atomically while connecting.',
        },
        domains: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of domains to add to focusRules (pinned to the selected country if provided).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'disconnect',
    tier: 'standard',
    description: 'Disconnect SwiftTunnel VPN and revert Chrome proxy settings to DIRECT (unless Kill Switch is locked).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'hop_server',
    tier: 'standard',
    description: 'Switch immediately to another low-load NordVPN proxy_ssl server in the current or specified country.',
    inputSchema: {
      type: 'object',
      properties: {
        country: { type: 'string', description: 'Optional country name or 2-letter code.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'set_connection_mode',
    tier: 'standard',
    description: 'Set routing & DNS mode: vpn_only, cf_vpn (1.1.1.1 + VPN), google_vpn (8.8.8.8 + VPN), cf_only, or google_only.',
    inputSchema: {
      type: 'object',
      required: ['mode'],
      properties: {
        mode: {
          type: 'string',
          enum: ['vpn_only', 'cf_vpn', 'google_vpn', 'cf_only', 'google_only'],
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'search_servers',
    tier: 'read_only',
    description: 'Search live NordVPN proxy_ssl servers by country, city, #code, range (e.g. "us 5000-5020"), or hostname.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query (country, city, #code, range, or empty for lowest-load).' },
        limit: { type: 'number', minimum: 1, maximum: 30, description: 'Max results (default 15).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ping_servers',
    tier: 'read_only',
    description: 'Probe live direct HTTPS/TLS :89 latency (ms) across matching NordVPN proxy nodes in parallel.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional country or server query to select nodes to ping.' },
        proxyHostnames: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of *.proxy.nordvpn.com hostnames (max 18).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'connect_fastest',
    tier: 'standard',
    description: 'Ping candidate NordVPN nodes in parallel and automatically connect to the lowest-latency reachable server.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional country or search filter (e.g. "India" or "US").' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'set_site_routing_mode',
    tier: 'standard',
    description: 'Set per-website routing mode: focus_only (only listed sites use VPN), all_traffic (all sites use VPN with optional per-site country overrides), or exclude (listed sites always bypass DIRECT).',
    inputSchema: {
      type: 'object',
      required: ['mode'],
      properties: {
        mode: { type: 'string', enum: ['focus_only', 'all_traffic', 'exclude'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_sites',
    tier: 'read_only',
    description: 'List active focus rules (with assigned per-site exit countries) and excluded domains.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'set_site_rule',
    tier: 'standard',
    description: 'Add or update a website rule and optionally pin it to a specific NordVPN country (e.g. site1 -> "US", site2 -> "India") or add to exclude list.',
    inputSchema: {
      type: 'object',
      required: ['domain'],
      properties: {
        domain: { type: 'string', description: 'Domain or URL to normalize (e.g. "ipinfo.io" or "https://www.bbc.co.uk").' },
        country: { type: 'string', description: 'Optional country name or code ("US", "India", "default" to clear pin).' },
        enabled: { type: 'boolean', description: 'Whether the focus rule is enabled (default true).' },
        exclude: { type: 'boolean', description: 'If true, add domain to excludedDomains (always DIRECT) instead of focusRules.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'remove_site_rule',
    tier: 'standard',
    description: 'Remove a domain from focusRules and/or excludedDomains.',
    inputSchema: {
      type: 'object',
      required: ['domain'],
      properties: {
        domain: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'focus_active_tab',
    tier: 'standard',
    description: 'Read the currently active Chromium browser tab domain and add it to focusRules (optionally pinned to a specific country).',
    inputSchema: {
      type: 'object',
      properties: {
        country: { type: 'string', description: 'Optional country name or ISO code to assign to the active tab domain.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'configure_dns',
    tier: 'standard',
    description: 'Set DNS-over-HTTPS preset (mode_default, cloudflare, google, adguard, quad9). Setting a customDohUrl requires Full Control tier.',
    inputSchema: {
      type: 'object',
      required: ['preset'],
      properties: {
        preset: { type: 'string', enum: ['mode_default', 'cloudflare', 'google', 'adguard', 'quad9', 'custom'] },
        customDohUrl: { type: 'string', description: 'Public HTTPS DoH URL (requires Full Control tier).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'set_security_controls',
    tier: 'full',
    description: 'Update Kill Switch, WebRTC Leak Shield, LAN Bypass, or clear a tripped Kill Switch lock (requires Full Control tier).',
    inputSchema: {
      type: 'object',
      properties: {
        killSwitchEnabled: { type: 'boolean' },
        webRtcLeakShield: { type: 'boolean' },
        lanBypassEnabled: { type: 'boolean' },
        resetKillSwitchLock: { type: 'boolean', description: 'Reset tunnelHealthy=true after switching to a healthy node.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'verify_site',
    tier: 'read_only',
    description: 'Run a live reachability test through Chrome active PAC routing for a website and report the assigned *.proxy.nordvpn.com:89 exit or DIRECT.',
    inputSchema: {
      type: 'object',
      required: ['domain'],
      properties: {
        domain: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'run_heartbeat',
    tier: 'read_only',
    description: 'Run a live Tunnel Health heartbeat checking active NordVPN TLS :89 RTT and active DoH resolver latency in parallel.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'run_leak_check',
    tier: 'read_only',
    description: 'Query Cloudflare 1.1.1.1/cdn-cgi/trace and active DoH resolver to verify browser exit IP, POP, TLS version, and DoH latency.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'configure_nord_credentials',
    tier: 'full',
    description:
      'Write-only NordVPN authentication for headless/automated browser profiles (requires Full Control tier). Accepts either a NordVPN accessToken or manual service username+password. Never echoes or logs secrets.',
    inputSchema: {
      type: 'object',
      properties: {
        accessToken: { type: 'string', description: 'NordVPN API Access Token from Nord Account -> Manual setup.' },
        username: { type: 'string', description: 'NordVPN Manual Service username (paired with password).' },
        password: { type: 'string', description: 'NordVPN Manual Service password (paired with username).' },
      },
      additionalProperties: false,
    },
  },
];

export const AGENT_TOOL_MAP = Object.fromEntries(AGENT_TOOLS.map((t) => [t.name, t]));

export function isTierSufficient(currentTier, requiredTier) {
  const rank = { read_only: 1, standard: 2, full: 3 };
  return (rank[currentTier] || 0) >= (rank[requiredTier] || 99);
}

export function generatePairingToken() {
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `st_agent_${hex}`;
}

export function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Strips all NordVPN credentials and agent pairing tokens before returning state to any AI agent.
 */
export function sanitizeStateForAgent(state, isKillSwitchTrippedFn) {
  const ksTripped = typeof isKillSwitchTrippedFn === 'function'
    ? isKillSwitchTrippedFn({
        ...state,
        defaultHostname: state.activeServer?.hostname || '',
        defaultProxyHostname: state.activeServer?.proxyHostname || '',
      })
    : false;

  return {
    version: '4.0.0',
    connected: Boolean(state.connected),
    connectionMode: state.connectionMode,
    dnsPreset: state.dnsPreset,
    customDohUrl: state.customDohUrl || '',
    siteRoutingMode: state.siteRoutingMode,
    lanBypassEnabled: Boolean(state.lanBypassEnabled),
    webRtcLeakShield: Boolean(state.webRtcLeakShield),
    killSwitchEnabled: Boolean(state.killSwitchEnabled),
    killSwitchTripped: ksTripped,
    tunnelHealthy: state.tunnelHealthy !== false,
    selectedCountryId: state.selectedCountryId,
    activeServer: state.activeServer
      ? {
          name: state.activeServer.name,
          hostname: state.activeServer.hostname,
          proxyHostname: state.activeServer.proxyHostname,
          serverCode: state.activeServer.serverCode,
          countryId: state.activeServer.countryId,
          countryCode: state.activeServer.countryCode,
          countryName: state.activeServer.countryName,
          cityName: state.activeServer.cityName,
          loadPercent: state.activeServer.loadPercent,
        }
      : null,
    focusRules: (state.focusRules || []).map((r) => ({
      id: r.id,
      domain: r.domain,
      enabled: Boolean(r.enabled),
      countryId: r.countryId || null,
      countryCode: r.countryCode || '',
      countryName: r.countryName || '',
      cityName: r.cityName || '',
      pinnedProxyHostname: r.pinnedProxyHostname || '',
      pinnedServerCode: r.pinnedServerCode || '',
    })),
    excludedDomains: [...(state.excludedDomains || [])],
    credentials: {
      verified: Boolean(state.credentials?.verified),
      maskedUser: state.credentials?.maskedUser || '',
      hasWireGuardKey: Boolean(state.credentials?.hasWireGuardKey),
    },
    agentControl: {
      enabled: Boolean(state.agentControl?.enabled),
      permissionTier: state.agentControl?.permissionTier || 'standard',
      bridgeUrl: state.agentControl?.bridgeUrl || 'ws://127.0.0.1:3000/api/agent/ws',
      nativeBridgeEnabled: Boolean(state.agentControl?.nativeBridgeEnabled),
    },
  };
}

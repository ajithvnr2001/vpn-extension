export type AgentPermissionTier = 'read_only' | 'standard' | 'full';

export interface AgentToolDefinition {
  name: string;
  tier: AgentPermissionTier;
  description: string;
  inputSchema: {
    type: 'object';
    required?: string[];
    properties: Record<string, unknown>;
    additionalProperties?: boolean;
  };
  sampleArgs: Record<string, unknown>;
}

export const AGENT_TOOLS: AgentToolDefinition[] = [
  {
    name: 'get_status',
    tier: 'read_only',
    description:
      'Get current VPN connection state, active server, exit country, DNS/DoH preset, site routing rules, Kill Switch state, tunnel health, and agent permission tier (all secrets redacted).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    sampleArgs: {},
  },
  {
    name: 'connect',
    tier: 'standard',
    description:
      'Connect SwiftTunnel VPN. Optionally target a country ("US", "India"), server query ("#5645", "us13599"), connectionMode, siteRoutingMode ("focus_only"|"all_traffic"|"exclude"), or domains[] to auto-focus in one atomic call.',
    inputSchema: {
      type: 'object',
      properties: {
        country: { type: 'string', description: 'Country name or ISO code, e.g. "United States", "US", "India", "IN".' },
        serverQuery: { type: 'string', description: 'Optional server query or #code, e.g. "#5645" or "us13599".' },
        connectionMode: {
          type: 'string',
          enum: ['vpn_only', 'cf_vpn', 'google_vpn', 'cf_only', 'google_only'],
          description: 'Optional connection mode.',
        },
        siteRoutingMode: {
          type: 'string',
          enum: ['focus_only', 'all_traffic', 'exclude'],
          description: 'Optional site routing mode to apply atomically while connecting.',
        },
        domains: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of domains to add to focusRules (pinned to country if provided).',
        },
      },
      additionalProperties: false,
    },
    sampleArgs: { country: 'United States', connectionMode: 'vpn_only', siteRoutingMode: 'focus_only', domains: ['ipinfo.io'] },
  },
  {
    name: 'disconnect',
    tier: 'standard',
    description: 'Disconnect SwiftTunnel VPN and revert Chrome proxy settings to DIRECT (unless Kill Switch is locked).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    sampleArgs: {},
  },
  {
    name: 'hop_server',
    tier: 'standard',
    description: 'Switch immediately to another low-load NordVPN proxy_ssl server in the current or specified country.',
    inputSchema: {
      type: 'object',
      properties: {
        country: { type: 'string', description: 'Optional country name or ISO code.' },
      },
      additionalProperties: false,
    },
    sampleArgs: { country: 'United States' },
  },
  {
    name: 'set_connection_mode',
    tier: 'standard',
    description: 'Set routing & DNS mode: vpn_only, cf_vpn (1.1.1.1 + VPN), google_vpn (8.8.8.8 + VPN), cf_only, or google_only.',
    inputSchema: {
      type: 'object',
      required: ['mode'],
      properties: {
        mode: { type: 'string', enum: ['vpn_only', 'cf_vpn', 'google_vpn', 'cf_only', 'google_only'] },
      },
      additionalProperties: false,
    },
    sampleArgs: { mode: 'vpn_only' },
  },
  {
    name: 'search_servers',
    tier: 'read_only',
    description: 'Search live NordVPN proxy_ssl servers by country, city, #code, range (e.g. "us 5000-5020"), or hostname.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query (country, city, #code, range, or empty for lowest-load).' },
        limit: { type: 'number', minimum: 1, maximum: 30 },
      },
      additionalProperties: false,
    },
    sampleArgs: { query: 'India', limit: 6 },
  },
  {
    name: 'ping_servers',
    tier: 'read_only',
    description: 'Probe live direct HTTPS/TLS :89 latency (ms) across matching NordVPN proxy nodes in parallel.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Country or server filter.' },
        proxyHostnames: { type: 'array', items: { type: 'string' } },
      },
      additionalProperties: false,
    },
    sampleArgs: { query: 'United States' },
  },
  {
    name: 'connect_fastest',
    tier: 'standard',
    description: 'Ping candidate NordVPN nodes in parallel and automatically connect to the lowest-latency reachable server.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional country or search filter.' },
      },
      additionalProperties: false,
    },
    sampleArgs: { query: 'United States' },
  },
  {
    name: 'set_site_routing_mode',
    tier: 'standard',
    description: 'Set per-website routing mode: focus_only, all_traffic, or exclude.',
    inputSchema: {
      type: 'object',
      required: ['mode'],
      properties: {
        mode: { type: 'string', enum: ['focus_only', 'all_traffic', 'exclude'] },
      },
      additionalProperties: false,
    },
    sampleArgs: { mode: 'focus_only' },
  },
  {
    name: 'list_sites',
    tier: 'read_only',
    description: 'List active focus rules (with assigned per-site exit countries) and excluded domains.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    sampleArgs: {},
  },
  {
    name: 'set_site_rule',
    tier: 'standard',
    description: 'Add or update a website rule and optionally pin it to a specific NordVPN country (e.g. site1 -> "US", site2 -> "India") or add to exclude list.',
    inputSchema: {
      type: 'object',
      required: ['domain'],
      properties: {
        domain: { type: 'string', description: 'Website domain or URL.' },
        country: { type: 'string', description: 'Optional country name/ISO code (or "default" to clear pin).' },
        enabled: { type: 'boolean' },
        exclude: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    sampleArgs: { domain: 'ifconfig.me', country: 'India', enabled: true },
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
    sampleArgs: { domain: 'example.com' },
  },
  {
    name: 'focus_active_tab',
    tier: 'standard',
    description: 'Capture the active Chromium browser tab domain and add it to focusRules (optionally pinned to a country).',
    inputSchema: {
      type: 'object',
      properties: {
        country: { type: 'string', description: 'Optional country name or ISO code.' },
      },
      additionalProperties: false,
    },
    sampleArgs: { country: 'US' },
  },
  {
    name: 'configure_dns',
    tier: 'standard',
    description: 'Set DoH preset (mode_default, cloudflare, google, adguard, quad9). Setting customDohUrl requires Full Control tier.',
    inputSchema: {
      type: 'object',
      required: ['preset'],
      properties: {
        preset: { type: 'string', enum: ['mode_default', 'cloudflare', 'google', 'adguard', 'quad9', 'custom'] },
        customDohUrl: { type: 'string' },
      },
      additionalProperties: false,
    },
    sampleArgs: { preset: 'cloudflare' },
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
        resetKillSwitchLock: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    sampleArgs: { killSwitchEnabled: true, webRtcLeakShield: true },
  },
  {
    name: 'verify_site',
    tier: 'read_only',
    description: 'Run a live reachability test through Chrome active PAC routing for a domain.',
    inputSchema: {
      type: 'object',
      required: ['domain'],
      properties: {
        domain: { type: 'string' },
      },
      additionalProperties: false,
    },
    sampleArgs: { domain: 'ipinfo.io' },
  },
  {
    name: 'run_heartbeat',
    tier: 'read_only',
    description: 'Run a live Tunnel Health heartbeat checking NordVPN TLS :89 RTT and DoH latency.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    sampleArgs: {},
  },
  {
    name: 'run_leak_check',
    tier: 'read_only',
    description: 'Query Cloudflare 1.1.1.1 trace and active DoH resolver to verify exit IP, POP, and TLS status.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    sampleArgs: {},
  },
  {
    name: 'configure_nord_credentials',
    tier: 'full',
    description:
      'Write-only NordVPN authentication for headless/automated browser profiles (requires Full Control tier). Accepts accessToken or manual service username+password. Never echoes or logs secrets.',
    inputSchema: {
      type: 'object',
      properties: {
        accessToken: { type: 'string', description: 'NordVPN API Access Token from Nord Account -> Manual setup.' },
        username: { type: 'string', description: 'NordVPN Manual Service username.' },
        password: { type: 'string', description: 'NordVPN Manual Service password.' },
      },
      additionalProperties: false,
    },
    sampleArgs: { accessToken: 'PASTE_NORDVPN_ACCESS_TOKEN' },
  },
];

export const AGENT_TOOL_NAMES = new Set(AGENT_TOOLS.map((t) => t.name));

export function buildOpenApiSpec(serverUrl: string) {
  const paths: Record<string, unknown> = {
    '/api/agent/bridge-status': {
      get: {
        operationId: 'getBridgeStatus',
        summary: 'Check whether the SwiftTunnel Chrome extension bridge is paired and ready.',
        responses: {
          '200': {
            description: 'Bridge pairing state and redacted VPN summary',
          },
        },
      },
    },
  };

  for (const tool of AGENT_TOOLS) {
    paths[`/api/agent/tools/${tool.name}`] = {
      post: {
        operationId: `swifttunnel_${tool.name}`,
        summary: `[${tool.tier}] ${tool.description}`,
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: tool.inputSchema,
            },
          },
        },
        responses: {
          '200': { description: 'Tool execution result JSON from the live Chrome extension' },
          '400': { description: 'Invalid input arguments' },
          '401': { description: 'Missing or invalid Agent Pairing Token' },
          '403': { description: 'Agent disabled or insufficient permission tier' },
          '412': { description: 'NordVPN credentials not verified yet' },
          '503': { description: 'Chrome extension bridge not currently paired' },
        },
      },
    };
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'SwiftTunnel Browser Agent API',
      version: '4.0.0',
      description:
        'Control SwiftTunnel Chrome Extension v4.0 (NordVPN API, multi-country per-site routing, D3 latency heatmap, DoH, Kill Switch, and headless automation) from ChatGPT Custom GPT Actions, OpenAI Agents, or REST clients.',
    },
    servers: [{ url: serverUrl }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'Paste the Agent Pairing Token from SwiftTunnel Extension -> Tools -> Agent Access.',
        },
      },
    },
    paths,
  };
}

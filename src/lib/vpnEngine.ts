import type {
  AppConfigState,
  ConnectionModeId,
  DnsPresetId,
  NordServer,
  RouteTraceResult,
  SiteRule,
} from '../types/vpn';

const MAX_RANGE_EXPANSION = 50;

export interface DnsPresetMeta {
  id: DnsPresetId;
  label: string;
  shortLabel: string;
  primary: string;
  secondary: string;
  dohUrl: string;
  accent: 'amber' | 'azure' | 'emerald' | 'cyan';
}

export const DNS_PRESETS: Record<DnsPresetId, DnsPresetMeta> = {
  mode_default: {
    id: 'mode_default',
    label: 'Mode Default',
    shortLabel: 'Mode',
    primary: '1.1.1.1',
    secondary: '1.0.0.1',
    dohUrl: 'https://cloudflare-dns.com/dns-query',
    accent: 'amber',
  },
  cloudflare: {
    id: 'cloudflare',
    label: 'Cloudflare 1.1.1.1',
    shortLabel: '1.1.1.1',
    primary: '1.1.1.1',
    secondary: '1.0.0.1',
    dohUrl: 'https://cloudflare-dns.com/dns-query',
    accent: 'amber',
  },
  google: {
    id: 'google',
    label: 'Google 8.8.8.8',
    shortLabel: '8.8.8.8',
    primary: '8.8.8.8',
    secondary: '8.8.4.4',
    dohUrl: 'https://dns.google/resolve',
    accent: 'azure',
  },
  adguard: {
    id: 'adguard',
    label: 'AdGuard Ad-Block',
    shortLabel: 'AdGuard',
    primary: '94.140.14.14',
    secondary: '94.140.15.15',
    dohUrl: 'https://dns.adguard-dns.com/dns-query',
    accent: 'emerald',
  },
  quad9: {
    id: 'quad9',
    label: 'Quad9 Security',
    shortLabel: 'Quad9',
    primary: '9.9.9.9',
    secondary: '149.112.112.112',
    dohUrl: 'https://dns.quad9.net:5053/dns-query',
    accent: 'cyan',
  },
  custom: {
    id: 'custom',
    label: 'Custom DoH',
    shortLabel: 'Custom',
    primary: 'Custom HTTPS',
    secondary: '',
    dohUrl: '',
    accent: 'cyan',
  },
};

export function isVpnConnectionMode(mode: ConnectionModeId): boolean {
  return mode === 'vpn_only' || mode === 'cf_vpn' || mode === 'google_vpn';
}

export function toNordProxyHostname(hostname = '', explicitProxyHostname = ''): string {
  const explicit = explicitProxyHostname.trim();
  if (explicit) return explicit;
  const h = hostname.trim();
  if (!h) return '';
  if (h.endsWith('.proxy.nordvpn.com')) return h;
  if (h.endsWith('.nordvpn.com')) {
    return h.replace(/\.nordvpn\.com$/i, '.proxy.nordvpn.com');
  }
  return h;
}

export function normalizeDomain(raw: string): string | null {
  let value = raw.trim().toLowerCase();
  if (!value) return null;
  value = value.replace(/^https?:\/\//, '');
  value = value.split(/[/?#]/)[0];
  value = value.split(':')[0].replace(/\.+$/, '');

  let wildcard = false;
  if (value.startsWith('*.')) {
    wildcard = true;
    value = value.slice(2);
  }
  if (value.startsWith('www.')) {
    value = value.slice(4);
  }
  if (value.length < 3 || value.length > 253 || !value.includes('.')) {
    return null;
  }
  const labels = value.split('.');
  for (const label of labels) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) {
      return null;
    }
  }
  return wildcard ? `*.${value}` : value;
}

export function extractHostnameFromUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const u = new URL(withScheme);
    return u.hostname.toLowerCase();
  } catch {
    return normalizeDomain(trimmed)?.replace(/^\*\./, '') ?? null;
  }
}

export function isValidCustomDohUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:') return false;
    const h = parsed.hostname.toLowerCase();
    if (
      h === 'localhost' ||
      h.endsWith('.local') ||
      /^127\./.test(h) ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^169\.254\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h) ||
      /^\d+\.\d+\.\d+\.\d+$/.test(h)
    ) {
      return false;
    }
    return h.includes('.');
  } catch {
    return false;
  }
}

export function resolveEffectiveDoh(
  connectionMode: ConnectionModeId,
  dnsPreset: DnsPresetId,
  customDohUrl: string
): DnsPresetMeta {
  if (connectionMode === 'vpn_only' && dnsPreset === 'mode_default') {
    return {
      id: 'mode_default',
      label: 'VPN Tunnel DNS',
      shortLabel: 'VPN DNS',
      primary: 'NordVPN DNS',
      secondary: '',
      dohUrl: 'https://cloudflare-dns.com/dns-query',
      accent: 'emerald',
    };
  }
  if (dnsPreset === 'custom' && isValidCustomDohUrl(customDohUrl)) {
    const host = new URL(customDohUrl.trim()).hostname;
    return {
      ...DNS_PRESETS.custom,
      primary: host,
      dohUrl: customDohUrl.trim(),
    };
  }
  if (dnsPreset !== 'mode_default') {
    return DNS_PRESETS[dnsPreset];
  }
  if (connectionMode === 'google_vpn' || connectionMode === 'google_only') {
    return DNS_PRESETS.google;
  }
  return DNS_PRESETS.cloudflare;
}

export function extractServerNumber(name: string, hostname: string): number | null {
  const hashMatch = /#(\d{1,6})/.exec(name);
  if (hashMatch) return Number(hashMatch[1]);
  const hostMatch = /^[a-z]{2,3}(\d{1,6})(?:\.|$)/i.exec(hostname.trim());
  if (hostMatch) return Number(hostMatch[1]);
  return null;
}

export function parseServerCodeQuery(raw: string) {
  const trimmed = raw.trim();
  if (!trimmed || !/\d/.test(trimmed)) return null;

  const numbers = new Set<number>();
  const numberTokens: string[] = [];
  let countryHint: string | null = null;
  let remaining = trimmed;

  const rangeRe = /#?\s*(\d{1,6})\s*[-–—]\s*#?\s*(\d{1,6})/g;
  for (const m of remaining.matchAll(rangeRe)) {
    const start = Number(m[1]);
    const end = Number(m[2]);
    if (start > 0 && end >= start) {
      const capped = Math.min(end, start + MAX_RANGE_EXPANSION - 1);
      for (let n = start; n <= capped; n++) numbers.add(n);
      numberTokens.push(m[1]);
      if (m[2] !== m[1]) numberTokens.push(m[2]);
    }
  }
  remaining = remaining.replace(rangeRe, ' ');

  const prefixRe = /\b([a-zA-Z]{2})\s*[-#]?\s*(\d{1,6})(?:\.(?:proxy\.)?nordvpn\.com)?\b/gi;
  for (const m of remaining.matchAll(prefixRe)) {
    const num = Number(m[2]);
    if (num > 0) {
      numbers.add(num);
      numberTokens.push(m[2]);
      if (!countryHint) countryHint = m[1].toUpperCase();
    }
  }
  remaining = remaining.replace(prefixRe, ' ');

  const standaloneRe = /#?\s*(\d{1,6})/g;
  for (const m of remaining.matchAll(standaloneRe)) {
    const num = Number(m[1]);
    if (num > 0) {
      numbers.add(num);
      numberTokens.push(m[1]);
    }
  }
  remaining = remaining.replace(standaloneRe, ' ');

  if (numbers.size === 0) return null;

  const locationHint = remaining
    .replace(/\.(?:proxy\.)?nordvpn\.com/gi, ' ')
    .replace(/[^a-zA-Z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    rawQuery: trimmed,
    numbers,
    numberTokens: [...new Set(numberTokens)],
    countryHint,
    locationHint: locationHint.length >= 2 ? locationHint.toLowerCase() : null,
  };
}

export function searchServers(servers: NordServer[], query: string, maxResults = 40): NordServer[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return [...servers].sort((a, b) => a.loadPercent - b.loadPercent).slice(0, maxResults);
  }
  const parsed = parseServerCodeQuery(trimmed);
  if (parsed) {
    const singlePrefix =
      parsed.numbers.size === 1 && parsed.numberTokens.length === 1 && parsed.numberTokens[0].length >= 3
        ? parsed.numberTokens[0]
        : null;
    const rawLower = trimmed.replace(/^#/, '').toLowerCase();
    const scored: { s: NordServer; rank: number; num: number }[] = [];
    for (const s of servers) {
      const num = extractServerNumber(s.name, s.hostname);
      const numStr = num !== null ? String(num) : null;
      const iso = s.countryCode.toUpperCase();
      const countryOk =
        !parsed.countryHint ||
        iso === parsed.countryHint ||
        (parsed.countryHint === 'UK' && iso === 'GB') ||
        (parsed.countryHint === 'GB' && iso === 'UK') ||
        s.hostname.toLowerCase().startsWith(parsed.countryHint.toLowerCase());
      const locOk =
        !parsed.locationHint ||
        s.cityName.toLowerCase().includes(parsed.locationHint) ||
        s.countryName.toLowerCase().includes(parsed.locationHint) ||
        s.name.toLowerCase().includes(parsed.locationHint);
      const hintsOk = countryOk && locOk;

      let rank = -1;
      if (num !== null && parsed.numbers.has(num) && hintsOk) rank = 0;
      else if (num !== null && parsed.numbers.has(num)) rank = 1;
      else if (singlePrefix && numStr && numStr.startsWith(singlePrefix) && hintsOk) rank = 2;
      else if (singlePrefix && numStr && numStr.startsWith(singlePrefix)) rank = 3;
      else if (
        rawLower.length >= 4 &&
        (s.hostname.toLowerCase().includes(rawLower) || s.name.toLowerCase().includes(rawLower))
      ) {
        rank = 4;
      }

      if (rank >= 0) scored.push({ s, rank, num: num ?? Number.MAX_SAFE_INTEGER });
    }
    const hasExact = scored.some((x) => x.rank <= 1);
    const filtered = hasExact && parsed.numbers.size > 1 ? scored.filter((x) => x.rank <= 1) : scored;
    return filtered
      .sort((a, b) => a.rank - b.rank || a.num - b.num || a.s.loadPercent - b.s.loadPercent)
      .slice(0, maxResults)
      .map((x) => x.s);
  }

  const q = trimmed.toLowerCase();
  return servers
    .filter(
      (s) =>
        s.countryName.toLowerCase().includes(q) ||
        s.cityName.toLowerCase().includes(q) ||
        s.countryCode.toLowerCase() === q ||
        s.hostname.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q)
    )
    .sort((a, b) => a.loadPercent - b.loadPercent)
    .slice(0, maxResults);
}

export const KILL_SWITCH_DIRECTIVE = 'PROXY 127.0.0.1:1';

function formatProxyDirective(
  transportMode: AppConfigState['transportMode'],
  hostname: string,
  explicitProxyHostname = '',
  localSocksPort = 10808,
  killSwitchEnabled = false
): string {
  if (transportMode === 'rust_wireguard_helper') {
    return killSwitchEnabled
      ? `SOCKS5 127.0.0.1:${localSocksPort}`
      : `SOCKS5 127.0.0.1:${localSocksPort}; DIRECT`;
  }
  const proxyHost = toNordProxyHostname(hostname, explicitProxyHostname);
  return `HTTPS ${proxyHost}:89`;
}

export function isKillSwitchTripped(state: AppConfigState): boolean {
  if (!state.killSwitchEnabled || !isVpnConnectionMode(state.connectionMode)) return false;
  const missingServer = !state.activeServer?.hostname && !state.activeServer?.proxyHostname;
  return !state.connected || missingServer || state.tunnelHealthy === false;
}

export function domainMatchesPattern(host: string, pattern: string): boolean {
  const h = host.trim().toLowerCase();
  const clean = pattern.trim().toLowerCase().replace(/^\*\./, '');
  return h === clean || h.endsWith(`.${clean}`);
}

function isLanHost(host: string): boolean {
  const h = host.toLowerCase();
  return (
    !h.includes('.') ||
    h === 'localhost' ||
    h.endsWith('.local') ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(h)
  );
}

export function compilePacScript(state: AppConfigState): string {
  const isVpnMode = isVpnConnectionMode(state.connectionMode);

  // Fail-closed Kill Switch enforcement (mirrors Rust swifttunnel-core 1:1)
  if (isKillSwitchTripped(state)) {
    const lines = [
      'function FindProxyForURL(url, host) {',
      '  var h = (host || "").toLowerCase();',
      '  function matchDomain(d) { return h === d || dnsDomainIs(h, "." + d); }',
    ];
    if (state.lanBypassEnabled) {
      lines.push(
        '  if (isPlainHostName(h) || h === "localhost" || shExpMatch(h, "*.local") || /^(127\\.|10\\.|192\\.168\\.|172\\.(1[6-9]|2\\d|3[0-1])\\.)/.test(h)) {',
        '    return "DIRECT";',
        '  }'
      );
    }
    lines.push('  if (matchDomain("nordvpn.com")) return "DIRECT";');
    lines.push('  // Kill Switch Engaged: fail-closed blackhole prevents leaks on tunnel drop');
    lines.push(`  return ${JSON.stringify(KILL_SWITCH_DIRECTIVE)};`);
    lines.push('}');
    return lines.join('\n') + '\n';
  }

  if (!state.connected || !isVpnMode || !state.activeServer?.hostname) {
    return 'function FindProxyForURL(url, host) {\n  return "DIRECT";\n}\n';
  }

  const defProxy = formatProxyDirective(
    state.transportMode,
    state.activeServer.hostname,
    state.activeServer.proxyHostname,
    10808,
    state.killSwitchEnabled
  );
  const lines = [
    'function FindProxyForURL(url, host) {',
    '  var h = (host || "").toLowerCase();',
    '  function matchDomain(d) { return h === d || dnsDomainIs(h, "." + d); }',
  ];

  if (state.lanBypassEnabled) {
    lines.push(
      '  if (isPlainHostName(h) || h === "localhost" || shExpMatch(h, "*.local") || /^(127\\.|10\\.|192\\.168\\.|172\\.(1[6-9]|2\\d|3[0-1])\\.)/.test(h)) {',
      '    return "DIRECT";',
      '  }'
    );
  }

  lines.push('  if (matchDomain("nordvpn.com")) return "DIRECT";');

  const activeRules = state.focusRules.filter((r) => r.enabled);
  activeRules.forEach((rule, idx) => {
    const norm = normalizeDomain(rule.domain);
    if (!norm) return;
    const clean = norm.replace(/^\*\./, '');
    if (rule.pinnedHostname || rule.pinnedProxyHostname) {
      const dir = formatProxyDirective(
        state.transportMode,
        rule.pinnedHostname,
        rule.pinnedProxyHostname,
        rule.localSocksPort || 10809 + idx,
        state.killSwitchEnabled
      );
      lines.push(`  if (matchDomain(${JSON.stringify(clean)})) return ${JSON.stringify(dir)};`);
    } else if (state.siteRoutingMode === 'focus_only') {
      lines.push(`  if (matchDomain(${JSON.stringify(clean)})) return ${JSON.stringify(defProxy)};`);
    }
  });

  if (state.siteRoutingMode === 'focus_only') {
    lines.push('  return "DIRECT";');
  } else if (state.siteRoutingMode === 'exclude') {
    for (const dom of state.excludedDomains) {
      const norm = normalizeDomain(dom);
      if (!norm) continue;
      const clean = norm.replace(/^\*\./, '');
      lines.push(`  if (matchDomain(${JSON.stringify(clean)})) return "DIRECT";`);
    }
    lines.push(`  return ${JSON.stringify(defProxy)};`);
  } else {
    lines.push(`  return ${JSON.stringify(defProxy)};`);
  }

  lines.push('}');
  return lines.join('\n') + '\n';
}

export function evaluateRouteForUrl(state: AppConfigState, rawUrl: string): RouteTraceResult {
  const host = extractHostnameFromUrl(rawUrl) || 'invalid-host';
  const doh = resolveEffectiveDoh(state.connectionMode, state.dnsPreset, state.customDohUrl);
  const isVpnMode = isVpnConnectionMode(state.connectionMode);

  if (isKillSwitchTripped(state)) {
    if (state.lanBypassEnabled && isLanHost(host)) {
      return {
        inputUrl: rawUrl,
        hostname: host,
        action: 'DIRECT',
        proxyDirective: 'DIRECT',
        reason: 'RFC-1918 / Local Network Bypass enabled',
        matchedRule: 'LAN Bypass',
        exitLabel: 'Local Network',
        dnsLabel: 'Local Resolver',
      };
    }
    if (domainMatchesPattern(host, 'nordvpn.com')) {
      return {
        inputUrl: rawUrl,
        hostname: host,
        action: 'DIRECT',
        proxyDirective: 'DIRECT',
        reason: 'NordVPN control-plane allowed for tunnel recovery',
        matchedRule: 'nordvpn.com',
        exitLabel: 'Direct API',
        dnsLabel: `${doh.label} (${doh.primary})`,
      };
    }
    return {
      inputUrl: rawUrl,
      hostname: host,
      action: 'BLOCKED',
      proxyDirective: KILL_SWITCH_DIRECTIVE,
      reason: 'Kill Switch Engaged — all network traffic blocked while VPN tunnel is lost',
      matchedRule: 'Kill Switch',
      exitLabel: 'BLOCKED (Kill Switch)',
      dnsLabel: 'Blocked',
    };
  }

  if (!state.connected) {
    return {
      inputUrl: rawUrl,
      hostname: host,
      action: 'DIRECT',
      proxyDirective: 'DIRECT',
      reason: 'Tunnel is in Standby mode',
      matchedRule: null,
      exitLabel: 'Local ISP (Direct)',
      dnsLabel: 'System DNS',
    };
  }

  if (!isVpnMode) {
    return {
      inputUrl: rawUrl,
      hostname: host,
      action: 'DIRECT',
      proxyDirective: 'DIRECT',
      reason: `DNS-Only mode (${doh.label}) without VPN proxy`,
      matchedRule: null,
      exitLabel: 'Local ISP (Direct)',
      dnsLabel: `${doh.label} (${doh.primary})`,
    };
  }

  if (state.lanBypassEnabled && isLanHost(host)) {
    return {
      inputUrl: rawUrl,
      hostname: host,
      action: 'DIRECT',
      proxyDirective: 'DIRECT',
      reason: 'RFC-1918 / Local Network Bypass enabled',
      matchedRule: 'LAN Bypass',
      exitLabel: 'Local Network',
      dnsLabel: 'Local Resolver',
    };
  }

  if (domainMatchesPattern(host, 'nordvpn.com')) {
    return {
      inputUrl: rawUrl,
      hostname: host,
      action: 'DIRECT',
      proxyDirective: 'DIRECT',
      reason: 'Control-plane bypass for NordVPN API & proxy hosts',
      matchedRule: 'nordvpn.com',
      exitLabel: 'Direct API',
      dnsLabel: `${doh.label} (${doh.primary})`,
    };
  }

  const activeRules = state.focusRules.filter((r) => r.enabled);
  for (let i = 0; i < activeRules.length; i++) {
    const rule = activeRules[i];
    if (domainMatchesPattern(host, rule.domain)) {
      if (rule.pinnedHostname || rule.pinnedProxyHostname) {
        const dir = formatProxyDirective(
          state.transportMode,
          rule.pinnedHostname,
          rule.pinnedProxyHostname,
          rule.localSocksPort || 10809 + i
        );
        return {
          inputUrl: rawUrl,
          hostname: host,
          action: 'PROXY',
          proxyDirective: dir,
          reason: `Matched per-site country override (${rule.domain})`,
          matchedRule: rule.domain,
          exitLabel: `${rule.countryName || rule.countryCode || 'Pinned'} ${rule.pinnedServerCode || rule.pinnedProxyHostname}`,
          dnsLabel: `${doh.label} (${doh.primary})`,
        };
      }
      if (state.siteRoutingMode === 'focus_only' && state.activeServer) {
        const dir = formatProxyDirective(
          state.transportMode,
          state.activeServer.hostname,
          state.activeServer.proxyHostname,
          10808
        );
        return {
          inputUrl: rawUrl,
          hostname: host,
          action: 'PROXY',
          proxyDirective: dir,
          reason: `Matched Focus-Only website rule (${rule.domain})`,
          matchedRule: rule.domain,
          exitLabel: `${state.activeServer.countryName} ${state.activeServer.serverCode}`,
          dnsLabel: `${doh.label} (${doh.primary})`,
        };
      }
    }
  }

  if (state.siteRoutingMode === 'focus_only') {
    return {
      inputUrl: rawUrl,
      hostname: host,
      action: 'DIRECT',
      proxyDirective: 'DIRECT',
      reason: 'Not in Focus-Only website list (bypassed)',
      matchedRule: null,
      exitLabel: 'Local ISP (Direct)',
      dnsLabel: `${doh.label} (${doh.primary})`,
    };
  }

  if (state.siteRoutingMode === 'exclude') {
    const matchedExcl = state.excludedDomains.find((d) => domainMatchesPattern(host, d));
    if (matchedExcl) {
      return {
        inputUrl: rawUrl,
        hostname: host,
        action: 'DIRECT',
        proxyDirective: 'DIRECT',
        reason: `Matched Exclude / Bypass list (${matchedExcl})`,
        matchedRule: matchedExcl,
        exitLabel: 'Local ISP (Direct)',
        dnsLabel: `${doh.label} (${doh.primary})`,
      };
    }
  }

  if (state.activeServer) {
    const dir = formatProxyDirective(
      state.transportMode,
      state.activeServer.hostname,
      state.activeServer.proxyHostname,
      10808
    );
    return {
      inputUrl: rawUrl,
      hostname: host,
      action: 'PROXY',
      proxyDirective: dir,
      reason:
        state.siteRoutingMode === 'exclude'
          ? 'Not in Exclude list — routed through active tunnel'
          : 'All-Traffic VPN mode active',
      matchedRule: 'Default Tunnel',
      exitLabel: `${state.activeServer.countryName} ${state.activeServer.serverCode}`,
      dnsLabel: `${doh.label} (${doh.primary})`,
    };
  }

  return {
    inputUrl: rawUrl,
    hostname: host,
    action: 'DIRECT',
    proxyDirective: 'DIRECT',
    reason: 'No active NordVPN server selected',
    matchedRule: null,
    exitLabel: 'Local ISP (Direct)',
    dnsLabel: `${doh.label} (${doh.primary})`,
  };
}

export function buildSecretFreeBackupJson(state: AppConfigState): string {
  return JSON.stringify(
    {
      schemaVersion: 2,
      platform: 'chromium-extension',
      secretsExcluded: true,
      connectionModeId: state.connectionMode,
      transportMode: state.transportMode,
      dnsPresetId: state.dnsPreset,
      customDohUrl: state.customDohUrl,
      selectedCountryId: state.selectedCountryId,
      selectedCityName: state.selectedCityName,
      pinnedServerHostname: state.activeServer?.hostname || '',
      pinnedProxyHostname: state.activeServer?.proxyHostname || '',
      pinnedServerCode: state.activeServer?.serverCode || '',
      siteRoutingMode: state.siteRoutingMode,
      focusRules: state.focusRules,
      excludedDomains: state.excludedDomains,
      lanBypassEnabled: state.lanBypassEnabled,
      webRtcLeakShield: state.webRtcLeakShield,
      killSwitchEnabled: state.killSwitchEnabled,
      autoFailoverEnabled: state.autoFailoverEnabled,
      favoriteCountryIds: state.favoriteCountryIds,
      savedProfiles: state.savedProfiles,
    },
    null,
    2
  );
}

export function parseImportedSitesOrConfig(rawText: string):
  | { kind: 'domains'; domains: string[] }
  | { kind: 'config'; patch: Partial<AppConfigState> } {
  const trimmed = rawText.trim();
  if (!trimmed) throw new Error('Import payload is empty');

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      const normalized = parsed
        .map((item) => normalizeDomain(String(item)))
        .filter((x): x is string => Boolean(x));
      const domains = Array.from(new Set<string>(normalized));
      if (!domains.length) throw new Error('JSON array contained no valid domains');
      return { kind: 'domains', domains };
    }

    const patch: Partial<AppConfigState> = {};
    if (['vpn_only', 'cf_vpn', 'google_vpn', 'cf_only', 'google_only'].includes(parsed.connectionModeId)) {
      patch.connectionMode = parsed.connectionModeId;
    }
    if (['chrome_https_proxy', 'rust_wireguard_helper'].includes(parsed.transportMode)) {
      patch.transportMode = parsed.transportMode;
    }
    if (['mode_default', 'cloudflare', 'google', 'adguard', 'quad9', 'custom'].includes(parsed.dnsPresetId)) {
      patch.dnsPreset = parsed.dnsPresetId;
    }
    if (typeof parsed.customDohUrl === 'string' && isValidCustomDohUrl(parsed.customDohUrl)) {
      patch.customDohUrl = parsed.customDohUrl.trim();
    }
    if (['focus_only', 'exclude', 'all_traffic'].includes(parsed.siteRoutingMode)) {
      patch.siteRoutingMode = parsed.siteRoutingMode;
    }
    if (Array.isArray(parsed.focusRules)) {
      const sanitized: SiteRule[] = [];
      parsed.focusRules.forEach((r: Record<string, unknown>, idx: number) => {
        const norm = normalizeDomain(String(r.domain || ''));
        if (!norm) return;
        const pinnedHostname = typeof r.pinnedHostname === 'string' ? r.pinnedHostname : '';
        const pinnedProxyHostname =
          typeof r.pinnedProxyHostname === 'string' && r.pinnedProxyHostname
            ? r.pinnedProxyHostname
            : pinnedHostname
              ? toNordProxyHostname(pinnedHostname)
              : '';
        sanitized.push({
          id: typeof r.id === 'string' && r.id ? r.id : `imp-${Date.now()}-${idx}`,
          domain: norm,
          enabled: r.enabled !== false,
          countryId: typeof r.countryId === 'number' ? r.countryId : null,
          countryCode: typeof r.countryCode === 'string' ? r.countryCode : '',
          countryName: typeof r.countryName === 'string' ? r.countryName : '',
          cityName: typeof r.cityName === 'string' ? r.cityName : '',
          pinnedHostname,
          pinnedProxyHostname,
          pinnedServerCode: typeof r.pinnedServerCode === 'string' ? r.pinnedServerCode : '',
        });
      });
      patch.focusRules = sanitized;
    }
    if (Array.isArray(parsed.excludedDomains)) {
      const normalized = (parsed.excludedDomains as unknown[])
        .map((d) => normalizeDomain(String(d)))
        .filter((x): x is string => Boolean(x));
      patch.excludedDomains = Array.from(new Set<string>(normalized));
    }
    if (typeof parsed.lanBypassEnabled === 'boolean') patch.lanBypassEnabled = parsed.lanBypassEnabled;
    if (typeof parsed.webRtcLeakShield === 'boolean') patch.webRtcLeakShield = parsed.webRtcLeakShield;
    if (typeof parsed.killSwitchEnabled === 'boolean') patch.killSwitchEnabled = parsed.killSwitchEnabled;
    if (typeof parsed.autoFailoverEnabled === 'boolean') patch.autoFailoverEnabled = parsed.autoFailoverEnabled;
    if (Array.isArray(parsed.favoriteCountryIds)) {
      patch.favoriteCountryIds = parsed.favoriteCountryIds.filter((n: unknown): n is number => typeof n === 'number');
    }
    return { kind: 'config', patch };
  }

  const normalized = trimmed
    .split(/[\r\n,;]+/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .map(normalizeDomain)
    .filter((x): x is string => Boolean(x));
  const domains = Array.from(new Set<string>(normalized));
  if (!domains.length) throw new Error('No valid website domains detected in text');
  return { kind: 'domains', domains };
}

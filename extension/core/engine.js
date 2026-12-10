// SwiftTunnel Core Engine v2.0 (ES Module — mirrors rust/crates/swifttunnel-core v2.0 1:1)
// Fixes Chrome HTTPS Proxy TLS verification by strictly targeting NordVPN's *.proxy.nordvpn.com
// certificate hostnames, supports VPN Only mode, and normalizes www. domains cleanly.

const MAX_RANGE_EXPANSION = 50;

export const DNS_PRESETS = {
  mode_default: {
    id: 'mode_default',
    label: 'Mode Default',
    primary: '1.1.1.1',
    secondary: '1.0.0.1',
    dohUrl: 'https://cloudflare-dns.com/dns-query',
  },
  cloudflare: {
    id: 'cloudflare',
    label: 'Cloudflare 1.1.1.1',
    primary: '1.1.1.1',
    secondary: '1.0.0.1',
    dohUrl: 'https://cloudflare-dns.com/dns-query',
  },
  google: {
    id: 'google',
    label: 'Google 8.8.8.8',
    primary: '8.8.8.8',
    secondary: '8.8.4.4',
    dohUrl: 'https://dns.google/resolve',
  },
  adguard: {
    id: 'adguard',
    label: 'AdGuard Ad-Block',
    primary: '94.140.14.14',
    secondary: '94.140.15.15',
    dohUrl: 'https://dns.adguard-dns.com/dns-query',
  },
  quad9: {
    id: 'quad9',
    label: 'Quad9 Security',
    primary: '9.9.9.9',
    secondary: '149.112.112.112',
    dohUrl: 'https://dns.quad9.net:5053/dns-query',
  },
  custom: {
    id: 'custom',
    label: 'Custom DoH',
    primary: 'Custom',
    secondary: '',
    dohUrl: '',
  },
};

/**
 * Converts a NordVPN server hostname (e.g. us13599.nordvpn.com) to the TLS-valid
 * SSL proxy hostname (us13599.proxy.nordvpn.com) whose certificate matches *.proxy.nordvpn.com.
 */
export function toNordProxyHostname(hostname = '', explicitProxyHostname = '') {
  const explicit = (explicitProxyHostname || '').trim();
  if (explicit) return explicit;
  const h = (hostname || '').trim();
  if (!h) return '';
  if (h.endsWith('.proxy.nordvpn.com')) return h;
  if (h.endsWith('.nordvpn.com')) {
    return h.replace(/\.nordvpn\.com$/i, '.proxy.nordvpn.com');
  }
  return h;
}

export function normalizeDomain(raw) {
  if (typeof raw !== 'string') return null;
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
  // Strip leading www. so focusing www.site.com covers apex + all subdomains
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

export function isValidCustomDohUrl(raw) {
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
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function resolveEffectiveDoh(connectionMode, dnsPreset, customDohUrl) {
  if (connectionMode === 'vpn_only' && (!dnsPreset || dnsPreset === 'mode_default')) {
    return {
      id: 'mode_default',
      label: 'VPN Tunnel DNS (No DoH Override)',
      primary: 'NordVPN DNS',
      secondary: '',
      dohUrl: 'https://cloudflare-dns.com/dns-query',
    };
  }
  if (dnsPreset === 'custom' && isValidCustomDohUrl(customDohUrl || '')) {
    return {
      id: 'custom',
      label: 'Custom DoH',
      primary: new URL(customDohUrl.trim()).hostname,
      dohUrl: customDohUrl.trim(),
    };
  }
  if (dnsPreset && dnsPreset !== 'mode_default' && DNS_PRESETS[dnsPreset]) {
    return DNS_PRESETS[dnsPreset];
  }
  if (connectionMode === 'google_vpn' || connectionMode === 'google_only') {
    return DNS_PRESETS.google;
  }
  return DNS_PRESETS.cloudflare;
}

export function extractServerNumber(name = '', hostname = '') {
  const hashMatch = /#(\d{1,6})/.exec(name);
  if (hashMatch) return Number(hashMatch[1]);
  const hostMatch = /^[a-z]{2,3}(\d{1,6})(?:\.|$)/i.exec(hostname.trim());
  if (hostMatch) return Number(hostMatch[1]);
  return null;
}

export function parseServerCodeQuery(raw) {
  const trimmed = (raw || '').trim();
  if (!trimmed || !/\d/.test(trimmed)) return null;

  const numbers = new Set();
  const numberTokens = [];
  let countryHint = null;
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

export function searchServers(servers, query, maxResults = 40) {
  const trimmed = (query || '').trim();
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
    const scored = [];
    for (const s of servers) {
      const num = extractServerNumber(s.name, s.hostname);
      const numStr = num !== null ? String(num) : null;
      const iso = (s.countryCode || '').toUpperCase();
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

const KILL_SWITCH_DIRECTIVE = 'PROXY 127.0.0.1:1';

function proxyDirective(
  transportMode,
  hostname,
  explicitProxyHostname = '',
  localSocksPort = 10808,
  killSwitchEnabled = false
) {
  if (transportMode === 'rust_wireguard_helper') {
    return killSwitchEnabled
      ? `SOCKS5 127.0.0.1:${localSocksPort}`
      : `SOCKS5 127.0.0.1:${localSocksPort}; DIRECT`;
  }
  const proxyHost = toNordProxyHostname(hostname, explicitProxyHostname);
  return `HTTPS ${proxyHost}:89`;
}

export function isKillSwitchTripped(cfg) {
  const isVpnMode =
    cfg.connectionMode === 'vpn_only' ||
    cfg.connectionMode === 'cf_vpn' ||
    cfg.connectionMode === 'google_vpn';
  if (!cfg.killSwitchEnabled || !isVpnMode) return false;
  const missingNode = !cfg.defaultHostname && !cfg.defaultProxyHostname;
  const unhealthy = cfg.tunnelHealthy === false;
  return !cfg.connected || missingNode || unhealthy;
}

export function compilePacScript(cfg) {
  const isVpnMode =
    cfg.connectionMode === 'vpn_only' ||
    cfg.connectionMode === 'cf_vpn' ||
    cfg.connectionMode === 'google_vpn';

  if (isKillSwitchTripped(cfg)) {
    const lines = [
      'function FindProxyForURL(url, host) {',
      '  var h = (host || "").toLowerCase();',
      '  function matchDomain(d) { return h === d || dnsDomainIs(h, "." + d); }',
    ];
    if (cfg.lanBypassEnabled) {
      lines.push(
        '  if (isPlainHostName(h) || h === "localhost" || shExpMatch(h, "*.local") || /^(127\\.|10\\.|192\\.168\\.|172\\.(1[6-9]|2\\d|3[0-1])\\.)/.test(h)) {',
        '    return "DIRECT";',
        '  }'
      );
    }
    lines.push('  if (matchDomain("nordvpn.com")) return "DIRECT";');
    lines.push('  // Kill Switch Engaged: block all traffic until VPN tunnel is restored');
    lines.push(`  return ${JSON.stringify(KILL_SWITCH_DIRECTIVE)};`);
    lines.push('}');
    return lines.join('\n') + '\n';
  }

  if (!cfg.connected || !isVpnMode || (!cfg.defaultHostname && !cfg.defaultProxyHostname)) {
    return 'function FindProxyForURL(url, host) {\n  return "DIRECT";\n}\n';
  }

  const defProxy = proxyDirective(
    cfg.transportMode,
    cfg.defaultHostname,
    cfg.defaultProxyHostname || '',
    cfg.defaultLocalSocksPort || 10808,
    Boolean(cfg.killSwitchEnabled)
  );
  const lines = [
    'function FindProxyForURL(url, host) {',
    '  var h = (host || "").toLowerCase();',
    '  function matchDomain(d) { return h === d || dnsDomainIs(h, "." + d); }',
  ];

  if (cfg.lanBypassEnabled) {
    lines.push(
      '  if (isPlainHostName(h) || h === "localhost" || shExpMatch(h, "*.local") || /^(127\\.|10\\.|192\\.168\\.|172\\.(1[6-9]|2\\d|3[0-1])\\.)/.test(h)) {',
      '    return "DIRECT";',
      '  }'
    );
  }

  // Never trap NordVPN API or proxy endpoints inside a proxy loop
  lines.push('  if (matchDomain("nordvpn.com")) return "DIRECT";');

  const activeRules = (cfg.focusRules || []).filter((r) => r.enabled);
  for (const rule of activeRules) {
    const norm = normalizeDomain(rule.domain);
    if (!norm) continue;
    const clean = norm.replace(/^\*\./, '');
    if (rule.pinnedHostname || rule.pinnedProxyHostname) {
      const dir = proxyDirective(
        cfg.transportMode,
        rule.pinnedHostname || '',
        rule.pinnedProxyHostname || '',
        rule.localSocksPort || cfg.defaultLocalSocksPort || 10808,
        Boolean(cfg.killSwitchEnabled)
      );
      lines.push(`  if (matchDomain(${JSON.stringify(clean)})) return ${JSON.stringify(dir)};`);
    } else if (cfg.siteRoutingMode === 'focus_only') {
      lines.push(`  if (matchDomain(${JSON.stringify(clean)})) return ${JSON.stringify(defProxy)};`);
    }
  }

  if (cfg.siteRoutingMode === 'focus_only') {
    lines.push('  return "DIRECT";');
  } else if (cfg.siteRoutingMode === 'exclude') {
    for (const dom of cfg.excludedDomains || []) {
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

export function evaluateDomainRoute(cfg, rawDomain) {
  const norm = normalizeDomain(rawDomain);
  const h = (norm || '').replace(/^\*\./, '').toLowerCase();
  const matchDomain = (d) => h === d || h.endsWith(`.${d}`);

  const isVpnMode =
    cfg.connectionMode === 'vpn_only' ||
    cfg.connectionMode === 'cf_vpn' ||
    cfg.connectionMode === 'google_vpn';

  const isLan =
    !h ||
    !h.includes('.') ||
    h === 'localhost' ||
    h.endsWith('.local') ||
    /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(h);

  if (isKillSwitchTripped(cfg)) {
    if (cfg.lanBypassEnabled && isLan) {
      return { routedViaProxy: false, action: 'DIRECT', proxyHost: '', reason: 'LAN bypass' };
    }
    if (matchDomain('nordvpn.com')) {
      return { routedViaProxy: false, action: 'DIRECT', proxyHost: '', reason: 'NordVPN control bypass' };
    }
    return { routedViaProxy: false, action: 'KILL_SWITCH', proxyHost: '127.0.0.1:1', reason: 'Kill Switch engaged' };
  }

  if (!cfg.connected || !isVpnMode || (!cfg.defaultHostname && !cfg.defaultProxyHostname)) {
    return { routedViaProxy: false, action: 'DIRECT', proxyHost: '', reason: 'VPN standby or DNS-only mode' };
  }

  if (cfg.lanBypassEnabled && isLan) {
    return { routedViaProxy: false, action: 'DIRECT', proxyHost: '', reason: 'LAN bypass' };
  }
  if (matchDomain('nordvpn.com')) {
    return { routedViaProxy: false, action: 'DIRECT', proxyHost: '', reason: 'NordVPN control bypass' };
  }

  const defaultProxy = toNordProxyHostname(cfg.defaultHostname || '', cfg.defaultProxyHostname || '');
  const activeRules = (cfg.focusRules || []).filter((r) => r.enabled);
  for (const rule of activeRules) {
    const rNorm = normalizeDomain(rule.domain);
    if (!rNorm) continue;
    const clean = rNorm.replace(/^\*\./, '');
    if (matchDomain(clean)) {
      if (rule.pinnedHostname || rule.pinnedProxyHostname) {
        const pinned = toNordProxyHostname(rule.pinnedHostname || '', rule.pinnedProxyHostname || '');
        return {
          routedViaProxy: true,
          action: 'PINNED_PROXY',
          proxyHost: pinned,
          countryCode: rule.countryCode || '',
          reason: `Per-site rule (${rule.countryName || rule.countryCode || 'Pinned'})`,
        };
      }
      if (cfg.siteRoutingMode === 'focus_only') {
        return {
          routedViaProxy: true,
          action: 'DEFAULT_PROXY',
          proxyHost: defaultProxy,
          reason: 'Focus rule -> Default VPN tunnel',
        };
      }
    }
  }

  if (cfg.siteRoutingMode === 'focus_only') {
    return {
      routedViaProxy: false,
      action: 'DIRECT',
      proxyHost: '',
      reason: 'Not in Focus List (siteRoutingMode = focus_only)',
    };
  }

  if (cfg.siteRoutingMode === 'exclude') {
    for (const dom of cfg.excludedDomains || []) {
      const eNorm = normalizeDomain(dom);
      if (!eNorm) continue;
      if (matchDomain(eNorm.replace(/^\*\./, ''))) {
        return { routedViaProxy: false, action: 'DIRECT', proxyHost: '', reason: 'Excluded domain' };
      }
    }
  }

  return {
    routedViaProxy: true,
    action: 'DEFAULT_PROXY',
    proxyHost: defaultProxy,
    reason: 'Default VPN tunnel',
  };
}

export function exportSecretFreeBackup(state) {
  return JSON.stringify(
    {
      schemaVersion: 4,
      platform: 'chromium-extension',
      secretsExcluded: true,
      connectionModeId: state.connectionMode,
      transportMode: state.transportMode,
      dnsPresetId: state.dnsPreset,
      customDohUrl: state.customDohUrl || '',
      selectedCountryId: state.selectedCountryId ?? -1,
      selectedCityName: state.selectedCityName || '',
      pinnedServerHostname: state.activeServer?.hostname || '',
      pinnedProxyHostname: state.activeServer?.proxyHostname || '',
      pinnedServerCode: state.activeServer?.serverCode || '',
      siteRoutingMode: state.siteRoutingMode,
      focusRules: (state.focusRules || []).map((r) => ({
        id: r.id,
        domain: r.domain,
        enabled: !!r.enabled,
        countryId: r.countryId ?? null,
        countryCode: r.countryCode || '',
        countryName: r.countryName || '',
        cityName: r.cityName || '',
        pinnedHostname: r.pinnedHostname || '',
        pinnedProxyHostname: r.pinnedProxyHostname || '',
        pinnedServerCode: r.pinnedServerCode || '',
      })),
      excludedDomains: state.excludedDomains || [],
      lanBypassEnabled: !!state.lanBypassEnabled,
      webRtcLeakShield: !!state.webRtcLeakShield,
      killSwitchEnabled: !!state.killSwitchEnabled,
      autoFailoverEnabled: !!state.autoFailoverEnabled,
      favoriteCountryIds: state.favoriteCountryIds || [],
      savedProfiles: state.savedProfiles || [],
    },
    null,
    2
  );
}

export function parseImportPayload(text) {
  const trimmed = (text || '').trim();
  if (!trimmed) throw new Error('Empty import content');

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const data = JSON.parse(trimmed);
    if (Array.isArray(data)) {
      const domains = data.map((d) => normalizeDomain(String(d))).filter(Boolean);
      return { kind: 'domains', domains: [...new Set(domains)] };
    }
    const focusRules = Array.isArray(data.focusRules)
      ? data.focusRules
          .map((r, idx) => {
            const norm = normalizeDomain(r.domain || '');
            if (!norm) return null;
            return {
              id: r.id || `rule-${Date.now()}-${idx}`,
              domain: norm,
              enabled: r.enabled !== false,
              countryId: typeof r.countryId === 'number' ? r.countryId : null,
              countryCode: typeof r.countryCode === 'string' ? r.countryCode : '',
              countryName: typeof r.countryName === 'string' ? r.countryName : '',
              cityName: typeof r.cityName === 'string' ? r.cityName : '',
              pinnedHostname: typeof r.pinnedHostname === 'string' ? r.pinnedHostname : '',
              pinnedProxyHostname:
                typeof r.pinnedProxyHostname === 'string'
                  ? r.pinnedProxyHostname
                  : r.pinnedHostname
                    ? toNordProxyHostname(r.pinnedHostname)
                    : '',
              pinnedServerCode: typeof r.pinnedServerCode === 'string' ? r.pinnedServerCode : '',
            };
          })
          .filter(Boolean)
      : null;

    const excludedDomains = Array.isArray(data.excludedDomains)
      ? [...new Set(data.excludedDomains.map((d) => normalizeDomain(String(d))).filter(Boolean))]
      : null;

    return {
      kind: 'config',
      connectionMode: ['vpn_only', 'cf_vpn', 'google_vpn', 'cf_only', 'google_only'].includes(
        data.connectionModeId
      )
        ? data.connectionModeId
        : undefined,
      transportMode: ['chrome_https_proxy', 'rust_wireguard_helper'].includes(data.transportMode)
        ? data.transportMode
        : undefined,
      dnsPreset: ['mode_default', 'cloudflare', 'google', 'adguard', 'quad9', 'custom'].includes(
        data.dnsPresetId
      )
        ? data.dnsPresetId
        : undefined,
      customDohUrl:
        typeof data.customDohUrl === 'string' && isValidCustomDohUrl(data.customDohUrl)
          ? data.customDohUrl.trim()
          : '',
      siteRoutingMode: ['focus_only', 'exclude', 'all_traffic'].includes(data.siteRoutingMode)
        ? data.siteRoutingMode
        : undefined,
      focusRules,
      excludedDomains,
      lanBypassEnabled: typeof data.lanBypassEnabled === 'boolean' ? data.lanBypassEnabled : undefined,
      webRtcLeakShield: typeof data.webRtcLeakShield === 'boolean' ? data.webRtcLeakShield : undefined,
      killSwitchEnabled: typeof data.killSwitchEnabled === 'boolean' ? data.killSwitchEnabled : undefined,
      autoFailoverEnabled:
        typeof data.autoFailoverEnabled === 'boolean' ? data.autoFailoverEnabled : undefined,
      favoriteCountryIds: Array.isArray(data.favoriteCountryIds) ? data.favoriteCountryIds : undefined,
    };
  }

  const domains = trimmed
    .split(/[\r\n,;]+/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .map(normalizeDomain)
    .filter(Boolean);
  if (domains.length === 0) throw new Error('No valid website domains found');
  return { kind: 'domains', domains: [...new Set(domains)] };
}

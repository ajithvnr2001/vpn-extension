import {
  compilePacScript,
  evaluateDomainRoute,
  extractServerNumber,
  isKillSwitchTripped,
  isValidCustomDohUrl,
  normalizeDomain,
  resolveEffectiveDoh,
  searchServers,
  toNordProxyHostname,
} from './core/engine.js';
import {
  AGENT_TOOLS,
  AGENT_TOOL_MAP,
  constantTimeEqual,
  generatePairingToken,
  isTierSufficient,
  sanitizeStateForAgent,
} from './core/agent.js';

const NORD_BASE = 'https://api.nordvpn.com/v1';
const NATIVE_HOST_NAME = 'com.swifttunnel.helper';
const AGENT_KEEPALIVE_ALARM = 'swifttunnel_agent_keepalive';

const DEFAULT_AGENT_CONTROL = {
  enabled: false,
  permissionTier: 'standard', // 'read_only' | 'standard' | 'full'
  pairingToken: '',
  bridgeUrl: 'ws://127.0.0.1:3000/api/agent/ws',
  nativeBridgeEnabled: false,
};

const DEFAULT_STATE = {
  connected: false,
  connectionMode: 'vpn_only',
  transportMode: 'chrome_https_proxy',
  dnsPreset: 'mode_default',
  customDohUrl: '',
  siteRoutingMode: 'focus_only',
  lanBypassEnabled: true,
  webRtcLeakShield: true,
  killSwitchEnabled: false,
  tunnelHealthy: true,
  autoFailoverEnabled: true,
  selectedCountryId: 228,
  selectedCityName: '',
  activeServer: null,
  focusRules: [
    {
      id: 'default-1',
      domain: 'ipinfo.io',
      enabled: true,
      countryId: null,
      countryCode: '',
      countryName: '',
      cityName: '',
      pinnedHostname: '',
      pinnedProxyHostname: '',
      pinnedServerCode: '',
    },
  ],
  excludedDomains: ['localhost', 'lan.local'],
  favoriteCountryIds: [228, 227, 2, 100],
  savedProfiles: [],
  credentials: {
    verified: false,
    username: '',
    password: '',
    maskedUser: '',
    hasWireGuardKey: false,
  },
  agentControl: { ...DEFAULT_AGENT_CONTROL },
};

let serverCatalogCache = { fetchedAt: 0, items: [] };
let countriesCache = { fetchedAt: 0, items: [] };
let cachedCredentials = null;
const authAttemptsByRequest = new Map();
let heartbeatHistory = [];
let agentAuditLog = [];

// Persistent Agent Bridge sockets/ports
let agentWs = null;
let agentWsConnected = false;
let agentWsLastError = '';
let agentWsReconnectTimer = null;
let nativePort = null;
let nativePortConnected = false;

function isSafeNordProxyHost(raw) {
  return /^[a-z0-9-]+\.proxy\.nordvpn\.com$/i.test((raw || '').trim());
}

function isLoopbackBridgeUrl(raw) {
  try {
    const parsed = new URL((raw || '').trim());
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return false;
    const h = parsed.hostname.toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '::1';
  } catch {
    return false;
  }
}

async function appendAgentAudit(entry) {
  const item = {
    id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    clientLabel: String(entry.clientLabel || 'Agent').slice(0, 48),
    transport: String(entry.transport || 'bridge').slice(0, 24),
    tool: String(entry.tool || 'unknown').slice(0, 40),
    status: entry.status || 'allowed', // 'allowed' | 'denied' | 'error'
    durationMs: Number(entry.durationMs || 0),
    summary: String(entry.summary || '').slice(0, 160),
  };
  agentAuditLog = [item, ...agentAuditLog].slice(0, 30);
  try {
    await chrome.storage.local.set({ swifttunnel_agent_audit: agentAuditLog });
  } catch {
    // Ignore storage quota errors for transient audit log
  }
  return item;
}

async function loadAgentAudit() {
  if (agentAuditLog.length > 0) return agentAuditLog;
  try {
    const res = await chrome.storage.local.get('swifttunnel_agent_audit');
    if (Array.isArray(res.swifttunnel_agent_audit)) {
      agentAuditLog = res.swifttunnel_agent_audit.slice(0, 30);
    }
  } catch {
    // ignore
  }
  return agentAuditLog;
}

/**
 * Measures real HTTPS/TLS RTT directly to a NordVPN *.proxy.nordvpn.com:89 node
 * (nordvpn.com is bypassed DIRECT in PAC so this measures true node latency without auth popups).
 */
async function probeNordNodeRtt(proxyHost, timeoutMs = 2600) {
  const clean = (proxyHost || '').trim().toLowerCase();
  if (!isSafeNordProxyHost(clean)) {
    return { ok: false, latencyMs: null, error: 'Invalid proxy host' };
  }
  const t0 = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await fetch(`https://${clean}:89/`, {
      method: 'HEAD',
      mode: 'no-cors',
      cache: 'no-store',
      signal: controller.signal,
    });
    clearTimeout(timer);
    return { ok: true, latencyMs: Math.max(1, Math.round(performance.now() - t0)) };
  } catch (err) {
    clearTimeout(timer);
    const elapsed = Math.round(performance.now() - t0);
    if (err?.name === 'AbortError' || elapsed >= timeoutMs - 40) {
      return { ok: false, latencyMs: null, error: 'Timeout' };
    }
    if (elapsed >= 5) {
      return { ok: true, latencyMs: elapsed };
    }
    return { ok: false, latencyMs: null, error: err?.message || 'Unreachable' };
  }
}

async function pingNordServersBatch(rawHosts) {
  const hosts = [];
  for (const h of rawHosts || []) {
    const clean = toNordProxyHostname(String(h || ''), '').toLowerCase();
    if (isSafeNordProxyHost(clean) && !hosts.includes(clean)) {
      hosts.push(clean);
    }
    if (hosts.length >= 18) break;
  }
  const results = await Promise.all(
    hosts.map(async (host) => {
      const r = await probeNordNodeRtt(host, 2400);
      return [host, r];
    })
  );
  const pings = {};
  for (const [host, r] of results) pings[host] = r;
  return pings;
}

async function runHeartbeat(state) {
  const isVpn = state.connected && isVpnConnectionMode(state.connectionMode);
  const proxyHost = state.activeServer
    ? toNordProxyHostname(state.activeServer.hostname, state.activeServer.proxyHostname || '')
    : '';
  const doh = resolveEffectiveDoh(state.connectionMode, state.dnsPreset, state.customDohUrl);

  const tunnelPromise = isVpn && proxyHost
    ? probeNordNodeRtt(proxyHost, 3500).then((r) => ({
        checked: true,
        ok: r.ok,
        proxyHostname: proxyHost,
        latencyMs: r.latencyMs,
        error: r.error,
      }))
    : Promise.resolve({
        checked: false,
        ok: true,
        proxyHostname: '',
        latencyMs: null,
      });

  const dohPromise = (async () => {
    const t0 = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3800);
    try {
      const sep = doh.dohUrl.includes('?') ? '&' : '?';
      const resp = await fetch(`${doh.dohUrl}${sep}name=cloudflare.com&type=A`, {
        headers: { Accept: 'application/dns-json' },
        cache: 'no-store',
        signal: controller.signal,
      });
      clearTimeout(timer);
      const latencyMs = Math.max(1, Math.round(performance.now() - t0));
      if (!resp.ok) {
        return { ok: false, label: doh.label, primary: doh.primary, latencyMs, error: `HTTP ${resp.status}` };
      }
      const json = await resp.json();
      const ok = Array.isArray(json.Answer) && json.Answer.length > 0;
      return { ok, label: doh.label, primary: doh.primary, latencyMs };
    } catch (err) {
      clearTimeout(timer);
      return {
        ok: false,
        label: doh.label,
        primary: doh.primary,
        latencyMs: null,
        error: err?.name === 'AbortError' ? 'Timeout' : 'DoH failed',
      };
    }
  })();

  const [tunnel, dohRes] = await Promise.all([tunnelPromise, dohPromise]);
  const sample = {
    timestamp: new Date().toISOString(),
    ok: (tunnel.checked ? tunnel.ok : true) && dohRes.ok,
    tunnel,
    doh: dohRes,
  };
  heartbeatHistory = [...heartbeatHistory.slice(-15), sample];

  if (state.killSwitchEnabled && tunnel.checked && !tunnel.ok && state.tunnelHealthy !== false) {
    const next = await saveState({ tunnelHealthy: false });
    await applyProxySettings(next);
  } else if (tunnel.checked && tunnel.ok && state.tunnelHealthy === false) {
    const next = await saveState({ tunnelHealthy: true });
    await applyProxySettings(next);
  }

  return { sample, history: heartbeatHistory };
}

async function fetchCountries() {
  const now = Date.now();
  if (countriesCache.items.length > 0 && now - countriesCache.fetchedAt < 30 * 60 * 1000) {
    return countriesCache.items;
  }
  const resp = await fetch(`${NORD_BASE}/servers/countries`);
  if (!resp.ok) throw new Error(`Countries fetch failed (${resp.status})`);
  const raw = await resp.json();
  const items = raw
    .map((c) => ({
      id: Number(c.id),
      name: String(c.name || ''),
      code: String(c.code || '').toUpperCase(),
    }))
    .filter((c) => c.id > 0 && c.name)
    .sort((a, b) => a.name.localeCompare(b.name));
  countriesCache = { fetchedAt: now, items };
  return items;
}

async function resolveCountryInput(rawCountry) {
  const q = String(rawCountry || '').trim();
  if (!q) return null;
  if (/^\d+$/.test(q)) {
    const id = Number(q);
    const list = await fetchCountries();
    return list.find((c) => c.id === id) || null;
  }
  const list = await fetchCountries();
  const upper = q.toUpperCase();
  const lower = q.toLowerCase();
  const aliases = {
    UK: 'GB',
    USA: 'US',
    AMERICA: 'US',
    INDIA: 'IN',
  };
  const codeTarget = aliases[upper] || upper;
  return (
    list.find((c) => c.code === codeTarget) ||
    list.find((c) => c.name.toLowerCase() === lower) ||
    list.find((c) => c.name.toLowerCase().includes(lower)) ||
    null
  );
}

async function getState() {
  const res = await chrome.storage.local.get('swifttunnel_state');
  const stored = res.swifttunnel_state || {};
  const merged = {
    ...DEFAULT_STATE,
    ...stored,
    agentControl: { ...DEFAULT_AGENT_CONTROL, ...(stored.agentControl || {}) },
  };
  if (merged.credentials?.username && merged.credentials?.password) {
    cachedCredentials = merged.credentials;
  }
  return merged;
}

function redactStateForUi(state) {
  return {
    ...state,
    credentials: {
      verified: Boolean(state.credentials?.verified),
      maskedUser: state.credentials?.maskedUser || '',
      hasWireGuardKey: Boolean(state.credentials?.hasWireGuardKey),
    },
  };
}

async function saveState(patch) {
  const current = await getState();
  const next = {
    ...current,
    ...patch,
    agentControl: patch.agentControl
      ? { ...current.agentControl, ...patch.agentControl }
      : current.agentControl,
  };
  if (next.agentControl.enabled && !next.agentControl.pairingToken) {
    next.agentControl.pairingToken = generatePairingToken();
  }
  if (next.credentials?.username && next.credentials?.password) {
    cachedCredentials = next.credentials;
  } else if (patch.credentials && !patch.credentials.username) {
    cachedCredentials = null;
  }
  await chrome.storage.local.set({ swifttunnel_state: next });
  pushBridgeStatusUpdate(next);
  return next;
}

function isVpnConnectionMode(mode) {
  return mode === 'vpn_only' || mode === 'cf_vpn' || mode === 'google_vpn';
}

function updateBadge(state, killSwitchTripped = false) {
  if (killSwitchTripped) {
    chrome.action.setBadgeText({ text: 'LOCK' });
    chrome.action.setBadgeBackgroundColor({ color: '#EF4444' });
    return;
  }
  if (!state.connected) {
    chrome.action.setBadgeText({ text: '' });
    return;
  }
  const isDnsOnly = state.connectionMode === 'cf_only' || state.connectionMode === 'google_only';
  chrome.action.setBadgeText({
    text: isDnsOnly ? 'DNS' : state.activeServer?.countryCode || 'VPN',
  });
  chrome.action.setBadgeBackgroundColor({
    color: isDnsOnly ? '#F59E0B' : '#22C55E',
  });
}

async function applyWebRtcShield(enabled) {
  if (!chrome.privacy?.network?.webRTCIPHandlingPolicy) return;
  try {
    await chrome.privacy.network.webRTCIPHandlingPolicy.set({
      value: enabled ? 'disable_non_proxied_udp' : 'default',
    });
  } catch {
    // Gracefully skip if controlled by enterprise policy
  }
}

async function applyProxySettings(state) {
  const isVpn = isVpnConnectionMode(state.connectionMode);
  const proxyHost = state.activeServer?.hostname
    ? toNordProxyHostname(state.activeServer.hostname, state.activeServer.proxyHostname || '')
    : '';

  const pacConfig = {
    connected: Boolean(state.connected),
    connectionMode: state.connectionMode,
    transportMode: state.transportMode,
    siteRoutingMode: state.siteRoutingMode,
    defaultHostname: state.activeServer?.hostname || '',
    defaultProxyHostname: proxyHost,
    defaultLocalSocksPort: 10808,
    lanBypassEnabled: state.lanBypassEnabled,
    killSwitchEnabled: Boolean(state.killSwitchEnabled),
    tunnelHealthy: state.tunnelHealthy !== false,
    focusRules: state.focusRules,
    excludedDomains: state.excludedDomains,
  };

  const tripped = isKillSwitchTripped(pacConfig);

  if (tripped) {
    const pacScript = compilePacScript(pacConfig);
    await chrome.proxy.settings.set({
      value: {
        mode: 'pac_script',
        pacScript: { data: pacScript },
      },
      scope: 'regular',
    });
    await applyWebRtcShield(true);
    updateBadge(state, true);
    return { applied: 'KILL_SWITCH', pacScript, proxyHost: '127.0.0.1:1' };
  }

  if (!state.connected || !isVpn || !state.activeServer?.hostname) {
    await chrome.proxy.settings.clear({ scope: 'regular' });
    await applyWebRtcShield(false);
    updateBadge(state, false);
    return { applied: 'DIRECT', pacScript: compilePacScript({ ...pacConfig, connected: false }) };
  }

  const pacScript = compilePacScript(pacConfig);

  await chrome.proxy.settings.set({
    value: {
      mode: 'pac_script',
      pacScript: { data: pacScript },
    },
    scope: 'regular',
  });

  await applyWebRtcShield(state.webRtcLeakShield);
  updateBadge(state, false);
  return { applied: 'PAC', pacScript, proxyHost };
}

if (chrome.proxy?.onProxyError) {
  chrome.proxy.onProxyError.addListener(async () => {
    const current = await getState();
    if (current.killSwitchEnabled && current.connected && current.tunnelHealthy !== false) {
      const next = await saveState({ tunnelHealthy: false });
      await applyProxySettings(next);
    }
  });
}

chrome.webRequest.onAuthRequired.addListener(
  (details, callback) => {
    if (!details.isProxy) {
      callback({});
      return;
    }
    const attempts = authAttemptsByRequest.get(details.requestId) || 0;
    if (attempts >= 2) {
      authAttemptsByRequest.delete(details.requestId);
      callback({ cancel: true });
      return;
    }
    authAttemptsByRequest.set(details.requestId, attempts + 1);

    if (cachedCredentials?.username && cachedCredentials?.password) {
      callback({
        authCredentials: {
          username: cachedCredentials.username,
          password: cachedCredentials.password,
        },
      });
      return;
    }

    chrome.storage.local.get('swifttunnel_state', (res) => {
      const creds = res?.swifttunnel_state?.credentials;
      if (creds?.username && creds?.password) {
        cachedCredentials = creds;
        callback({
          authCredentials: {
            username: creds.username,
            password: creds.password,
          },
        });
      } else {
        callback({});
      }
    });
  },
  { urls: ['<all_urls>'] },
  ['asyncBlocking']
);

chrome.webRequest.onCompleted.addListener(
  (details) => authAttemptsByRequest.delete(details.requestId),
  { urls: ['<all_urls>'] }
);
chrome.webRequest.onErrorOccurred.addListener(
  (details) => authAttemptsByRequest.delete(details.requestId),
  { urls: ['<all_urls>'] }
);

function mapServer(raw) {
  const loc = raw.locations?.[0];
  const country = loc?.country || {};
  const city = country.city || {};
  const num = extractServerNumber(raw.name, raw.hostname);
  const techs = raw.technologies || [];
  const proxyTech = techs.find((t) => t.identifier === 'proxy_ssl');
  const proxyHostMeta = proxyTech?.metadata?.find((m) => m.name === 'proxy_hostname');
  const proxyHostname = toNordProxyHostname(raw.hostname, proxyHostMeta?.value || '');
  return {
    id: raw.id,
    name: raw.name || raw.hostname,
    hostname: raw.hostname,
    proxyHostname,
    serverCode: num !== null ? `#${num}` : '',
    stationIp: raw.station || '',
    loadPercent: Number(raw.load ?? 0),
    countryId: Number(country.id ?? -1),
    countryName: country.name || 'Unknown',
    countryCode: (country.code || '').toUpperCase(),
    cityName: city.name || '',
    supportsHttpsProxy: Boolean(proxyTech),
    supportsWireGuard: techs.some((t) => t.identifier === 'wireguard_udp'),
  };
}

let catalogInFlight = null;

async function fetchRecommendations(countryId, limit = 12) {
  const params = new URLSearchParams({
    'filters[servers_technologies][identifier]': 'proxy_ssl',
    limit: String(Math.max(1, Math.min(50, limit))),
  });
  if (countryId && countryId > 0) {
    params.set('filters[country_id]', String(countryId));
  }
  const resp = await fetch(`${NORD_BASE}/servers/recommendations?${params.toString()}`, {
    signal: AbortSignal.timeout(12000),
  });
  if (!resp.ok) throw new Error(`NordVPN API returned ${resp.status}`);
  const data = await resp.json();
  return data.map(mapServer);
}

async function fetchCatalog(force = false) {
  const now = Date.now();
  if (!force && serverCatalogCache.items.length > 0 && now - serverCatalogCache.fetchedAt < 15 * 60 * 1000) {
    return serverCatalogCache.items;
  }
  if (!force && catalogInFlight) {
    return catalogInFlight;
  }
  catalogInFlight = (async () => {
    const resp = await fetch(
      `${NORD_BASE}/servers?limit=16384&filters[servers_technologies][identifier]=proxy_ssl`,
      { signal: AbortSignal.timeout(25000) }
    );
    if (!resp.ok) throw new Error(`Catalog fetch failed (${resp.status})`);
    const data = await resp.json();
    const items = data.map(mapServer);
    serverCatalogCache = { fetchedAt: Date.now(), items };
    return items;
  })();
  try {
    return await catalogInFlight;
  } finally {
    catalogInFlight = null;
  }
}

async function searchServersFast(rawQuery = '', limit = 15) {
  const q = String(rawQuery || '').trim();
  const safeLimit = Math.max(1, Math.min(30, Number(limit || 15)));
  const now = Date.now();
  if (serverCatalogCache.items.length > 0 && now - serverCatalogCache.fetchedAt < 15 * 60 * 1000) {
    const matches = searchServers(serverCatalogCache.items, q, safeLimit);
    return { totalCatalog: serverCatalogCache.items.length, matches };
  }
  const hasDigitsOrRange = /#|\d/.test(q) || q.includes('.');
  if (!q) {
    const recs = await fetchRecommendations(0, Math.max(20, safeLimit));
    return { totalCatalog: recs.length, matches: recs.slice(0, safeLimit) };
  }
  if (!hasDigitsOrRange) {
    const country = await resolveCountryInput(q);
    if (country) {
      const recs = await fetchRecommendations(country.id, Math.max(20, safeLimit));
      return { totalCatalog: recs.length, matches: recs.slice(0, safeLimit) };
    }
  }
  const catalog = await fetchCatalog(false);
  const matches = searchServers(catalog, q, safeLimit);
  return { totalCatalog: catalog.length, matches };
}

async function verifyNordToken(token) {
  const basic = btoa(`token:${token.trim()}`);
  const resp = await fetch(`${NORD_BASE}/users/services/credentials`, {
    headers: { Authorization: `Basic ${basic}` },
  });
  if (resp.status === 401 || resp.status === 403) {
    throw new Error('Invalid or expired NordVPN Access Token');
  }
  if (!resp.ok) {
    throw new Error(`NordVPN credentials error (${resp.status})`);
  }
  const data = await resp.json();
  const user = data.username || '';
  const maskedUser = user.length > 6 ? `${user.slice(0, 3)}•••${user.slice(-3)}` : '***';
  const creds = {
    verified: true,
    username: data.username || '',
    password: data.password || '',
    maskedUser,
    hasWireGuardKey: Boolean(data.nordlynx_private_key),
  };
  await saveState({ credentials: creds });
  return {
    verified: true,
    maskedUser,
    hasWireGuardKey: creds.hasWireGuardKey,
  };
}

async function saveManualServiceCredentials(username, password) {
  const u = (username || '').trim();
  const p = (password || '').trim();
  if (!u || !p) throw new Error('Enter both NordVPN service username and password');
  const maskedUser = u.length > 6 ? `${u.slice(0, 3)}•••${u.slice(-3)}` : '***';
  await saveState({
    credentials: {
      verified: true,
      username: u,
      password: p,
      maskedUser,
      hasWireGuardKey: false,
    },
  });
  return { verified: true, maskedUser };
}

async function verifyFocusedSiteLive(state, rawDomain) {
  const norm = normalizeDomain(rawDomain);
  if (!norm) return { ok: false, domain: rawDomain, message: 'Invalid website domain' };
  const cleanHost = norm.replace(/^\*\./, '');

  const route = evaluateDomainRoute(
    {
      ...state,
      defaultHostname: state.activeServer?.hostname || '',
      defaultProxyHostname: state.activeServer?.proxyHostname || '',
    },
    cleanHost
  );

  if (route.routedViaProxy && state.transportMode === 'chrome_https_proxy' && !state.credentials?.username) {
    return {
      ok: false,
      domain: cleanHost,
      routedViaProxy: false,
      action: route.action,
      proxyHost: route.proxyHost,
      reason: route.reason,
      message: 'NordVPN credentials missing — verify your Access Token in Tools first',
    };
  }

  if (route.action === 'KILL_SWITCH') {
    return {
      ok: false,
      domain: cleanHost,
      routedViaProxy: false,
      action: 'KILL_SWITCH',
      proxyHost: '127.0.0.1:1',
      reason: route.reason,
      message: 'Blocked by Kill Switch (PROXY 127.0.0.1:1) — reconnect a healthy server or disable Kill Switch',
    };
  }

  const start = performance.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    await fetch(`https://${cleanHost}/`, {
      method: 'HEAD',
      mode: 'no-cors',
      cache: 'no-store',
      signal: controller.signal,
    });
    clearTimeout(timer);
    const latencyMs = Math.round(performance.now() - start);

    return {
      ok: true,
      domain: cleanHost,
      latencyMs,
      routedViaProxy: route.routedViaProxy,
      action: route.action,
      proxyHost: route.routedViaProxy ? route.proxyHost : 'DIRECT',
      reason: route.reason,
      message: route.routedViaProxy
        ? `Connected via ${route.proxyHost}:89 (${latencyMs}ms · ${route.reason})`
        : `Reachable DIRECT (${latencyMs}ms · ${route.reason})`,
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - start);
    return {
      ok: false,
      domain: cleanHost,
      latencyMs,
      routedViaProxy: route.routedViaProxy,
      action: route.action,
      proxyHost: route.routedViaProxy ? route.proxyHost : 'DIRECT',
      reason: route.reason,
      message: `Connection failed (${latencyMs}ms): ${err?.message || 'Proxy/TLS or auth error'} — try Hop Lower Load or re-verify token`,
    };
  }
}

async function runLeakAndDohCheck(state) {
  const traceResp = await fetch('https://1.1.1.1/cdn-cgi/trace', { cache: 'no-store' });
  const traceText = await traceResp.text();
  const trace = {};
  for (const line of traceText.split('\n')) {
    const idx = line.indexOf('=');
    if (idx > 0) trace[line.slice(0, idx)] = line.slice(idx + 1).trim();
  }

  const doh = resolveEffectiveDoh(state.connectionMode, state.dnsPreset, state.customDohUrl);
  const start = performance.now();
  let dohAnswers = [];
  let dohOk = false;
  try {
    const sep = doh.dohUrl.includes('?') ? '&' : '?';
    const r = await fetch(`${doh.dohUrl}${sep}name=cloudflare.com&type=A`, {
      headers: { Accept: 'application/dns-json' },
      cache: 'no-store',
    });
    const j = await r.json();
    dohAnswers = (j.Answer || []).map((a) => a.data).filter(Boolean);
    dohOk = dohAnswers.length > 0;
  } catch {
    dohOk = false;
  }
  const dohLatencyMs = Math.round(performance.now() - start);
  return {
    trace: {
      ip: trace.ip || 'Unknown',
      loc: trace.loc || '??',
      colo: trace.colo || '—',
      tls: trace.tls || '—',
      matchesServerIp: Boolean(state.activeServer?.stationIp && trace.ip === state.activeServer.stationIp),
    },
    doh: {
      label: doh.label,
      primary: doh.primary,
      ok: dohOk,
      latencyMs: dohLatencyMs,
      answers: dohAnswers,
    },
  };
}

function pingNativeHelper(message) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, message, (reply) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, message: chrome.runtime.lastError.message });
        } else {
          resolve(reply || { ok: false, message: 'No response from helper' });
        }
      });
    } catch (err) {
      resolve({ ok: false, message: String(err) });
    }
  });
}

// =========================================================================
// UNIFIED AGENTIC DISPATCHER (Claude / ChatGPT / MCP / Agent Console Tab)
// =========================================================================
async function executeAgentTool(toolName, rawArgs = {}, meta = {}) {
  const t0 = performance.now();
  const state = await getState();
  const clientLabel = meta.clientLabel || 'Agent';
  const transport = meta.transport || 'bridge';

  const deny = async (reason, code = 'PERMISSION_DENIED') => {
    const durationMs = Math.max(1, Math.round(performance.now() - t0));
    await appendAgentAudit({
      clientLabel,
      transport,
      tool: toolName,
      status: 'denied',
      durationMs,
      summary: reason,
    });
    return { ok: false, code, error: reason };
  };

  if (!meta.bypassEnabledGate && !state.agentControl?.enabled) {
    return deny('Agent Control is disabled in SwiftTunnel -> Tools. Enable Agent Control first.', 'AGENT_DISABLED');
  }

  if (meta.requirePairingToken) {
    const expected = state.agentControl?.pairingToken || '';
    if (!expected || !constantTimeEqual(String(meta.pairingToken || ''), expected)) {
      return deny('Invalid or missing Agent Pairing Token', 'AUTH_ERROR');
    }
  }

  const toolDef = AGENT_TOOL_MAP[toolName];
  if (!toolDef) {
    return deny(`Unknown agent tool "${toolName}"`, 'UNKNOWN_TOOL');
  }

  const activeTier = state.agentControl?.permissionTier || 'standard';
  if (!isTierSufficient(activeTier, toolDef.tier)) {
    return deny(
      `Permission denied: "${toolName}" requires "${toolDef.tier}" tier (current: "${activeTier}")`,
      'PERMISSION_DENIED'
    );
  }

  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  try {
    let result;
    let summary = '';

    switch (toolName) {
      case 'get_status': {
        const clean = sanitizeStateForAgent(state, isKillSwitchTripped);
        result = {
          status: clean,
          heartbeatHistory: heartbeatHistory.slice(-6),
          bridge: {
            wsConnected: agentWsConnected,
            nativeConnected: nativePortConnected,
          },
        };
        summary = `${clean.connected ? 'Connected' : 'Standby'} · ${clean.activeServer?.countryCode || 'Auto'}`;
        break;
      }

      case 'connect': {
        const nextMode = args.connectionMode || state.connectionMode;
        if (!['vpn_only', 'cf_vpn', 'google_vpn', 'cf_only', 'google_only'].includes(nextMode)) {
          throw Object.assign(new Error('Invalid connectionMode'), { code: 'INVALID_INPUT' });
        }
        const nextSiteMode = args.siteRoutingMode || state.siteRoutingMode;
        if (!['focus_only', 'all_traffic', 'exclude'].includes(nextSiteMode)) {
          throw Object.assign(new Error('siteRoutingMode must be focus_only, all_traffic, or exclude'), {
            code: 'INVALID_INPUT',
          });
        }
        const isVpn = isVpnConnectionMode(nextMode);
        if (isVpn && state.transportMode === 'chrome_https_proxy' && !state.credentials?.username) {
          throw Object.assign(
            new Error(
              'NordVPN credentials are not verified yet. Verify your NordVPN Access Token in SwiftTunnel -> Tools (or via configure_nord_credentials in Full tier).'
            ),
            { code: 'CREDENTIALS_REQUIRED' }
          );
        }

        let targetServer = state.activeServer;
        let selectedCountryId = state.selectedCountryId;

        if (args.serverQuery) {
          const fast = await searchServersFast(String(args.serverQuery), 5);
          if (!fast.matches.length) {
            throw Object.assign(new Error(`No NordVPN proxy_ssl server matched "${args.serverQuery}"`), {
              code: 'INVALID_INPUT',
            });
          }
          targetServer = fast.matches[0];
          selectedCountryId = targetServer.countryId;
        } else if (args.country) {
          const country = await resolveCountryInput(args.country);
          if (!country) {
            throw Object.assign(new Error(`Could not match NordVPN country "${args.country}"`), {
              code: 'INVALID_INPUT',
            });
          }
          const recs = await fetchRecommendations(country.id);
          if (!recs.length) throw new Error(`No online proxy_ssl servers in ${country.name}`);
          targetServer = recs[0];
          selectedCountryId = country.id;
        } else if (isVpn && !targetServer?.proxyHostname) {
          const recs = await fetchRecommendations(selectedCountryId);
          if (!recs.length) throw new Error('No online NordVPN servers available');
          targetServer = recs[0];
        }

        let nextRules = [...(state.focusRules || [])];
        if (Array.isArray(args.domains) && args.domains.length > 0) {
          for (const rawDom of args.domains.slice(0, 25)) {
            const norm = normalizeDomain(String(rawDom || ''));
            if (!norm) continue;
            const pinMeta = targetServer && args.country
              ? {
                  countryId: targetServer.countryId,
                  countryCode: targetServer.countryCode,
                  countryName: targetServer.countryName,
                  cityName: targetServer.cityName,
                  pinnedHostname: targetServer.hostname,
                  pinnedProxyHostname: targetServer.proxyHostname,
                  pinnedServerCode: targetServer.serverCode,
                }
              : null;
            const idx = nextRules.findIndex((r) => r.domain === norm);
            if (idx >= 0) {
              nextRules[idx] = { ...nextRules[idx], enabled: true, ...(pinMeta || {}) };
            } else {
              nextRules.push({
                id: `site-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                domain: norm,
                enabled: true,
                ...(pinMeta || {
                  countryId: null,
                  countryCode: '',
                  countryName: '',
                  cityName: '',
                  pinnedHostname: '',
                  pinnedProxyHostname: '',
                  pinnedServerCode: '',
                }),
              });
            }
          }
        }

        const next = await saveState({
          connected: true,
          connectionMode: nextMode,
          siteRoutingMode: nextSiteMode,
          focusRules: nextRules,
          selectedCountryId,
          activeServer: targetServer,
          tunnelHealthy: true,
        });
        const applied = await applyProxySettings(next);
        const routingWarning =
          isVpn && next.siteRoutingMode === 'focus_only' && (!next.focusRules || next.focusRules.length === 0)
            ? "siteRoutingMode is 'focus_only' with 0 focusRules — traffic stays DIRECT until you call set_site_rule or set_site_routing_mode('all_traffic')."
            : undefined;
        result = {
          applied: applied.applied,
          ...(routingWarning ? { routingWarning } : {}),
          status: sanitizeStateForAgent(next, isKillSwitchTripped),
        };
        summary = `Connected ${targetServer?.name || nextMode}`;
        break;
      }

      case 'disconnect': {
        const next = await saveState({ connected: false });
        const applied = await applyProxySettings(next);
        result = {
          applied: applied.applied,
          status: sanitizeStateForAgent(next, isKillSwitchTripped),
        };
        summary = applied.applied === 'KILL_SWITCH' ? 'Disconnected (Kill Switch Active)' : 'Disconnected';
        break;
      }

      case 'hop_server': {
        let countryId = state.selectedCountryId;
        if (args.country) {
          const c = await resolveCountryInput(args.country);
          if (!c) throw new Error(`Unknown country "${args.country}"`);
          countryId = c.id;
        }
        const recs = await fetchRecommendations(countryId);
        if (!recs.length) throw new Error('No recommended servers returned');
        const nextSrv = recs.find((s) => s.hostname !== state.activeServer?.hostname) || recs[0];
        const next = await saveState({
          selectedCountryId: countryId,
          activeServer: nextSrv,
          tunnelHealthy: true,
        });
        const applied = await applyProxySettings(next);
        result = {
          applied: applied.applied,
          server: nextSrv,
          status: sanitizeStateForAgent(next, isKillSwitchTripped),
        };
        summary = `Hopped to ${nextSrv.name} (${nextSrv.loadPercent}%)`;
        break;
      }

      case 'set_connection_mode': {
        const mode = String(args.mode || '');
        if (!['vpn_only', 'cf_vpn', 'google_vpn', 'cf_only', 'google_only'].includes(mode)) {
          throw new Error('Invalid mode');
        }
        if (state.connected && isVpnConnectionMode(mode) && !state.credentials?.username) {
          throw new Error('NordVPN credentials missing; verify token in Tools before switching to VPN mode.');
        }
        const next = await saveState({ connectionMode: mode });
        const applied = await applyProxySettings(next);
        result = { applied: applied.applied, status: sanitizeStateForAgent(next, isKillSwitchTripped) };
        summary = `Mode -> ${mode}`;
        break;
      }

      case 'search_servers': {
        const limit = Math.max(1, Math.min(30, Number(args.limit || 15)));
        const { totalCatalog, matches } = await searchServersFast(String(args.query || ''), limit);
        result = { totalCatalog, count: matches.length, servers: matches };
        summary = `${matches.length} server(s) matched`;
        break;
      }

      case 'ping_servers': {
        let hosts = Array.isArray(args.proxyHostnames) ? args.proxyHostnames : [];
        let matchedServers = [];
        if (hosts.length === 0) {
          const fast = await searchServersFast(String(args.query || ''), 12);
          matchedServers = fast.matches;
          hosts = matchedServers.map((s) => toNordProxyHostname(s.hostname, s.proxyHostname));
        }
        const pings = await pingNordServersBatch(hosts);
        const ranked = Object.entries(pings)
          .map(([proxyHostname, p]) => {
            const srv = matchedServers.find((s) => toNordProxyHostname(s.hostname, s.proxyHostname) === proxyHostname);
            return {
              proxyHostname,
              name: srv?.name || proxyHostname,
              countryCode: srv?.countryCode || '',
              ok: p.ok,
              latencyMs: p.latencyMs,
            };
          })
          .sort((a, b) => (a.latencyMs ?? 99999) - (b.latencyMs ?? 99999));
        result = { count: ranked.length, results: ranked };
        summary = ranked[0]?.latencyMs ? `Fastest ${ranked[0].name} (${ranked[0].latencyMs}ms)` : `Pinged ${ranked.length}`;
        break;
      }

      case 'connect_fastest': {
        if (isVpnConnectionMode(state.connectionMode) && !state.credentials?.username) {
          throw new Error('NordVPN credentials missing — verify token in Tools first.');
        }
        const fast = await searchServersFast(String(args.query || ''), 12);
        const candidates = fast.matches;
        if (!candidates.length) throw new Error('No matching NordVPN servers found');
        const pings = await pingNordServersBatch(
          candidates.map((s) => toNordProxyHostname(s.hostname, s.proxyHostname))
        );
        let best = null;
        let bestMs = Infinity;
        for (const srv of candidates) {
          const ph = toNordProxyHostname(srv.hostname, srv.proxyHostname);
          const p = pings[ph];
          if (p?.ok && typeof p.latencyMs === 'number' && p.latencyMs < bestMs) {
            best = srv;
            bestMs = p.latencyMs;
          }
        }
        if (!best) best = candidates[0];
        const next = await saveState({
          connected: true,
          selectedCountryId: best.countryId,
          activeServer: best,
          tunnelHealthy: true,
        });
        const applied = await applyProxySettings(next);
        result = {
          applied: applied.applied,
          latencyMs: Number.isFinite(bestMs) ? bestMs : null,
          server: best,
          status: sanitizeStateForAgent(next, isKillSwitchTripped),
        };
        summary = `Connected fastest: ${best.name}${Number.isFinite(bestMs) ? ` (${bestMs}ms)` : ''}`;
        break;
      }

      case 'set_site_routing_mode': {
        const mode = String(args.mode || '');
        if (!['focus_only', 'all_traffic', 'exclude'].includes(mode)) {
          throw new Error('siteRoutingMode must be focus_only, all_traffic, or exclude');
        }
        const next = await saveState({ siteRoutingMode: mode });
        const applied = await applyProxySettings(next);
        result = { applied: applied.applied, status: sanitizeStateForAgent(next, isKillSwitchTripped) };
        summary = `Site routing -> ${mode}`;
        break;
      }

      case 'list_sites': {
        const clean = sanitizeStateForAgent(state, isKillSwitchTripped);
        result = {
          siteRoutingMode: clean.siteRoutingMode,
          focusRules: clean.focusRules,
          excludedDomains: clean.excludedDomains,
        };
        summary = `${clean.focusRules.length} focus, ${clean.excludedDomains.length} excluded`;
        break;
      }

      case 'set_site_rule': {
        const norm = normalizeDomain(String(args.domain || ''));
        if (!norm) throw new Error(`Invalid domain "${args.domain}"`);

        if (args.exclude) {
          const nextExcluded = [...new Set([...(state.excludedDomains || []), norm])];
          const next = await saveState({ excludedDomains: nextExcluded });
          const applied = await applyProxySettings(next);
          result = { applied: applied.applied, excludedDomains: next.excludedDomains };
          summary = `Excluded ${norm} (DIRECT)`;
          break;
        }

        let pinMeta = null;
        if (args.country !== undefined) {
          const cStr = String(args.country || '').trim().toLowerCase();
          if (!cStr || cStr === 'default' || cStr === 'clear' || cStr === 'auto') {
            pinMeta = {
              countryId: null,
              countryCode: '',
              countryName: '',
              cityName: '',
              pinnedHostname: '',
              pinnedProxyHostname: '',
              pinnedServerCode: '',
            };
          } else {
            const c = await resolveCountryInput(args.country);
            if (!c) throw new Error(`Unknown country "${args.country}"`);
            const recs = await fetchRecommendations(c.id);
            if (!recs.length) throw new Error(`No online proxy_ssl servers in ${c.name}`);
            const srv = recs[0];
            pinMeta = {
              countryId: srv.countryId,
              countryCode: srv.countryCode,
              countryName: srv.countryName,
              cityName: srv.cityName,
              pinnedHostname: srv.hostname,
              pinnedProxyHostname: srv.proxyHostname,
              pinnedServerCode: srv.serverCode,
            };
          }
        }

        const existingIdx = (state.focusRules || []).findIndex((r) => r.domain === norm);
        let nextRules = [...(state.focusRules || [])];
        if (existingIdx >= 0) {
          nextRules[existingIdx] = {
            ...nextRules[existingIdx],
            enabled: args.enabled !== undefined ? Boolean(args.enabled) : true,
            ...(pinMeta || {}),
          };
        } else {
          nextRules.push({
            id: `site-${Date.now()}`,
            domain: norm,
            enabled: args.enabled !== undefined ? Boolean(args.enabled) : true,
            ...(pinMeta || {
              countryId: null,
              countryCode: '',
              countryName: '',
              cityName: '',
              pinnedHostname: '',
              pinnedProxyHostname: '',
              pinnedServerCode: '',
            }),
          });
        }
        const next = await saveState({ focusRules: nextRules });
        const applied = await applyProxySettings(next);
        const savedRule = next.focusRules.find((r) => r.domain === norm);
        result = { applied: applied.applied, rule: savedRule, status: sanitizeStateForAgent(next, isKillSwitchTripped) };
        summary = `${norm} -> ${savedRule?.countryCode || 'Default Tunnel'}`;
        break;
      }

      case 'remove_site_rule': {
        const norm = normalizeDomain(String(args.domain || ''));
        if (!norm) throw new Error(`Invalid domain "${args.domain}"`);
        const nextFocus = (state.focusRules || []).filter((r) => r.domain !== norm);
        const nextExcl = (state.excludedDomains || []).filter((d) => d !== norm);
        const next = await saveState({ focusRules: nextFocus, excludedDomains: nextExcl });
        const applied = await applyProxySettings(next);
        result = { applied: applied.applied, status: sanitizeStateForAgent(next, isKillSwitchTripped) };
        summary = `Removed ${norm}`;
        break;
      }

      case 'focus_active_tab': {
        const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        const tabUrl = tabs?.[0]?.url || '';
        const norm = normalizeDomain(tabUrl);
        if (!norm) throw new Error('Active tab has no public website domain');
        return await executeAgentTool(
          'set_site_rule',
          { domain: norm, country: args.country },
          meta
        );
      }

      case 'configure_dns': {
        const preset = String(args.preset || '');
        if (!['mode_default', 'cloudflare', 'google', 'adguard', 'quad9', 'custom'].includes(preset)) {
          throw new Error('Invalid DNS preset');
        }
        let customDohUrl = state.customDohUrl || '';
        if (args.customDohUrl !== undefined) {
          if (!isTierSufficient(activeTier, 'full')) {
            return deny('Setting a custom DoH endpoint requires Full Control permission tier.');
          }
          const cleaned = String(args.customDohUrl || '').trim();
          if (cleaned && !isValidCustomDohUrl(cleaned)) {
            throw new Error('Custom DoH URL must be a valid public HTTPS endpoint');
          }
          customDohUrl = cleaned;
        }
        const next = await saveState({ dnsPreset: preset, customDohUrl });
        result = {
          effectiveDoh: resolveEffectiveDoh(next.connectionMode, next.dnsPreset, next.customDohUrl),
          status: sanitizeStateForAgent(next, isKillSwitchTripped),
        };
        summary = `DNS preset -> ${preset}`;
        break;
      }

      case 'set_security_controls': {
        const patch = {};
        if (typeof args.killSwitchEnabled === 'boolean') patch.killSwitchEnabled = args.killSwitchEnabled;
        if (typeof args.webRtcLeakShield === 'boolean') patch.webRtcLeakShield = args.webRtcLeakShield;
        if (typeof args.lanBypassEnabled === 'boolean') patch.lanBypassEnabled = args.lanBypassEnabled;
        if (args.resetKillSwitchLock === true) patch.tunnelHealthy = true;
        const next = await saveState(patch);
        const applied = await applyProxySettings(next);
        result = { applied: applied.applied, status: sanitizeStateForAgent(next, isKillSwitchTripped) };
        summary = `Security updated (KS=${next.killSwitchEnabled ? 'ON' : 'OFF'})`;
        break;
      }

      case 'verify_site': {
        const domain = String(args.domain || '').trim();
        if (!domain) throw new Error('Provide a domain to verify');
        result = await verifyFocusedSiteLive(state, domain);
        summary = result.message;
        break;
      }

      case 'run_heartbeat': {
        result = await runHeartbeat(state);
        summary = `Heartbeat ${result.sample?.ok ? 'OK' : 'Degraded'}`;
        break;
      }

      case 'run_leak_check': {
        result = await runLeakAndDohCheck(state);
        summary = `Exit ${result.trace.ip} (${result.trace.loc})`;
        break;
      }

      case 'configure_nord_credentials': {
        const accessToken = typeof args.accessToken === 'string' ? args.accessToken.trim() : '';
        const username = typeof args.username === 'string' ? args.username.trim() : '';
        const password = typeof args.password === 'string' ? args.password.trim() : '';
        let info;
        if (accessToken) {
          if (accessToken.length < 16 || accessToken.length > 256) {
            throw Object.assign(new Error('NordVPN Access Token must be 16–256 characters'), { code: 'INVALID_INPUT' });
          }
          info = await verifyNordToken(accessToken);
        } else if (username && password) {
          info = await saveManualServiceCredentials(username, password);
        } else {
          throw Object.assign(new Error('Provide either accessToken or both username and password'), {
            code: 'INVALID_INPUT',
          });
        }
        const latest = await getState();
        result = {
          verified: true,
          maskedUser: info.maskedUser,
          hasWireGuardKey: Boolean(info.hasWireGuardKey),
          status: sanitizeStateForAgent(latest, isKillSwitchTripped),
        };
        summary = `NordVPN credentials verified (${info.maskedUser})`;
        break;
      }

      default:
        return deny(`Unhandled tool "${toolName}"`, 'UNKNOWN_TOOL');
    }

    const durationMs = Math.max(1, Math.round(performance.now() - t0));
    await appendAgentAudit({
      clientLabel,
      transport,
      tool: toolName,
      status: 'allowed',
      durationMs,
      summary,
    });
    return { ok: true, tool: toolName, durationMs, result };
  } catch (err) {
    const durationMs = Math.max(1, Math.round(performance.now() - t0));
    const msg = err?.message || String(err);
    const code = err?.code || 'UPSTREAM_ERROR';
    await appendAgentAudit({
      clientLabel,
      transport,
      tool: toolName,
      status: 'error',
      durationMs,
      summary: msg,
    });
    return { ok: false, code, tool: toolName, durationMs, error: msg };
  }
}

// =========================================================================
// PERSISTENT WEBSOCKET BRIDGE (Zero-Build Companion / MCP / OpenAPI Link)
// =========================================================================
function pushBridgeStatusUpdate(state) {
  if (!agentWs || agentWs.readyState !== WebSocket.OPEN) return;
  try {
    agentWs.send(
      JSON.stringify({
        type: 'status_update',
        status: sanitizeStateForAgent(state, isKillSwitchTripped),
      })
    );
  } catch {
    // ignore transient socket error
  }
}

function closeAgentWs() {
  if (agentWsReconnectTimer) {
    clearTimeout(agentWsReconnectTimer);
    agentWsReconnectTimer = null;
  }
  if (agentWs) {
    try {
      agentWs.close(1000, 'Disabled or rotated');
    } catch {
      // ignore
    }
    agentWs = null;
  }
  agentWsConnected = false;
}

async function connectAgentWs() {
  const state = await getState();
  const ac = state.agentControl || {};
  if (!ac.enabled || !ac.pairingToken || !isLoopbackBridgeUrl(ac.bridgeUrl)) {
    closeAgentWs();
    return;
  }
  if (agentWs && (agentWs.readyState === WebSocket.OPEN || agentWs.readyState === WebSocket.CONNECTING)) {
    return;
  }

  try {
    const ws = new WebSocket(ac.bridgeUrl);
    agentWs = ws;

    ws.addEventListener('open', async () => {
      agentWsConnected = true;
      agentWsLastError = '';
      const latest = await getState();
      ws.send(
        JSON.stringify({
          type: 'register',
          pairingToken: latest.agentControl.pairingToken,
          extensionId: chrome.runtime.id,
          version: '4.0.0',
          tools: AGENT_TOOLS.map((t) => t.name),
          status: sanitizeStateForAgent(latest, isKillSwitchTripped),
        })
      );
    });

    ws.addEventListener('message', async (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data || '{}'));
      } catch {
        return;
      }
      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
        return;
      }
      if (msg.type === 'invoke' && msg.requestId) {
        const res = await executeAgentTool(msg.tool, msg.args || {}, {
          clientLabel: msg.clientLabel || 'MCP / Bridge Agent',
          transport: msg.transport || 'ws_bridge',
          requirePairingToken: true,
          pairingToken: msg.pairingToken,
        });
        ws.send(
          JSON.stringify({
            type: 'result',
            requestId: msg.requestId,
            ...res,
          })
        );
      }
    });

    ws.addEventListener('close', async () => {
      agentWsConnected = false;
      agentWs = null;
      const cur = await getState();
      if (cur.agentControl?.enabled) {
        agentWsReconnectTimer = setTimeout(() => connectAgentWs(), 4000);
      }
    });

    ws.addEventListener('error', () => {
      agentWsLastError = 'Local bridge offline (start companion server or open Workbench)';
    });
  } catch (err) {
    agentWsConnected = false;
    agentWsLastError = err?.message || 'Bridge connection error';
  }
}

// =========================================================================
// PERSISTENT RUST NATIVE MESSAGING PORT (Optional Pure-Rust Bridge)
// =========================================================================
function closeNativeBridge() {
  if (nativePort) {
    try {
      nativePort.disconnect();
    } catch {
      // ignore
    }
    nativePort = null;
  }
  nativePortConnected = false;
}

async function syncNativeBridge() {
  const state = await getState();
  const ac = state.agentControl || {};
  if (!ac.enabled || !ac.nativeBridgeEnabled) {
    closeNativeBridge();
    return;
  }
  if (nativePort) return;
  try {
    const port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    nativePort = port;
    nativePortConnected = true;

    port.postMessage({
      type: 'agent_register',
      pairing_token: ac.pairingToken,
      extension_id: chrome.runtime.id,
      status_json: JSON.stringify(sanitizeStateForAgent(state, isKillSwitchTripped)),
    });

    port.onMessage.addListener(async (msg) => {
      if (msg?.type === 'agent_invoke' && msg.request_id) {
        let parsedArgs = {};
        try {
          parsedArgs = msg.args_json ? JSON.parse(msg.args_json) : {};
        } catch {
          parsedArgs = {};
        }
        const res = await executeAgentTool(msg.tool, parsedArgs, {
          clientLabel: msg.client_label || 'Rust Native MCP',
          transport: 'rust_native',
          requirePairingToken: true,
          pairingToken: msg.pairing_token,
        });
        port.postMessage({
          type: 'agent_result',
          request_id: msg.request_id,
          ok: Boolean(res.ok),
          payload_json: JSON.stringify(res),
        });
      }
    });

    port.onDisconnect.addListener(() => {
      nativePort = null;
      nativePortConnected = false;
    });
  } catch {
    nativePort = null;
    nativePortConnected = false;
  }
}

async function syncAgentBridges() {
  const state = await getState();
  if (state.agentControl?.enabled) {
    await chrome.alarms.create(AGENT_KEEPALIVE_ALARM, { periodInMinutes: 1 });
    await connectAgentWs();
    await syncNativeBridge();
  } else {
    await chrome.alarms.clear(AGENT_KEEPALIVE_ALARM);
    closeAgentWs();
    closeNativeBridge();
  }
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === AGENT_KEEPALIVE_ALARM) {
    await syncAgentBridges();
  }
});

// Allow paired local Workbench/Agent pages (strictly allowlisted in manifest.json) to invoke tools with pairingToken
chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      const origin = sender?.url || '';
      if (!/^https?:\/\/(localhost|127\.0\.0\.1):(3000|3100)(\/|$)/i.test(origin)) {
        sendResponse({ ok: false, error: 'Unauthorized external origin' });
        return;
      }
      if (msg?.type === 'AGENT_TOOLS_LIST') {
        sendResponse({ ok: true, tools: AGENT_TOOLS });
        return;
      }
      if (msg?.type === 'AGENT_INVOKE') {
        const res = await executeAgentTool(msg.tool, msg.args || {}, {
          clientLabel: msg.clientLabel || 'Local Browser Bridge',
          transport: 'external_tab',
          requirePairingToken: true,
          pairingToken: msg.pairingToken,
        });
        sendResponse(res);
        return;
      }
      sendResponse({ ok: false, error: 'Unknown external message type' });
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();
  return true;
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      switch (msg.type) {
        case 'GET_STATE': {
          const state = await getState();
          sendResponse({
            ok: true,
            state: redactStateForUi(state),
            agentRuntime: {
              wsConnected: agentWsConnected,
              wsLastError: agentWsLastError,
              nativeConnected: nativePortConnected,
              extensionId: chrome.runtime.id,
              agentConsoleUrl: chrome.runtime.getURL('agent.html'),
            },
          });
          break;
        }
        case 'UPDATE_STATE': {
          const patch = { ...(msg.patch || {}) };
          if (patch.agentControl?.bridgeUrl !== undefined) {
            const candidate = String(patch.agentControl.bridgeUrl || '').trim();
            if (!isLoopbackBridgeUrl(candidate)) {
              sendResponse({
                ok: false,
                error: 'Bridge URL must be a loopback WebSocket URL (ws://127.0.0.1:<port>/api/agent/ws)',
              });
              return;
            }
          }
          const next = await saveState(patch);
          const applied = await applyProxySettings(next);
          if (patch.agentControl) {
            if (patch.agentControl.bridgeUrl !== undefined) {
              closeAgentWs();
            }
            await syncAgentBridges();
          }
          sendResponse({
            ok: true,
            state: redactStateForUi(next),
            applied,
            agentRuntime: {
              wsConnected: agentWsConnected,
              wsLastError: agentWsLastError,
              nativeConnected: nativePortConnected,
              extensionId: chrome.runtime.id,
              agentConsoleUrl: chrome.runtime.getURL('agent.html'),
            },
          });
          break;
        }
        case 'TOGGLE_CONNECT': {
          const current = await getState();
          const wantConnect = typeof msg.connected === 'boolean' ? msg.connected : !current.connected;
          const isVpn = isVpnConnectionMode(current.connectionMode);

          if (wantConnect && isVpn && current.transportMode === 'chrome_https_proxy' && !current.credentials?.username) {
            sendResponse({
              ok: false,
              error: 'Verify your NordVPN Access Token (or Service Credentials) in the Tools tab before connecting VPN.',
            });
            return;
          }

          let activeServer = current.activeServer;
          if (wantConnect && (!activeServer?.proxyHostname || msg.refreshServer)) {
            const recs = await fetchRecommendations(current.selectedCountryId);
            if (recs.length > 0) activeServer = recs[0];
          }
          const next = await saveState({
            connected: wantConnect,
            activeServer,
            tunnelHealthy: wantConnect ? true : current.tunnelHealthy,
          });
          const applied = await applyProxySettings(next);
          sendResponse({ ok: true, state: redactStateForUi(next), applied });
          break;
        }
        case 'SEARCH_SERVERS': {
          const { totalCatalog, matches } = await searchServersFast(msg.query || '', 30);
          sendResponse({ ok: true, matches, total: totalCatalog });
          break;
        }
        case 'GET_RECOMMENDATIONS': {
          const recs = await fetchRecommendations(msg.countryId);
          sendResponse({ ok: true, servers: recs });
          break;
        }
        case 'GET_COUNTRIES': {
          const countries = await fetchCountries();
          sendResponse({ ok: true, countries });
          break;
        }
        case 'SET_SITE_COUNTRY': {
          const current = await getState();
          const ruleId = msg.ruleId;
          const countryId = Number(msg.countryId || 0);
          let pickedServer = null;
          if (countryId > 0) {
            const recs = await fetchRecommendations(countryId);
            if (!recs.length) {
              throw new Error('No online proxy_ssl servers found for that country');
            }
            pickedServer = recs[0];
          }
          const nextRules = (current.focusRules || []).map((r) => {
            if (r.id !== ruleId) return r;
            if (!pickedServer) {
              return {
                ...r,
                countryId: null,
                countryCode: '',
                countryName: '',
                cityName: '',
                pinnedHostname: '',
                pinnedProxyHostname: '',
                pinnedServerCode: '',
              };
            }
            return {
              ...r,
              countryId: pickedServer.countryId,
              countryCode: pickedServer.countryCode,
              countryName: pickedServer.countryName,
              cityName: pickedServer.cityName,
              pinnedHostname: pickedServer.hostname,
              pinnedProxyHostname: pickedServer.proxyHostname,
              pinnedServerCode: pickedServer.serverCode,
            };
          });
          const next = await saveState({ focusRules: nextRules });
          const applied = await applyProxySettings(next);
          sendResponse({ ok: true, state: redactStateForUi(next), applied, server: pickedServer });
          break;
        }
        case 'VERIFY_TOKEN': {
          const info = await verifyNordToken(msg.token || '');
          sendResponse({ ok: true, info });
          break;
        }
        case 'SAVE_MANUAL_CREDS': {
          const info = await saveManualServiceCredentials(msg.username, msg.password);
          sendResponse({ ok: true, info });
          break;
        }
        case 'CLEAR_TOKEN': {
          const next = await saveState({ credentials: DEFAULT_STATE.credentials });
          sendResponse({ ok: true, state: redactStateForUi(next) });
          break;
        }
        case 'VERIFY_FOCUSED_SITE': {
          const state = await getState();
          const result = await verifyFocusedSiteLive(state, msg.domain || '');
          sendResponse({ ok: true, result });
          break;
        }
        case 'RUN_HEARTBEAT': {
          const state = await getState();
          const result = await runHeartbeat(state);
          const freshState = await getState();
          sendResponse({ ok: true, ...result, state: redactStateForUi(freshState) });
          break;
        }
        case 'GET_HEARTBEAT_HISTORY': {
          sendResponse({ ok: true, history: heartbeatHistory });
          break;
        }
        case 'PING_SERVERS': {
          const pings = await pingNordServersBatch(msg.proxyHostnames || []);
          sendResponse({ ok: true, pings });
          break;
        }
        case 'RUN_LEAK_CHECK': {
          const state = await getState();
          const report = await runLeakAndDohCheck(state);
          sendResponse({ ok: true, report });
          break;
        }
        case 'PING_RUST_HELPER': {
          const res = await pingNativeHelper({ type: 'ping' });
          sendResponse({ ok: true, helper: res });
          break;
        }
        case 'ROTATE_AGENT_TOKEN': {
          const nextToken = generatePairingToken();
          const next = await saveState({ agentControl: { pairingToken: nextToken } });
          closeAgentWs();
          await syncAgentBridges();
          sendResponse({ ok: true, state: redactStateForUi(next) });
          break;
        }
        case 'REVOKE_AGENT_ACCESS': {
          const next = await saveState({
            agentControl: { enabled: false, pairingToken: generatePairingToken() },
          });
          await syncAgentBridges();
          await appendAgentAudit({
            clientLabel: 'User',
            transport: 'popup',
            tool: 'revoke_agent_access',
            status: 'allowed',
            durationMs: 1,
            summary: 'Agent Access disabled & token rotated',
          });
          sendResponse({ ok: true, state: redactStateForUi(next) });
          break;
        }
        case 'RECONNECT_AGENT_BRIDGE': {
          closeAgentWs();
          closeNativeBridge();
          await syncAgentBridges();
          sendResponse({
            ok: true,
            agentRuntime: {
              wsConnected: agentWsConnected,
              wsLastError: agentWsLastError,
              nativeConnected: nativePortConnected,
              extensionId: chrome.runtime.id,
              agentConsoleUrl: chrome.runtime.getURL('agent.html'),
            },
          });
          break;
        }
        case 'GET_AGENT_AUDIT': {
          const log = await loadAgentAudit();
          sendResponse({
            ok: true,
            audit: log,
            tools: AGENT_TOOLS,
            agentRuntime: {
              wsConnected: agentWsConnected,
              wsLastError: agentWsLastError,
              nativeConnected: nativePortConnected,
              extensionId: chrome.runtime.id,
              agentConsoleUrl: chrome.runtime.getURL('agent.html'),
            },
          });
          break;
        }
        case 'RUN_AGENT_TOOL': {
          const res = await executeAgentTool(msg.tool, msg.args || {}, {
            clientLabel: msg.clientLabel || 'Agent Console Tab',
            transport: 'agent_console',
            bypassEnabledGate: Boolean(msg.bypassEnabledGate),
          });
          const freshState = await getState();
          const log = await loadAgentAudit();
          sendResponse({
            ...res,
            state: sanitizeStateForAgent(freshState, isKillSwitchTripped),
            audit: log,
          });
          break;
        }
        case 'RUN_AGENT_BATCH': {
          const steps = Array.isArray(msg.steps) ? msg.steps.slice(0, 12) : [msg.steps].filter(Boolean);
          const results = [];
          for (const step of steps) {
            if (!step || typeof step.tool !== 'string') {
              results.push({ ok: false, error: 'Each step requires a "tool" name' });
              continue;
            }
            const stepRes = await executeAgentTool(step.tool, step.args || {}, {
              clientLabel: msg.clientLabel || 'Agent Console Batch',
              transport: 'agent_console',
              bypassEnabledGate: Boolean(msg.bypassEnabledGate),
            });
            results.push(stepRes);
            if (!stepRes.ok && msg.stopOnError !== false) break;
          }
          const freshState = await getState();
          const log = await loadAgentAudit();
          sendResponse({
            ok: results.every((r) => r.ok),
            results,
            state: sanitizeStateForAgent(freshState, isKillSwitchTripped),
            audit: log,
          });
          break;
        }
        case 'OPEN_AGENT_TAB': {
          const url = chrome.runtime.getURL('agent.html');
          const created = await chrome.tabs.create({ url });
          sendResponse({ ok: true, url, tabId: created?.id });
          break;
        }
        default:
          sendResponse({ ok: false, error: 'Unknown action' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();
  return true;
});

chrome.runtime.onInstalled.addListener(async () => {
  await loadAgentAudit();
  const state = await getState();
  await applyProxySettings(state);
  await syncAgentBridges();
});

chrome.runtime.onStartup.addListener(async () => {
  await loadAgentAudit();
  const state = await getState();
  await applyProxySettings(state);
  await syncAgentBridges();
});

// Re-sync bridges immediately when service worker wakes
loadAgentAudit().then(() => syncAgentBridges());

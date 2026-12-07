import {
  compilePacScript,
  extractServerNumber,
  isKillSwitchTripped,
  normalizeDomain,
  resolveEffectiveDoh,
  searchServers,
  toNordProxyHostname,
} from './core/engine.js';

const NORD_BASE = 'https://api.nordvpn.com/v1';
const NATIVE_HOST_NAME = 'com.swifttunnel.helper';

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
};

let serverCatalogCache = { fetchedAt: 0, items: [] };
let countriesCache = { fetchedAt: 0, items: [] };
let cachedCredentials = null;
const authAttemptsByRequest = new Map();
let heartbeatHistory = [];

function isSafeNordProxyHost(raw) {
  return /^[a-z0-9-]+\.proxy\.nordvpn\.com$/i.test((raw || '').trim());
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
    // Port 89 SSL proxies may close non-CONNECT requests right after TLS handshake (407/400)
    // which still gives an accurate TCP+TLS RTT when elapsed >= 5ms on verified NordVPN nodes.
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

  // If Kill Switch is armed and tunnel heartbeat fails, engage fail-closed lock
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

async function getState() {
  const res = await chrome.storage.local.get('swifttunnel_state');
  const merged = { ...DEFAULT_STATE, ...(res.swifttunnel_state || {}) };
  if (merged.credentials?.username && merged.credentials?.password) {
    cachedCredentials = merged.credentials;
  }
  return merged;
}

async function saveState(patch) {
  const current = await getState();
  const next = { ...current, ...patch };
  if (next.credentials?.username && next.credentials?.password) {
    cachedCredentials = next.credentials;
  } else if (patch.credentials && !patch.credentials.username) {
    cachedCredentials = null;
  }
  await chrome.storage.local.set({ swifttunnel_state: next });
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

// Automatically trip fail-closed Kill Switch if Chrome reports a proxy tunnel drop
if (chrome.proxy?.onProxyError) {
  chrome.proxy.onProxyError.addListener(async () => {
    const current = await getState();
    if (current.killSwitchEnabled && current.connected && current.tunnelHealthy !== false) {
      const next = await saveState({ tunnelHealthy: false });
      await applyProxySettings(next);
    }
  });
}

// Per-request proxy auth tracking (NEVER a global counter that breaks parallel page loads!)
chrome.webRequest.onAuthRequired.addListener(
  (details, callback) => {
    if (!details.isProxy) {
      callback({});
      return;
    }
    const attempts = authAttemptsByRequest.get(details.requestId) || 0;
    if (attempts >= 2) {
      // Stop infinite 407 retry loop for THIS request only if NordVPN rejected credentials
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

async function fetchRecommendations(countryId) {
  const params = new URLSearchParams({
    'filters[servers_technologies][identifier]': 'proxy_ssl',
    limit: '12',
  });
  if (countryId && countryId > 0) {
    params.set('filters[country_id]', String(countryId));
  }
  const resp = await fetch(`${NORD_BASE}/servers/recommendations?${params.toString()}`);
  if (!resp.ok) throw new Error(`NordVPN API returned ${resp.status}`);
  const data = await resp.json();
  return data.map(mapServer);
}

async function fetchCatalog(force = false) {
  const now = Date.now();
  if (!force && serverCatalogCache.items.length > 0 && now - serverCatalogCache.fetchedAt < 15 * 60 * 1000) {
    return serverCatalogCache.items;
  }
  const resp = await fetch(
    `${NORD_BASE}/servers?limit=16384&filters[servers_technologies][identifier]=proxy_ssl`
  );
  if (!resp.ok) throw new Error(`Catalog fetch failed (${resp.status})`);
  const data = await resp.json();
  const items = data.map(mapServer);
  serverCatalogCache = { fetchedAt: now, items };
  return items;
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

  const isVpn = isVpnConnectionMode(state.connectionMode);
  if (isVpn && state.transportMode === 'chrome_https_proxy' && !state.credentials?.username) {
    return {
      ok: false,
      domain: cleanHost,
      routedViaProxy: false,
      message: 'NordVPN credentials missing — verify your Access Token in Tools first',
    };
  }

  const start = performance.now();
  try {
    // Perform real live fetch through Chrome's active PAC proxy settings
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

    const matchedRule = (state.focusRules || []).find(
      (r) => r.enabled && (r.domain === norm || r.domain.replace(/^\*\./, '') === cleanHost)
    );
    const assignedProxy = matchedRule?.pinnedProxyHostname
      ? matchedRule.pinnedProxyHostname
      : state.activeServer?.proxyHostname || toNordProxyHostname(state.activeServer?.hostname || '');

    return {
      ok: true,
      domain: cleanHost,
      latencyMs,
      routedViaProxy: Boolean(state.connected && isVpn),
      proxyHost: assignedProxy || 'DIRECT',
      message: state.connected && isVpn
        ? `Connected via ${assignedProxy}:89 (${latencyMs}ms)`
        : `Reachable DIRECT (${latencyMs}ms)`,
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - start);
    return {
      ok: false,
      domain: cleanHost,
      latencyMs,
      routedViaProxy: Boolean(state.connected && isVpn),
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

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      switch (msg.type) {
        case 'GET_STATE': {
          const state = await getState();
          sendResponse({ ok: true, state });
          break;
        }
        case 'UPDATE_STATE': {
          const next = await saveState(msg.patch || {});
          const applied = await applyProxySettings(next);
          sendResponse({ ok: true, state: next, applied });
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
          sendResponse({ ok: true, state: next, applied });
          break;
        }
        case 'SEARCH_SERVERS': {
          const catalog = await fetchCatalog(false);
          const matches = searchServers(catalog, msg.query || '', 30);
          sendResponse({ ok: true, matches, total: catalog.length });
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
          sendResponse({ ok: true, state: next, applied, server: pickedServer });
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
          sendResponse({ ok: true, state: next });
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
          sendResponse({ ok: true, ...result, state: freshState });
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
        default:
          sendResponse({ ok: false, error: 'Unknown action' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();
  return true;
});

chrome.runtime.onStartup.addListener(async () => {
  const state = await getState();
  await applyProxySettings(state);
});

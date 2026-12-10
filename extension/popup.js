import * as d3 from './core/d3-lite.js';
import {
  exportSecretFreeBackup,
  isKillSwitchTripped,
  isValidCustomDohUrl,
  normalizeDomain,
  parseImportPayload,
  toNordProxyHostname,
} from './core/engine.js';

let appState = null;
let agentRuntime = null;
let countriesList = [];
let countriesLoading = false;
let currentServers = [];
let serverPings = {};
let heatmapVisible = false;
let pingingServers = false;
let rmapVisible = true;

// Real-time heartbeat state inside extension popup
let heartbeatHistory = [];
let heartbeatPaused = false;
let heartbeatIntervalSec = 15;
let heartbeatTimer = null;
let heartbeatChecking = false;

const latencyInterpolator = d3.interpolateRgbBasis(['#22C55E', '#38BDF8', '#F59E0B', '#EF4444']);

function getLatencyColor(ms) {
  if (ms === null || ms === undefined) return '#6B7280';
  const t = Math.max(0, Math.min(1, ms / 500));
  return latencyInterpolator(t);
}

function sendBg(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (res) => resolve(res || { ok: false, error: 'No response' }));
  });
}

function showAlert(msg) {
  const el = document.getElementById('alert-banner');
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.classList.remove('hidden');
}

function downloadFile(filename, content, mime = 'application/json') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function ensureCountriesLoaded() {
  if (countriesList.length > 0 || countriesLoading) return;
  countriesLoading = true;
  const res = await sendBg({ type: 'GET_COUNTRIES' });
  countriesLoading = false;
  if (res.ok && Array.isArray(res.countries)) {
    countriesList = res.countries;
    renderSiteList();
  }
}

// =========================================================================
// 1. REAL-TIME TUNNEL HEALTH STATUS BAR & D3 SPARKLINE (Inside Extension)
// =========================================================================
function renderHealthUI() {
  const dot = document.getElementById('health-dot');
  const lvl = document.getElementById('health-level');
  const metrics = document.getElementById('health-metrics');
  const tlsMsEl = document.getElementById('health-tls-ms');
  const tlsHostEl = document.getElementById('health-tls-host');
  const dohMsEl = document.getElementById('health-doh-ms');
  const dohHostEl = document.getElementById('health-doh-host');
  const stabEl = document.getElementById('health-stability');

  const ksTripped = appState && isKillSwitchTripped({
    ...appState,
    defaultHostname: appState.activeServer?.hostname || '',
    defaultProxyHostname: appState.activeServer?.proxyHostname || '',
  });

  const latest = heartbeatHistory.length ? heartbeatHistory[heartbeatHistory.length - 1] : null;
  const okCount = heartbeatHistory.filter((s) => s.ok).length;
  const stability = heartbeatHistory.length ? Math.round((okCount / heartbeatHistory.length) * 100) : 100;

  let level = 'standby';
  let label = 'Standby';
  if (ksTripped) {
    level = 'offline';
    label = 'Kill Switch Locked';
  } else if (!appState?.connected) {
    level = 'standby';
    label = 'Standby';
  } else if (heartbeatChecking && !latest) {
    level = 'checking';
    label = 'Checking';
  } else if (latest) {
    const tOk = !latest.tunnel.checked || latest.tunnel.ok;
    const dOk = latest.doh.ok;
    if (!tOk && !dOk) {
      level = 'offline';
      label = 'Unreachable';
    } else if (!tOk || !dOk || (latest.tunnel.latencyMs && latest.tunnel.latencyMs > 850)) {
      level = 'degraded';
      label = 'Degraded';
    } else {
      level = 'healthy';
      label = 'Healthy';
    }
  }

  dot.className = `health-dot ${level}`;
  lvl.className = `health-level ${level}`;
  lvl.textContent = label;

  const tlsTxt = latest?.tunnel?.checked && latest.tunnel.latencyMs != null ? `${latest.tunnel.latencyMs}ms` : '—';
  const dohTxt = latest?.doh?.latencyMs != null ? `${latest.doh.latencyMs}ms` : '—';
  metrics.textContent = `TLS ${tlsTxt} · DoH ${dohTxt} ▾`;

  tlsMsEl.textContent = tlsTxt;
  tlsHostEl.textContent = latest?.tunnel?.checked
    ? latest.tunnel.ok
      ? latest.tunnel.proxyHostname
      : latest.tunnel.error || 'Probe failed'
    : 'Standby / DNS-Only';

  dohMsEl.textContent = dohTxt;
  dohHostEl.textContent = latest ? `${latest.doh.label} (${latest.doh.primary})` : 'Ready';
  stabEl.textContent = `Stability: ${stability}% (${heartbeatHistory.length}/16)`;

  drawHealthSparkline();
}

function drawHealthSparkline() {
  const svgEl = document.getElementById('health-spark-svg');
  if (!svgEl) return;
  const svg = d3.select(svgEl);
  svg.selectAll('*').remove();

  const w = 340;
  const h = 58;
  const pad = { top: 6, right: 8, bottom: 10, left: 28 };

  if (!heartbeatHistory.length) {
    svg
      .append('text')
      .attr('x', w / 2)
      .attr('y', h / 2 + 3)
      .attr('text-anchor', 'middle')
      .attr('fill', '#6B7280')
      .attr('font-size', '9.5px')
      .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .text('Click Ping Now or Connect to start heartbeat telemetry');
    return;
  }

  const maxMs = Math.max(
    100,
    ...heartbeatHistory.map((s) => s.tunnel?.latencyMs || 0),
    ...heartbeatHistory.map((s) => s.doh?.latencyMs || 0)
  );
  const x = d3.scaleLinear().domain([0, Math.max(1, heartbeatHistory.length - 1)]).range([pad.left, w - pad.right]);
  const y = d3.scaleLinear().domain([0, maxMs * 1.15]).range([h - pad.bottom, pad.top]);

  [0, Math.round(maxMs / 2), maxMs].forEach((val) => {
    svg
      .append('line')
      .attr('x1', pad.left)
      .attr('x2', w - pad.right)
      .attr('y1', y(val))
      .attr('y2', y(val))
      .attr('stroke', '#242830')
      .attr('stroke-width', 1);
    svg
      .append('text')
      .attr('x', pad.left - 4)
      .attr('y', y(val) + 3)
      .attr('text-anchor', 'end')
      .attr('fill', '#6B7280')
      .attr('font-size', '8px')
      .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .text(String(val));
  });

  const tlsLine = d3
    .line()
    .defined((d) => d.tunnel?.checked && d.tunnel.latencyMs != null)
    .x((_d, i) => x(i))
    .y((d) => y(d.tunnel.latencyMs))
    .curve(d3.curveMonotoneX);

  const dohLine = d3
    .line()
    .defined((d) => d.doh?.latencyMs != null)
    .x((_d, i) => x(i))
    .y((d) => y(d.doh.latencyMs))
    .curve(d3.curveMonotoneX);

  svg.append('path').datum(heartbeatHistory).attr('fill', 'none').attr('stroke', '#38BDF8').attr('stroke-width', 1.7).attr('d', tlsLine);
  svg
    .append('path')
    .datum(heartbeatHistory)
    .attr('fill', 'none')
    .attr('stroke', '#F59E0B')
    .attr('stroke-width', 1.4)
    .attr('stroke-dasharray', '3 2')
    .attr('d', dohLine);
}

async function triggerHeartbeat() {
  if (heartbeatChecking) return;
  heartbeatChecking = true;
  renderHealthUI();
  const r = await sendBg({ type: 'RUN_HEARTBEAT' });
  heartbeatChecking = false;
  if (r.ok) {
    if (Array.isArray(r.history)) heartbeatHistory = r.history;
    if (r.state) appState = r.state;
    render();
  } else {
    renderHealthUI();
  }
}

function scheduleHeartbeatLoop() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  if (heartbeatPaused) return;
  heartbeatTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && appState?.connected) {
      triggerHeartbeat();
    }
  }, heartbeatIntervalSec * 1000);
}

// =========================================================================
// 2. D3 SERVER LATENCY HEATMAP OVERLAY (Inside Servers Tab)
// =========================================================================
function renderHeatmap() {
  const panel = document.getElementById('heatmap-panel');
  const toggleBtn = document.getElementById('btn-toggle-heatmap');
  toggleBtn.classList.toggle('active', heatmapVisible);
  toggleBtn.textContent = heatmapVisible ? 'Hide Heatmap' : 'Latency Heatmap';
  panel.classList.toggle('hidden', !heatmapVisible);
  if (!heatmapVisible) return;

  const svgEl = document.getElementById('heatmap-svg');
  const legendEl = document.getElementById('heatmap-legend-svg');
  const hoverEl = document.getElementById('heatmap-hover');
  const fastestBtn = document.getElementById('btn-heat-fastest');

  const items = currentServers.slice(0, 18).map((srv) => {
    const ph = toNordProxyHostname(srv.hostname, srv.proxyHostname);
    const p = serverPings[ph];
    return { srv, ph, ms: p?.ok ? p.latencyMs : null, probed: Boolean(p) };
  });

  items.sort((a, b) => {
    if (a.ms != null && b.ms != null) return a.ms - b.ms;
    if (a.ms != null) return -1;
    if (b.ms != null) return 1;
    return a.srv.loadPercent - b.srv.loadPercent;
  });

  const fastest = items.find((x) => x.ms != null);
  if (fastest) {
    fastestBtn.classList.remove('hidden');
    fastestBtn.textContent = `Fastest ${fastest.ms}ms`;
    fastestBtn.onclick = () => connectToServer(fastest.srv);
  } else {
    fastestBtn.classList.add('hidden');
  }

  const cols = 3;
  const rows = Math.max(1, Math.ceil(items.length / cols));
  const width = 336;
  const gap = 5;
  const cellW = Math.floor((width - gap * (cols - 1)) / cols);
  const cellH = 42;
  const height = rows * cellH + (rows - 1) * gap;

  svgEl.setAttribute('height', String(height));
  svgEl.setAttribute('viewBox', `0 0 ${width} ${height}`);

  const svg = d3.select(svgEl);
  svg.selectAll('*').remove();

  const groups = svg
    .selectAll('g.heat-tile')
    .data(items)
    .join('g')
    .attr('class', 'heat-tile')
    .attr('transform', (_d, i) => `translate(${(i % cols) * (cellW + gap)}, ${Math.floor(i / cols) * (cellH + gap)})`)
    .style('cursor', 'pointer')
    .on('mouseenter', (_ev, d) => {
      hoverEl.textContent = `${d.srv.name} (${d.srv.cityName || d.srv.countryName}) · ${
        d.ms != null ? `${d.ms}ms` : 'probing'
      } · ${d.srv.loadPercent}% load`;
    })
    .on('mouseleave', () => {
      hoverEl.textContent = fastest
        ? `Fastest: ${fastest.srv.name} (${fastest.ms}ms) · click any tile to connect`
        : pingingServers
          ? 'Pinging NordVPN *.proxy.nordvpn.com:89 nodes...'
          : 'Click any tile to connect';
    })
    .on('click', (_ev, d) => connectToServer(d.srv));

  groups
    .append('rect')
    .attr('width', cellW)
    .attr('height', cellH)
    .attr('rx', 5)
    .attr('fill', (d) => {
      if (d.ms == null) return '#171A1F';
      const c = d3.color(getLatencyColor(d.ms));
      if (!c) return '#171A1F';
      c.opacity = 0.22;
      return c.formatRgb();
    })
    .attr('stroke', (d) =>
      d.srv.hostname === appState?.activeServer?.hostname
        ? '#F3F4F6'
        : d.ms != null
          ? getLatencyColor(d.ms)
          : '#2A2F3A'
    )
    .attr('stroke-width', (d) => (d.srv.hostname === appState?.activeServer?.hostname ? 1.8 : 1.1));

  groups
    .append('rect')
    .attr('x', 3)
    .attr('y', 5)
    .attr('width', 3)
    .attr('height', cellH - 10)
    .attr('rx', 1.5)
    .attr('fill', (d) => (d.ms != null ? getLatencyColor(d.ms) : '#4B5563'));

  groups
    .append('text')
    .attr('x', 11)
    .attr('y', 17)
    .attr('fill', '#F3F4F6')
    .attr('font-size', '10px')
    .attr('font-weight', '700')
    .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
    .text((d) => `${d.srv.countryCode} ${d.srv.serverCode}`.trim().slice(0, 12));

  groups
    .append('text')
    .attr('x', 11)
    .attr('y', 32)
    .attr('fill', (d) => (d.ms != null ? getLatencyColor(d.ms) : '#9CA3AF'))
    .attr('font-size', '9.5px')
    .attr('font-weight', '600')
    .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
    .text((d) => {
      if (d.ms != null) return `${d.ms}ms · ${d.srv.loadPercent}%`;
      return pingingServers ? 'pinging…' : d.probed ? 'timeout' : `${d.srv.loadPercent}%`;
    });

  // Render D3 gradient legend
  const leg = d3.select(legendEl);
  leg.selectAll('*').remove();
  const defs = leg.append('defs');
  const grad = defs.append('linearGradient').attr('id', 'ext-heat-grad').attr('x1', '0%').attr('x2', '100%');
  [0, 0.25, 0.5, 0.75, 1].forEach((stop) => {
    grad.append('stop').attr('offset', `${stop * 100}%`).attr('stop-color', latencyInterpolator(stop));
  });
  leg.append('rect').attr('x', 0).attr('y', 0).attr('width', 336).attr('height', 5).attr('rx', 2.5).attr('fill', 'url(#ext-heat-grad)');
  [
    { x: 0, text: '0ms (Fast)', anchor: 'start' },
    { x: 112, text: '150ms', anchor: 'middle' },
    { x: 224, text: '350ms', anchor: 'middle' },
    { x: 336, text: '500ms+', anchor: 'end' },
  ].forEach((t) => {
    leg
      .append('text')
      .attr('x', t.x)
      .attr('y', 16)
      .attr('text-anchor', t.anchor)
      .attr('fill', '#9CA3AF')
      .attr('font-size', '8.5px')
      .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .text(t.text);
  });

  hoverEl.textContent = fastest
    ? `Fastest: ${fastest.srv.name} (${fastest.ms}ms) · click any tile to connect`
    : pingingServers
      ? 'Pinging NordVPN *.proxy.nordvpn.com:89 nodes...'
      : `${items.length} nodes mapped`;
}

async function pingCurrentServers() {
  if (!currentServers.length || pingingServers) return;
  pingingServers = true;
  renderHeatmap();
  const hosts = currentServers
    .slice(0, 18)
    .map((s) => toNordProxyHostname(s.hostname, s.proxyHostname));
  const res = await sendBg({ type: 'PING_SERVERS', proxyHostnames: hosts });
  pingingServers = false;
  if (res.ok && res.pings) {
    serverPings = { ...serverPings, ...res.pings };
  }
  renderHeatmap();
  renderServers(currentServers);
}

// =========================================================================
// 3. D3 ROUTING VISUALIZATION CARD (Inside Sites Tab)
// =========================================================================
function renderRoutingMap() {
  const body = document.getElementById('rmap-body');
  const toggleBtn = document.getElementById('btn-toggle-rmap');
  toggleBtn.textContent = rmapVisible ? 'Hide' : 'Show';
  body.classList.toggle('hidden', !rmapVisible);
  if (!rmapVisible || !appState) return;

  const svgEl = document.getElementById('routing-map-svg');
  const hoverEl = document.getElementById('rmap-hover');

  const ksTripped = isKillSwitchTripped({
    ...appState,
    defaultHostname: appState.activeServer?.hostname || '',
    defaultProxyHostname: appState.activeServer?.proxyHostname || '',
  });
  const isVpn =
    appState.connected &&
    ['vpn_only', 'cf_vpn', 'google_vpn'].includes(appState.connectionMode) &&
    !ksTripped;

  const COLORS = {
    pinned: { stroke: '#22C55E', fill: '#0F2418', text: '#22C55E' },
    default_vpn: { stroke: '#38BDF8', fill: '#0F202B', text: '#38BDF8' },
    direct: { stroke: '#6B7280', fill: '#171A1F', text: '#9CA3AF' },
    blocked: { stroke: '#EF4444', fill: '#2A1215', text: '#EF4444' },
  };

  const sites = [];
  const exitMap = new Map();
  const ensureExit = (ex) => {
    if (!exitMap.has(ex.id)) exitMap.set(ex.id, ex);
    return ex.id;
  };

  if (ksTripped) {
    (appState.focusRules || [])
      .filter((r) => r.enabled)
      .slice(0, 4)
      .forEach((r) => {
        sites.push({ id: `s-${r.id}`, label: r.domain, kind: 'blocked', exitId: 'ex-ks' });
      });
    sites.push({ id: 's-other', label: 'Other Sites', kind: 'blocked', exitId: 'ex-ks' });
    ensureExit({ id: 'ex-ks', code: 'BLK', title: 'KILL SWITCH', sub: '127.0.0.1:1', kind: 'blocked' });
  } else if (appState.siteRoutingMode === 'exclude') {
    (appState.excludedDomains || []).slice(0, 4).forEach((d, idx) => {
      const exId = ensureExit({ id: 'ex-dir', code: 'DIR', title: 'Direct ISP', sub: 'Bypass', kind: 'direct' });
      sites.push({ id: `s-ex-${idx}`, label: d, kind: 'direct', exitId: exId });
    });
    const defId = ensureExit(
      isVpn
        ? {
            id: 'ex-def',
            code: appState.activeServer?.countryCode || 'VPN',
            title: appState.activeServer?.countryName || 'Primary',
            sub: appState.activeServer?.serverCode || ':89',
            kind: 'default_vpn',
          }
        : { id: 'ex-dir', code: 'DIR', title: 'Direct ISP', sub: 'Standby', kind: 'direct' }
    );
    sites.push({ id: 's-rest', label: 'Other Sites', kind: isVpn ? 'default_vpn' : 'direct', exitId: defId });
  } else {
    (appState.focusRules || [])
      .filter((r) => r.enabled)
      .slice(0, 5)
      .forEach((r) => {
        if (isVpn && (r.pinnedProxyHostname || r.pinnedHostname)) {
          const ph = toNordProxyHostname(r.pinnedHostname || '', r.pinnedProxyHostname || '');
          const exId = ensureExit({
            id: `ex-pin-${ph}`,
            code: r.countryCode || 'PIN',
            title: r.countryName || r.countryCode || 'Pinned',
            sub: r.pinnedServerCode || ph,
            kind: 'pinned',
          });
          sites.push({ id: `s-${r.id}`, label: r.domain, kind: 'pinned', exitId: exId });
        } else {
          const exId = ensureExit(
            isVpn
              ? {
                  id: 'ex-def',
                  code: appState.activeServer?.countryCode || 'VPN',
                  title: appState.activeServer?.countryName || 'Primary',
                  sub: appState.activeServer?.serverCode || ':89',
                  kind: 'default_vpn',
                }
              : { id: 'ex-dir', code: 'DIR', title: 'Direct ISP', sub: 'Standby', kind: 'direct' }
          );
          sites.push({ id: `s-${r.id}`, label: r.domain, kind: isVpn ? 'default_vpn' : 'direct', exitId: exId });
        }
      });
    if (appState.siteRoutingMode === 'focus_only') {
      const dirId = ensureExit({ id: 'ex-dir', code: 'DIR', title: 'Direct ISP', sub: 'Bypass', kind: 'direct' });
      sites.push({ id: 's-other', label: 'Other Sites', kind: 'direct', exitId: dirId });
    }
  }

  const exits = Array.from(exitMap.values());
  const width = 336;
  const maxRows = Math.max(sites.length, exits.length, 2);
  const cardH = 26;
  const height = Math.max(115, maxRows * 34 + 20);
  svgEl.setAttribute('height', String(height));
  svgEl.setAttribute('viewBox', `0 0 ${width} ${height}`);

  const svg = d3.select(svgEl);
  svg.selectAll('*').remove();

  const col1 = { x: 4, w: 62 };
  const col2 = { x: 100, w: 108 };
  const col3 = { x: 234, w: 98 };
  const innerH = height - 16;

  const distY = (n) => {
    if (n <= 1) return [8 + innerH / 2 - cardH / 2];
    const step = (innerH - cardH) / (n - 1);
    return Array.from({ length: n }, (_, i) => 8 + i * step);
  };

  const sYs = distY(sites.length);
  const eYs = distY(exits.length);
  const posSites = sites.map((s, i) => ({ ...s, x: col2.x, y: sYs[i], w: col2.w, h: cardH }));
  const posExits = exits.map((e, i) => ({ ...e, x: col3.x, y: eYs[i], w: col3.w, h: cardH + 2 }));
  const exitById = new Map(posExits.map((e) => [e.id, e]));
  const srcY = 8 + innerH / 2 - 18;

  const linkGen = d3.linkHorizontal().x((d) => d[0]).y((d) => d[1]);

  const leftLinks = posSites.map((s) => ({
    siteId: s.id,
    exitId: s.exitId,
    kind: s.kind,
    source: [col1.x + col1.w, srcY + 18],
    target: [s.x, s.y + s.h / 2],
  }));
  const rightLinks = posSites
    .map((s) => {
      const ex = exitById.get(s.exitId);
      if (!ex) return null;
      return {
        siteId: s.id,
        exitId: s.exitId,
        kind: s.kind,
        source: [s.x + s.w, s.y + s.h / 2],
        target: [ex.x, ex.y + ex.h / 2],
      };
    })
    .filter(Boolean);

  const layer = svg.append('g').attr('fill', 'none');
  const lPaths = layer
    .selectAll('path.l')
    .data(leftLinks)
    .join('path')
    .attr('d', (d) => linkGen(d))
    .attr('stroke', (d) => COLORS[d.kind].stroke)
    .attr('stroke-width', 1.5)
    .attr('stroke-dasharray', (d) => (d.kind === 'direct' ? '3 3' : ''))
    .attr('stroke-opacity', 0.5);

  const rPaths = layer
    .selectAll('path.r')
    .data(rightLinks)
    .join('path')
    .attr('d', (d) => linkGen(d))
    .attr('stroke', (d) => COLORS[d.kind].stroke)
    .attr('stroke-width', 1.8)
    .attr('stroke-dasharray', (d) => (d.kind === 'direct' ? '3 3' : ''))
    .attr('stroke-opacity', 0.6);

  // Source node
  const srcG = svg.append('g').attr('transform', `translate(${col1.x}, ${srcY})`);
  srcG
    .append('rect')
    .attr('width', col1.w)
    .attr('height', 36)
    .attr('rx', 5)
    .attr('fill', '#0B0C0E')
    .attr('stroke', ksTripped ? '#EF4444' : '#38BDF8');
  srcG
    .append('text')
    .attr('x', col1.w / 2)
    .attr('y', 16)
    .attr('text-anchor', 'middle')
    .attr('fill', '#F3F4F6')
    .attr('font-size', '9.5px')
    .attr('font-weight', '700')
    .text('Chrome');
  srcG
    .append('text')
    .attr('x', col1.w / 2)
    .attr('y', 29)
    .attr('text-anchor', 'middle')
    .attr('fill', ksTripped ? '#EF4444' : '#38BDF8')
    .attr('font-size', '8.5px')
    .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
    .text(ksTripped ? 'LOCKED' : 'PAC');

  const highlight = (filter) => {
    if (!filter) {
      lPaths.attr('stroke-opacity', 0.5).attr('stroke-width', 1.5);
      rPaths.attr('stroke-opacity', 0.6).attr('stroke-width', 1.8);
      sNodes.attr('opacity', 1);
      eNodes.attr('opacity', 1);
      hoverEl.textContent = 'Hover any site or country node to trace its route.';
      return;
    }
    const match = (d) => (filter.siteId && d.siteId === filter.siteId) || (filter.exitId && d.exitId === filter.exitId);
    lPaths.attr('stroke-opacity', (d) => (match(d) ? 1 : 0.14)).attr('stroke-width', (d) => (match(d) ? 2.4 : 1.1));
    rPaths.attr('stroke-opacity', (d) => (match(d) ? 1 : 0.14)).attr('stroke-width', (d) => (match(d) ? 2.6 : 1.1));
    sNodes.attr('opacity', (d) => ((filter.siteId && d.id === filter.siteId) || (filter.exitId && d.exitId === filter.exitId) ? 1 : 0.3));
    eNodes.attr('opacity', (d) => {
      if (filter.exitId) return d.id === filter.exitId ? 1 : 0.3;
      const st = posSites.find((s) => s.id === filter.siteId);
      return st?.exitId === d.id ? 1 : 0.3;
    });
  };

  const sNodes = svg
    .append('g')
    .selectAll('g.sn')
    .data(posSites)
    .join('g')
    .attr('transform', (d) => `translate(${d.x}, ${d.y})`)
    .style('cursor', 'pointer')
    .on('mouseenter', (_e, d) => {
      highlight({ siteId: d.id });
      const ex = exitById.get(d.exitId);
      hoverEl.textContent = `${d.label} → ${ex?.title || 'Direct'} (${ex?.sub || ''})`;
    })
    .on('mouseleave', () => highlight(null));

  sNodes
    .append('rect')
    .attr('width', (d) => d.w)
    .attr('height', (d) => d.h)
    .attr('rx', 4)
    .attr('fill', (d) => COLORS[d.kind].fill)
    .attr('stroke', (d) => COLORS[d.kind].stroke);

  sNodes
    .append('text')
    .attr('x', 7)
    .attr('y', 16)
    .attr('fill', '#F3F4F6')
    .attr('font-size', '9.5px')
    .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
    .text((d) => (d.label.length > 15 ? `${d.label.slice(0, 14)}…` : d.label));

  const eNodes = svg
    .append('g')
    .selectAll('g.en')
    .data(posExits)
    .join('g')
    .attr('transform', (d) => `translate(${d.x}, ${d.y})`)
    .style('cursor', 'pointer')
    .on('mouseenter', (_e, d) => {
      highlight({ exitId: d.id });
      hoverEl.textContent = `Exit: ${d.title} (${d.code} · ${d.sub})`;
    })
    .on('mouseleave', () => highlight(null));

  eNodes
    .append('rect')
    .attr('width', (d) => d.w)
    .attr('height', (d) => d.h)
    .attr('rx', 4)
    .attr('fill', (d) => COLORS[d.kind].fill)
    .attr('stroke', (d) => COLORS[d.kind].stroke);

  eNodes
    .append('text')
    .attr('x', 7)
    .attr('y', 17)
    .attr('fill', (d) => COLORS[d.kind].text)
    .attr('font-size', '9.5px')
    .attr('font-weight', '700')
    .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
    .text((d) => `${d.code} ${d.title}`.slice(0, 14));
}

// =========================================================================
// MAIN POPUP RENDER & ACTIONS
// =========================================================================
async function connectToServer(srv) {
  showAlert('');
  const wantVpn = ['vpn_only', 'cf_vpn', 'google_vpn'].includes(appState.connectionMode);
  if (wantVpn && !appState.credentials?.verified) {
    showAlert('Verify your NordVPN Token or Service Credentials in Tools first.');
    switchTab('tools');
    return;
  }
  const res = await sendBg({
    type: 'UPDATE_STATE',
    patch: {
      activeServer: srv,
      selectedCountryId: srv.countryId,
      connected: true,
      tunnelHealthy: true,
    },
  });
  if (res.ok) {
    appState = res.state;
    heatmapVisible = false;
    render();
    switchTab('tunnel');
    triggerHeartbeat();
  }
}

function render() {
  if (!appState) return;
  const statusEl = document.getElementById('status-label');
  const powerBtn = document.getElementById('btn-power');
  const srvTitle = document.getElementById('active-server-title');
  const srvSub = document.getElementById('active-server-sub');
  const focusSummary = document.getElementById('tunnel-focus-summary');

  const killSwitchTripped = isKillSwitchTripped({
    ...appState,
    defaultHostname: appState.activeServer?.hostname || '',
    defaultProxyHostname: appState.activeServer?.proxyHostname || '',
  });

  statusEl.textContent = killSwitchTripped
    ? 'Kill Switch Locked'
    : appState.connected
      ? 'Protected'
      : 'Standby';
  statusEl.classList.toggle('connected', appState.connected && !killSwitchTripped);
  statusEl.classList.toggle('locked', killSwitchTripped);

  powerBtn.textContent = appState.connected ? 'Disconnect' : 'Connect';
  powerBtn.classList.toggle('connected', appState.connected && !killSwitchTripped);
  powerBtn.classList.toggle('locked', killSwitchTripped);

  srvTitle.textContent = appState.activeServer?.name || 'Auto Recommended Node';
  const proxyLabel = appState.activeServer?.proxyHostname
    ? `${appState.activeServer.proxyHostname}:89`
    : 'Proxy SSL :89';
  srvSub.textContent = `${appState.activeServer?.cityName || appState.activeServer?.countryName || 'Global'} · ${proxyLabel}`;

  const modeNames = { focus_only: 'Focus Only', exclude: 'Exclude List', all_traffic: 'All Websites' };
  const ruleCount =
    appState.siteRoutingMode === 'exclude'
      ? (appState.excludedDomains || []).length
      : (appState.focusRules || []).filter((r) => r.enabled).length;
  const ksLabel = killSwitchTripped ? 'Kill Switch LOCKED' : appState.killSwitchEnabled ? 'Kill Switch Armed' : 'Kill Switch Off';
  focusSummary.textContent = `${modeNames[appState.siteRoutingMode] || 'Focus Only'} · ${ruleCount} site(s) · ${ksLabel}`;

  document.querySelectorAll('#mode-selector .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === appState.connectionMode);
  });
  document.querySelectorAll('#dns-selector .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.dns === appState.dnsPreset);
  });
  document.querySelectorAll('#site-mode-selector .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.sitemode === appState.siteRoutingMode);
  });

  document.getElementById('chk-killswitch').checked = Boolean(appState.killSwitchEnabled);
  document.getElementById('chk-webrtc').checked = Boolean(appState.webRtcLeakShield);
  document.getElementById('chk-lan').checked = Boolean(appState.lanBypassEnabled);
  document.getElementById('custom-doh').value = appState.customDohUrl || '';
  document.getElementById('token-status').textContent = appState.credentials?.verified
    ? `Verified (${appState.credentials.maskedUser}) · Proxy SSL Ready`
    : 'Not verified — add NordVPN Token or Service Credentials below';

  // Agent Control card
  const ac = appState.agentControl || {};
  document.getElementById('chk-agent-enabled').checked = Boolean(ac.enabled);
  document.getElementById('chk-agent-native').checked = Boolean(ac.nativeBridgeEnabled);
  document.getElementById('agent-token-display').value = ac.enabled ? ac.pairingToken || '' : '';
  const bridgeUrlEl = document.getElementById('agent-bridge-url');
  if (bridgeUrlEl && document.activeElement !== bridgeUrlEl) {
    bridgeUrlEl.value = ac.bridgeUrl || 'ws://127.0.0.1:3000/api/agent/ws';
  }
  document.querySelectorAll('#agent-tier-selector .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tier === (ac.permissionTier || 'standard'));
  });
  const pill = document.getElementById('agent-bridge-pill');
  if (!ac.enabled) {
    pill.textContent = 'Disabled';
    pill.style.color = '#9CA3AF';
  } else if (agentRuntime?.wsConnected || agentRuntime?.nativeConnected) {
    pill.textContent = agentRuntime.wsConnected && agentRuntime.nativeConnected
      ? 'Paired (WS + Rust)'
      : agentRuntime.wsConnected
        ? 'Paired (Local Bridge)'
        : 'Paired (Rust Native)';
    pill.style.color = '#22C55E';
  } else {
    pill.textContent = 'Armed (Local Tab Ready)';
    pill.style.color = '#38BDF8';
  }

  renderHealthUI();
  renderSiteList();
  renderRoutingMap();
  if (heatmapVisible) renderHeatmap();
}

async function runSiteVerify(domain, outputEl) {
  outputEl.classList.remove('hidden', 'ok', 'err');
  outputEl.textContent = `Testing live connection to ${domain}...`;
  const r = await sendBg({ type: 'VERIFY_FOCUSED_SITE', domain });
  if (r.ok && r.result) {
    outputEl.classList.add(r.result.ok ? 'ok' : 'err');
    outputEl.textContent = `${r.result.domain}: ${r.result.message}`;
  } else {
    outputEl.classList.add('err');
    outputEl.textContent = r.error || 'Verification failed';
  }
}

function renderSiteList() {
  const listEl = document.getElementById('site-list');
  const siteVerifyBox = document.getElementById('site-verify-box');
  listEl.innerHTML = '';

  if (appState.siteRoutingMode === 'exclude') {
    const domains = appState.excludedDomains || [];
    if (domains.length === 0) {
      listEl.innerHTML = '<div class="hint-line">No excluded websites yet.</div>';
      return;
    }
    domains.forEach((dom) => {
      const row = document.createElement('div');
      row.className = 'list-item';
      row.innerHTML = `<div class="item-main"><div class="item-title"></div><div class="item-sub">Always DIRECT</div></div>`;
      row.querySelector('.item-title').textContent = dom;
      const del = document.createElement('button');
      del.className = 'btn-ghost';
      del.textContent = 'Remove';
      del.onclick = async () => {
        const next = domains.filter((d) => d !== dom);
        const res = await sendBg({ type: 'UPDATE_STATE', patch: { excludedDomains: next } });
        if (res.ok) {
          appState = res.state;
          render();
        }
      };
      row.appendChild(del);
      listEl.appendChild(row);
    });
    return;
  }

  const rules = appState.focusRules || [];
  if (rules.length === 0) {
    listEl.innerHTML = '<div class="hint-line">Add websites to focus VPN strictly on them.</div>';
    return;
  }

  rules.forEach((rule) => {
    const card = document.createElement('div');
    card.className = 'site-card';

    const routeLabel =
      rule.pinnedProxyHostname || rule.pinnedHostname
        ? `${rule.countryName || rule.countryCode} ${rule.pinnedServerCode || ''} (${rule.pinnedProxyHostname || rule.pinnedHostname})`
        : 'Default Tunnel';

    const top = document.createElement('div');
    top.className = 'site-card-top';
    top.innerHTML = `<div class="item-main"><div class="item-title"></div><div class="item-sub"></div></div><div class="item-actions"></div>`;
    top.querySelector('.item-title').textContent = rule.domain;
    top.querySelector('.item-sub').textContent = `${rule.enabled ? 'Active' : 'Paused'} · ${routeLabel}`;

    const actions = top.querySelector('.item-actions');
    const testBtn = document.createElement('button');
    testBtn.className = 'btn-secondary';
    testBtn.textContent = 'Test';
    testBtn.onclick = () => runSiteVerify(rule.domain, siteVerifyBox);

    const del = document.createElement('button');
    del.className = 'btn-ghost';
    del.textContent = 'Del';
    del.onclick = async () => {
      const next = rules.filter((r) => r.id !== rule.id);
      const res = await sendBg({ type: 'UPDATE_STATE', patch: { focusRules: next } });
      if (res.ok) {
        appState = res.state;
        render();
      }
    };
    actions.appendChild(testBtn);
    actions.appendChild(del);

    const bottom = document.createElement('div');
    bottom.className = 'site-card-bottom';
    const sel = document.createElement('select');
    sel.className = 'site-select';

    const defOpt = document.createElement('option');
    defOpt.value = '';
    defOpt.textContent = 'Location: Default Tunnel';
    sel.appendChild(defOpt);

    if (countriesList.length === 0 && rule.countryId) {
      const curOpt = document.createElement('option');
      curOpt.value = String(rule.countryId);
      curOpt.textContent = `${rule.countryName || rule.countryCode} ${rule.pinnedServerCode || ''}`;
      sel.appendChild(curOpt);
    }

    countriesList.forEach((c) => {
      const opt = document.createElement('option');
      opt.value = String(c.id);
      opt.textContent = `${c.name} (${c.code})`;
      sel.appendChild(opt);
    });

    sel.value = rule.countryId ? String(rule.countryId) : '';
    sel.onchange = async () => {
      const val = sel.value ? Number(sel.value) : 0;
      top.querySelector('.item-sub').textContent = val ? 'Assigning fastest NordVPN node...' : 'Switching to Default Tunnel...';
      sel.disabled = true;
      const res = await sendBg({ type: 'SET_SITE_COUNTRY', ruleId: rule.id, countryId: val });
      sel.disabled = false;
      if (res.ok) {
        appState = res.state;
        render();
      } else {
        showAlert(res.error || 'Could not assign country node');
        render();
      }
    };

    bottom.appendChild(sel);
    card.appendChild(top);
    card.appendChild(bottom);
    listEl.appendChild(card);
  });
}

function renderServers(servers) {
  currentServers = servers || [];
  const listEl = document.getElementById('server-list');
  listEl.innerHTML = '';
  if (!currentServers.length) {
    listEl.innerHTML = '<div class="hint-line">No matching NordVPN servers found.</div>';
    return;
  }
  currentServers.forEach((srv) => {
    const ph = toNordProxyHostname(srv.hostname, srv.proxyHostname);
    const ping = serverPings[ph];
    const row = document.createElement('div');
    row.className = 'list-item';
    row.innerHTML = `<div class="item-main"><div class="item-title-row"><span class="item-title"></span><span class="ping-tag"></span></div><div class="item-sub"></div></div>`;
    row.querySelector('.item-title').textContent = srv.name;
    const tag = row.querySelector('.ping-tag');
    if (ping) {
      tag.textContent = ping.ok && ping.latencyMs != null ? `${ping.latencyMs}ms` : 'timeout';
      tag.style.color = getLatencyColor(ping.ok ? ping.latencyMs : null);
    }
    row.querySelector('.item-sub').textContent = `${srv.cityName || srv.countryName} · ${srv.loadPercent}% · ${ph}`;
    const btn = document.createElement('button');
    btn.className = 'btn-secondary';
    btn.textContent = appState?.activeServer?.hostname === srv.hostname && appState?.connected ? 'Active' : 'Connect';
    btn.onclick = () => connectToServer(srv);
    row.appendChild(btn);
    listEl.appendChild(row);
  });
}

function switchTab(tabId) {
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabId}`));
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabId));
}

async function init() {
  const [res, histRes] = await Promise.all([
    sendBg({ type: 'GET_STATE' }),
    sendBg({ type: 'GET_HEARTBEAT_HISTORY' }),
  ]);
  if (histRes.ok && Array.isArray(histRes.history)) {
    heartbeatHistory = histRes.history;
  }
  if (res.ok) {
    appState = res.state;
    agentRuntime = res.agentRuntime || null;
    render();
    if (appState.connected) {
      triggerHeartbeat();
    }
    scheduleHeartbeatLoop();
  }

  // Health bar toggle & controls
  document.getElementById('btn-health-toggle').addEventListener('click', () => {
    document.getElementById('health-drawer').classList.toggle('hidden');
    drawHealthSparkline();
  });
  document.getElementById('btn-hb-ping').addEventListener('click', () => triggerHeartbeat());
  document.getElementById('btn-hb-pause').addEventListener('click', (e) => {
    heartbeatPaused = !heartbeatPaused;
    e.currentTarget.textContent = heartbeatPaused ? 'Resume' : 'Pause';
    scheduleHeartbeatLoop();
  });
  document.querySelectorAll('[data-hb-sec]').forEach((btn) => {
    btn.addEventListener('click', () => {
      heartbeatIntervalSec = Number(btn.dataset.hbSec) === 30 ? 30 : 15;
      document.querySelectorAll('[data-hb-sec]').forEach((b) => b.classList.toggle('active', b === btn));
      scheduleHeartbeatLoop();
    });
  });

  // Tab navigation
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      showAlert('');
      switchTab(btn.dataset.tab);
      if (btn.dataset.tab === 'servers' && currentServers.length === 0) {
        const recs = await sendBg({ type: 'GET_RECOMMENDATIONS' });
        if (recs.ok) renderServers(recs.servers);
      }
      if (btn.dataset.tab === 'sites') {
        ensureCountriesLoaded();
        renderRoutingMap();
      }
    });
  });

  // Heatmap overlay controls
  document.getElementById('btn-toggle-heatmap').addEventListener('click', async () => {
    heatmapVisible = !heatmapVisible;
    renderHeatmap();
    if (heatmapVisible && currentServers.length > 0) {
      await pingCurrentServers();
    }
  });
  document.getElementById('btn-heat-refresh').addEventListener('click', () => pingCurrentServers());
  document.getElementById('btn-heat-close').addEventListener('click', () => {
    heatmapVisible = false;
    renderHeatmap();
  });

  // Routing visualization toggle
  document.getElementById('btn-toggle-rmap').addEventListener('click', () => {
    rmapVisible = !rmapVisible;
    renderRoutingMap();
  });

  document.getElementById('btn-power').addEventListener('click', async () => {
    showAlert('');
    const r = await sendBg({ type: 'TOGGLE_CONNECT' });
    if (r.ok) {
      appState = r.state;
      render();
      if (appState.connected) triggerHeartbeat();
    } else {
      showAlert(r.error || 'Could not connect');
      if ((r.error || '').toLowerCase().includes('token')) {
        switchTab('tools');
      }
    }
  });

  document.getElementById('btn-verify-active-site').addEventListener('click', async () => {
    const out = document.getElementById('tunnel-verify-out');
    const firstSite = (appState.focusRules || []).find((r) => r.enabled)?.domain || 'ipinfo.io';
    await runSiteVerify(firstSite, out);
  });

  document.getElementById('btn-hop').addEventListener('click', async () => {
    const recs = await sendBg({ type: 'GET_RECOMMENDATIONS', countryId: appState.selectedCountryId });
    if (recs.ok && recs.servers.length) {
      const alt = recs.servers.find((s) => s.hostname !== appState.activeServer?.hostname) || recs.servers[0];
      const u = await sendBg({ type: 'UPDATE_STATE', patch: { activeServer: alt, tunnelHealthy: true } });
      if (u.ok) {
        appState = u.state;
        render();
        if (appState.connected) triggerHeartbeat();
      }
    }
  });

  document.querySelectorAll('#mode-selector .seg-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const r = await sendBg({ type: 'UPDATE_STATE', patch: { connectionMode: btn.dataset.mode } });
      if (r.ok) {
        appState = r.state;
        render();
      }
    });
  });

  document.querySelectorAll('#dns-selector .seg-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const r = await sendBg({ type: 'UPDATE_STATE', patch: { dnsPreset: btn.dataset.dns } });
      if (r.ok) {
        appState = r.state;
        render();
      }
    });
  });

  document.querySelectorAll('#site-mode-selector .seg-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const r = await sendBg({ type: 'UPDATE_STATE', patch: { siteRoutingMode: btn.dataset.sitemode } });
      if (r.ok) {
        appState = r.state;
        render();
      }
    });
  });

  const runSearch = async () => {
    const q = document.getElementById('server-search').value.trim();
    document.getElementById('server-count').textContent = 'Searching NordVPN directory...';
    const r = await sendBg({ type: 'SEARCH_SERVERS', query: q });
    if (r.ok) {
      document.getElementById('server-count').textContent = `${r.matches.length} matches of ${r.total} nodes`;
      renderServers(r.matches);
      if (heatmapVisible) {
        await pingCurrentServers();
      }
    }
  };
  document.getElementById('btn-search-go').addEventListener('click', runSearch);
  document.getElementById('server-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') runSearch();
  });

  const addDomain = async (raw) => {
    const norm = normalizeDomain(raw);
    if (!norm) return;
    if (appState.siteRoutingMode === 'exclude') {
      const next = [...new Set([...(appState.excludedDomains || []), norm])];
      const r = await sendBg({ type: 'UPDATE_STATE', patch: { excludedDomains: next } });
      if (r.ok) {
        appState = r.state;
        render();
      }
    } else {
      const exists = (appState.focusRules || []).some((x) => x.domain === norm);
      if (exists) return;
      const next = [
        ...(appState.focusRules || []),
        {
          id: `site-${Date.now()}`,
          domain: norm,
          enabled: true,
          countryId: null,
          countryCode: '',
          countryName: '',
          cityName: '',
          pinnedHostname: '',
          pinnedProxyHostname: '',
          pinnedServerCode: '',
        },
      ];
      const r = await sendBg({ type: 'UPDATE_STATE', patch: { focusRules: next } });
      if (r.ok) {
        appState = r.state;
        render();
      }
    }
  };

  document.getElementById('btn-add-site').addEventListener('click', async () => {
    const inp = document.getElementById('site-input');
    await addDomain(inp.value);
    inp.value = '';
  });

  document.getElementById('btn-focus-current').addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url) {
      await addDomain(tab.url);
    }
  });

  document.getElementById('btn-export-sites').addEventListener('click', () => {
    const list =
      appState.siteRoutingMode === 'exclude'
        ? appState.excludedDomains || []
        : (appState.focusRules || []).map((r) => r.domain);
    downloadFile('swifttunnel-websites.txt', list.join('\n') + '\n', 'text/plain');
  });

  document.getElementById('btn-import-sites').addEventListener('click', () => {
    document.getElementById('file-import-sites').click();
  });

  document.getElementById('file-import-sites').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const parsed = parseImportPayload(text);
    if (parsed.kind === 'domains') {
      for (const d of parsed.domains) await addDomain(d);
    } else if (parsed.focusRules) {
      const r = await sendBg({ type: 'UPDATE_STATE', patch: { focusRules: parsed.focusRules } });
      if (r.ok) {
        appState = r.state;
        render();
      }
    }
  });

  document.getElementById('btn-verify-token').addEventListener('click', async () => {
    const token = document.getElementById('nord-token').value.trim();
    if (!token) return;
    showAlert('');
    document.getElementById('token-status').textContent = 'Verifying with NordVPN API...';
    const r = await sendBg({ type: 'VERIFY_TOKEN', token });
    if (r.ok) {
      document.getElementById('nord-token').value = '';
      const s = await sendBg({ type: 'GET_STATE' });
      if (s.ok) {
        appState = s.state;
        render();
      }
    } else {
      document.getElementById('token-status').textContent = r.error || 'Verification failed';
    }
  });

  document.getElementById('btn-save-manual').addEventListener('click', async () => {
    const u = document.getElementById('manual-user').value.trim();
    const p = document.getElementById('manual-pass').value.trim();
    if (!u || !p) return;
    const r = await sendBg({ type: 'SAVE_MANUAL_CREDS', username: u, password: p });
    if (r.ok) {
      document.getElementById('manual-user').value = '';
      document.getElementById('manual-pass').value = '';
      const s = await sendBg({ type: 'GET_STATE' });
      if (s.ok) {
        appState = s.state;
        render();
      }
    } else {
      showAlert(r.error || 'Could not save credentials');
    }
  });

  document.getElementById('btn-save-doh').addEventListener('click', async () => {
    const val = document.getElementById('custom-doh').value.trim();
    if (val && !isValidCustomDohUrl(val)) return;
    const r = await sendBg({
      type: 'UPDATE_STATE',
      patch: { customDohUrl: val, dnsPreset: val ? 'custom' : 'mode_default' },
    });
    if (r.ok) {
      appState = r.state;
      render();
    }
  });

  document.getElementById('chk-killswitch').addEventListener('change', async (e) => {
    const r = await sendBg({
      type: 'UPDATE_STATE',
      patch: { killSwitchEnabled: e.target.checked, tunnelHealthy: true },
    });
    if (r.ok) {
      appState = r.state;
      render();
    }
  });

  document.getElementById('chk-webrtc').addEventListener('change', async (e) => {
    const r = await sendBg({ type: 'UPDATE_STATE', patch: { webRtcLeakShield: e.target.checked } });
    if (r.ok) appState = r.state;
  });

  document.getElementById('chk-lan').addEventListener('change', async (e) => {
    const r = await sendBg({ type: 'UPDATE_STATE', patch: { lanBypassEnabled: e.target.checked } });
    if (r.ok) appState = r.state;
  });

  // Agent Control handlers
  document.getElementById('chk-agent-enabled').addEventListener('change', async (e) => {
    const r = await sendBg({
      type: 'UPDATE_STATE',
      patch: { agentControl: { enabled: e.target.checked } },
    });
    if (r.ok) {
      appState = r.state;
      agentRuntime = r.agentRuntime || null;
      render();
    }
  });

  document.getElementById('chk-agent-native').addEventListener('change', async (e) => {
    const r = await sendBg({
      type: 'UPDATE_STATE',
      patch: { agentControl: { nativeBridgeEnabled: e.target.checked } },
    });
    if (r.ok) {
      appState = r.state;
      agentRuntime = r.agentRuntime || null;
      render();
    }
  });

  document.querySelectorAll('#agent-tier-selector .seg-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const r = await sendBg({
        type: 'UPDATE_STATE',
        patch: { agentControl: { permissionTier: btn.dataset.tier } },
      });
      if (r.ok) {
        appState = r.state;
        agentRuntime = r.agentRuntime || null;
        render();
      }
    });
  });

  document.getElementById('btn-copy-agent-token').addEventListener('click', async (e) => {
    const tok = appState?.agentControl?.pairingToken || '';
    if (!tok) return;
    await navigator.clipboard.writeText(tok);
    const btn = e.currentTarget;
    btn.textContent = 'Copied';
    setTimeout(() => {
      btn.textContent = 'Copy';
    }, 1200);
  });

  document.getElementById('btn-rotate-agent-token').addEventListener('click', async () => {
    const r = await sendBg({ type: 'ROTATE_AGENT_TOKEN' });
    if (r.ok) {
      appState = r.state;
      render();
    }
  });

  document.getElementById('btn-save-bridge-url').addEventListener('click', async () => {
    const bridgeUrl = document.getElementById('agent-bridge-url').value.trim();
    const r = await sendBg({
      type: 'UPDATE_STATE',
      patch: { agentControl: { bridgeUrl } },
    });
    if (r.ok) {
      appState = r.state;
      agentRuntime = r.agentRuntime || null;
      showToast('Loopback bridge URL saved');
      render();
    } else {
      showToast(r.error || 'Invalid loopback WebSocket URL');
    }
  });

  document.getElementById('btn-revoke-agent').addEventListener('click', async () => {
    const r = await sendBg({ type: 'REVOKE_AGENT_ACCESS' });
    if (r.ok) {
      appState = r.state;
      agentRuntime = null;
      render();
    }
  });

  document.getElementById('btn-open-agent-tab').addEventListener('click', async () => {
    await sendBg({ type: 'OPEN_AGENT_TAB' });
  });

  document.getElementById('btn-leak-check').addEventListener('click', async () => {
    const out = document.getElementById('leak-output');
    out.textContent = 'Running 1.1.1.1 trace & DoH probe...';
    const r = await sendBg({ type: 'RUN_LEAK_CHECK' });
    if (r.ok) {
      const { trace, doh } = r.report;
      out.textContent = `Exit IP: ${trace.ip} (${trace.loc} / POP ${trace.colo})\nMatches Node IP: ${
        trace.matchesServerIp ? 'YES' : 'Direct / Different'
      }\nTLS: ${trace.tls}\nDoH: ${doh.label} (${doh.primary}) · ${doh.ok ? `OK ${doh.latencyMs}ms` : 'Failed'}`;
    } else {
      out.textContent = `Error: ${r.error}`;
    }
  });

  document.getElementById('btn-export-backup').addEventListener('click', () => {
    downloadFile('swifttunnel-browser-backup.json', exportSecretFreeBackup(appState));
  });

  document.getElementById('btn-import-backup').addEventListener('click', () => {
    document.getElementById('file-import-backup').click();
  });

  document.getElementById('file-import-backup').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const parsed = parseImportPayload(text);
    if (parsed.kind === 'config') {
      const patch = {};
      Object.entries(parsed).forEach(([k, v]) => {
        if (k !== 'kind' && v !== undefined && v !== null) patch[k] = v;
      });
      const r = await sendBg({ type: 'UPDATE_STATE', patch });
      if (r.ok) {
        appState = r.state;
        render();
      }
    }
  });
}

init();

import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import net from 'net';
import path from 'path';
import tls from 'tls';
import dns from 'dns/promises';
import JSZip from 'jszip';
import { WebSocketServer, WebSocket } from 'ws';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { AGENT_TOOLS, AGENT_TOOL_NAMES, buildOpenApiSpec } from './src/lib/agentSchema';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const NORD_BASE = 'https://api.nordvpn.com/v1';
const TRACE_URL = 'https://1.1.1.1/cdn-cgi/trace';
const PORT = Number(process.env.PORT) || 3000;

interface CachedEntry<T> {
  fetchedAt: number;
  data: T;
}

const countriesCache: { entry: CachedEntry<unknown[]> | null } = { entry: null };
const catalogCache: Record<string, CachedEntry<unknown[]>> = {};

const COUNTRIES_TTL_MS = 30 * 60 * 1000;
const CATALOG_TTL_MS = 15 * 60 * 1000;

const ALLOWLISTED_DOH_PRESETS: Record<string, { label: string; primary: string; dohUrl: string }> = {
  cloudflare: {
    label: 'Cloudflare 1.1.1.1',
    primary: '1.1.1.1',
    dohUrl: 'https://cloudflare-dns.com/dns-query',
  },
  mode_default: {
    label: 'Cloudflare 1.1.1.1',
    primary: '1.1.1.1',
    dohUrl: 'https://cloudflare-dns.com/dns-query',
  },
  google: {
    label: 'Google 8.8.8.8',
    primary: '8.8.8.8',
    dohUrl: 'https://dns.google/resolve',
  },
  adguard: {
    label: 'AdGuard Ad-Block',
    primary: '94.140.14.14',
    dohUrl: 'https://dns.adguard-dns.com/dns-query',
  },
  quad9: {
    label: 'Quad9 Security',
    primary: '9.9.9.9',
    dohUrl: 'https://dns.quad9.net:5053/dns-query',
  },
};

function isPrivateOrBlockedIp(ip: string): boolean {
  return (
    /^127\./.test(ip) ||
    /^10\./.test(ip) ||
    /^192\.168\./.test(ip) ||
    /^169\.254\./.test(ip) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip) ||
    /^0\./.test(ip) ||
    /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./.test(ip) ||
    ip === '::1' ||
    ip.startsWith('fc') ||
    ip.startsWith('fd') ||
    ip.startsWith('fe80')
  );
}

function isSafePublicHostname(raw: string): boolean {
  const h = raw.trim().toLowerCase().replace(/^\*\./, '');
  if (h.length < 3 || h.length > 253 || !h.includes('.')) return false;
  if (
    h === 'localhost' ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    /^\d+\.\d+\.\d+\.\d+$/.test(h) ||
    h.includes(':')
  ) {
    return false;
  }
  return h.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

function isSafePublicHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:') return false;
    return isSafePublicHostname(parsed.hostname);
  } catch {
    return false;
  }
}

function isSafeNordProxyHostname(raw: string): boolean {
  const h = raw.trim().toLowerCase();
  return /^[a-z0-9-]+\.proxy\.nordvpn\.com$/.test(h);
}

function toNordProxyHostname(hostname = '', explicit = ''): string {
  const e = explicit.trim();
  if (e) return e;
  const h = hostname.trim();
  if (!h) return '';
  if (h.endsWith('.proxy.nordvpn.com')) return h;
  if (h.endsWith('.nordvpn.com')) return h.replace(/\.nordvpn\.com$/i, '.proxy.nordvpn.com');
  return h;
}

function extractServerNumber(name = '', hostname = ''): number | null {
  const hm = /#(\d{1,6})/.exec(name);
  if (hm) return Number(hm[1]);
  const hostm = /^[a-z]{2,3}(\d{1,6})(?:\.|$)/i.exec(hostname.trim());
  if (hostm) return Number(hostm[1]);
  return null;
}

function mapNordServer(raw: Record<string, unknown>) {
  const locations = Array.isArray(raw.locations) ? (raw.locations as Record<string, unknown>[]) : [];
  const loc = locations[0] || {};
  const country = (loc.country as Record<string, unknown>) || {};
  const city = (country.city as Record<string, unknown>) || {};
  const techs = Array.isArray(raw.technologies) ? (raw.technologies as Record<string, unknown>[]) : [];
  const name = String(raw.name || raw.hostname || '');
  const hostname = String(raw.hostname || '');
  const num = extractServerNumber(name, hostname);

  const proxyTech = techs.find((t) => t.identifier === 'proxy_ssl');
  let explicitProxyHost = '';
  if (proxyTech && Array.isArray(proxyTech.metadata)) {
    const ph = (proxyTech.metadata as Record<string, unknown>[]).find((m) => m.name === 'proxy_hostname');
    if (ph && typeof ph.value === 'string') explicitProxyHost = ph.value;
  }
  const proxyHostname = toNordProxyHostname(hostname, explicitProxyHost);

  let wgPublicKey: string | undefined;
  const wgTech = techs.find((t) => t.identifier === 'wireguard_udp');
  if (wgTech && Array.isArray(wgTech.metadata)) {
    const pk = (wgTech.metadata as Record<string, unknown>[]).find((m) => m.name === 'public_key');
    if (pk && typeof pk.value === 'string') wgPublicKey = pk.value;
  }

  return {
    id: Number(raw.id || 0),
    name,
    hostname,
    proxyHostname,
    serverCode: num !== null ? `#${num}` : '',
    stationIp: String(raw.station || ''),
    loadPercent: Number(raw.load ?? 0),
    countryId: Number(country.id ?? -1),
    countryName: String(country.name || 'Unknown'),
    countryCode: String(country.code || '').toUpperCase(),
    cityName: String(city.name || ''),
    supportsHttpsProxy: Boolean(proxyTech),
    supportsWireGuard: Boolean(wgTech),
    wgPublicKey,
  };
}

/**
 * Verifies a real NordVPN HTTPS SSL proxy node (`*.proxy.nordvpn.com:89`) via native TLS
 * certificate verification + HTTP CONNECT handshake.
 */
async function probeNordHttpsProxy(proxyHostname: string, targetHost: string) {
  const t0 = Date.now();
  let resolvedIps: string[] = [];
  try {
    resolvedIps = await dns.resolve4(proxyHostname);
    if (resolvedIps.some(isPrivateOrBlockedIp)) {
      return {
        proxyHostname,
        port: 89,
        ok: false,
        tlsAuthorized: false,
        certCn: '',
        reply: '',
        latencyMs: Date.now() - t0,
        resolvedIps: [],
        error: 'Proxy resolved to blocked address',
      };
    }
  } catch (err) {
    return {
      proxyHostname,
      port: 89,
      ok: false,
      tlsAuthorized: false,
      certCn: '',
      reply: '',
      latencyMs: Date.now() - t0,
      resolvedIps: [],
      error: `Proxy DNS lookup failed (${err instanceof Error ? err.message : 'ENODATA'}) — pick another online proxy_ssl node`,
    };
  }

  return new Promise<{
    proxyHostname: string;
    port: number;
    ok: boolean;
    tlsAuthorized: boolean;
    certCn: string;
    reply: string;
    latencyMs: number;
    resolvedIps: string[];
    error?: string;
  }>((resolve) => {
    const sock = tls.connect(
      {
        host: proxyHostname,
        port: 89,
        servername: proxyHostname,
        rejectUnauthorized: true,
        timeout: 6500,
      },
      () => {
        const cert = sock.getPeerCertificate();
        const cn = typeof cert?.subject?.CN === 'string' ? cert.subject.CN : '*.proxy.nordvpn.com';
        sock.write(`CONNECT ${targetHost}:443 HTTP/1.1\r\nHost: ${targetHost}:443\r\n\r\n`);
        sock.once('data', (chunk) => {
          const firstLine = chunk.toString('utf8').split('\r\n')[0] || '';
          const authorized = sock.authorized;
          sock.destroy();
          const healthy =
            authorized &&
            (firstLine.includes('407') || firstLine.includes('200'));
          resolve({
            proxyHostname,
            port: 89,
            ok: healthy,
            tlsAuthorized: authorized,
            certCn: cn,
            reply: firstLine,
            latencyMs: Date.now() - t0,
            resolvedIps,
            error: healthy ? undefined : `Unexpected proxy response: ${firstLine}`,
          });
        });
      }
    );

    sock.on('error', (err) => {
      resolve({
        proxyHostname,
        port: 89,
        ok: false,
        tlsAuthorized: false,
        certCn: '',
        reply: '',
        latencyMs: Date.now() - t0,
        resolvedIps,
        error: err.message,
      });
    });

    sock.on('timeout', () => {
      sock.destroy();
      resolve({
        proxyHostname,
        port: 89,
        ok: false,
        tlsAuthorized: false,
        certCn: '',
        reply: '',
        latencyMs: Date.now() - t0,
        resolvedIps,
        error: 'TLS handshake timed out',
      });
    });
  });
}

/**
 * Lightweight TCP connect ping against a validated NordVPN *.proxy.nordvpn.com:89 node.
 * Returns round-trip connect latency in milliseconds for the D3 Server Latency Heatmap.
 */
function tcpPingNordProxy(proxyHostname: string, timeoutMs = 2400): Promise<{ ok: boolean; latencyMs: number | null }> {
  return new Promise((resolve) => {
    const start = Date.now();
    let settled = false;
    const finish = (ok: boolean, latencyMs: number | null) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve({ ok, latencyMs });
    };
    const sock = net.createConnection({ host: proxyHostname, port: 89 });
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true, Date.now() - start));
    sock.once('timeout', () => finish(false, null));
    sock.once('error', () => finish(false, null));
  });
}

const SOURCE_FILE_MAP: Record<string, { label: string; group: 'rust' | 'extension'; relPath: string }> = {
  'rust-core': {
    label: 'swifttunnel-core/src/lib.rs',
    group: 'rust',
    relPath: 'rust/crates/swifttunnel-core/src/lib.rs',
  },
  'rust-helper': {
    label: 'swifttunnel-helper/src/main.rs',
    group: 'rust',
    relPath: 'rust/crates/swifttunnel-helper/src/main.rs',
  },
  'rust-workspace': {
    label: 'rust/Cargo.toml',
    group: 'rust',
    relPath: 'rust/Cargo.toml',
  },
  'rust-build': {
    label: 'rust/build.sh',
    group: 'rust',
    relPath: 'rust/build.sh',
  },
  'ext-manifest': {
    label: 'extension/manifest.json',
    group: 'extension',
    relPath: 'extension/manifest.json',
  },
  'ext-background': {
    label: 'extension/background.js',
    group: 'extension',
    relPath: 'extension/background.js',
  },
  'ext-engine': {
    label: 'extension/core/engine.js',
    group: 'extension',
    relPath: 'extension/core/engine.js',
  },
  'ext-agent-core': {
    label: 'extension/core/agent.js',
    group: 'extension',
    relPath: 'extension/core/agent.js',
  },
  'ext-agent-console': {
    label: 'extension/agent.js',
    group: 'extension',
    relPath: 'extension/agent.js',
  },
};

function readProjectFileSafe(relPath: string): Buffer | null {
  const resolved = path.resolve(__dirname, relPath);
  if (!resolved.startsWith(__dirname + path.sep)) return null;
  if (!fs.existsSync(resolved)) return null;
  return fs.readFileSync(resolved);
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // 1. Live NordVPN Countries (118+ countries with cities, cached 30m)
  app.get('/api/nord/countries', async (_req, res) => {
    try {
      const now = Date.now();
      if (countriesCache.entry && now - countriesCache.entry.fetchedAt < COUNTRIES_TTL_MS) {
        res.json({ countries: countriesCache.entry.data, cached: true });
        return;
      }
      const upstream = await fetch(`${NORD_BASE}/servers/countries`, {
        signal: AbortSignal.timeout(12000),
      });
      if (!upstream.ok) {
        res.status(upstream.status).json({ error: `NordVPN countries error (${upstream.status})` });
        return;
      }
      const raw = (await upstream.json()) as Record<string, unknown>[];
      const countries = raw
        .map((c) => ({
          id: Number(c.id),
          name: String(c.name || ''),
          code: String(c.code || '').toUpperCase(),
          cities: Array.isArray(c.cities)
            ? (c.cities as Record<string, unknown>[]).map((city) => ({
                id: Number(city.id),
                name: String(city.name || ''),
              }))
            : [],
        }))
        .filter((c) => c.id > 0 && c.name)
        .sort((a, b) => a.name.localeCompare(b.name));

      countriesCache.entry = { fetchedAt: now, data: countries };
      res.json({ countries, cached: false });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to load countries' });
    }
  });

  // 2. Live NordVPN Recommended Servers (supports proxy_ssl & wireguard_udp + country filter)
  app.get('/api/nord/recommendations', async (req, res) => {
    try {
      const tech = req.query.tech === 'wireguard_udp' ? 'wireguard_udp' : 'proxy_ssl';
      const limitRaw = Number(req.query.limit || 18);
      const limit = Math.max(1, Math.min(50, Number.isFinite(limitRaw) ? Math.floor(limitRaw) : 18));
      const countryIdRaw = Number(req.query.countryId || 0);

      const params = new URLSearchParams({
        'filters[servers_technologies][identifier]': tech,
        limit: String(limit),
      });
      if (Number.isInteger(countryIdRaw) && countryIdRaw > 0) {
        params.set('filters[country_id]', String(countryIdRaw));
      }

      const upstream = await fetch(`${NORD_BASE}/servers/recommendations?${params.toString()}`, {
        signal: AbortSignal.timeout(12000),
      });
      if (!upstream.ok) {
        res.status(upstream.status).json({ error: `NordVPN recommendations error (${upstream.status})` });
        return;
      }
      const raw = (await upstream.json()) as Record<string, unknown>[];
      res.json({ servers: raw.map(mapNordServer), tech });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to load recommendations' });
    }
  });

  // 3. Live NordVPN Full Server Catalog Search
  app.get('/api/nord/servers', async (req, res) => {
    try {
      const tech = req.query.tech === 'wireguard_udp' ? 'wireguard_udp' : 'proxy_ssl';
      const now = Date.now();
      let items: unknown[];
      let fromCache = false;

      if (catalogCache[tech] && now - catalogCache[tech].fetchedAt < CATALOG_TTL_MS) {
        items = catalogCache[tech].data;
        fromCache = true;
      } else {
        const upstream = await fetch(
          `${NORD_BASE}/servers?limit=16384&filters[servers_technologies][identifier]=${tech}`,
          {
            headers: { 'Accept-Encoding': 'gzip' },
            signal: AbortSignal.timeout(25000),
          }
        );
        if (!upstream.ok) {
          res.status(upstream.status).json({ error: `NordVPN directory error (${upstream.status})` });
          return;
        }
        const raw = (await upstream.json()) as Record<string, unknown>[];
        items = raw.map(mapNordServer);
        catalogCache[tech] = { fetchedAt: now, data: items };
      }

      const q = String(req.query.q || '').trim().toLowerCase();
      const countryId = Number(req.query.countryId || 0);
      let list = items as ReturnType<typeof mapNordServer>[];

      if (Number.isInteger(countryId) && countryId > 0) {
        list = list.filter((s) => s.countryId === countryId);
      }
      if (q) {
        const digits = q.match(/\d{1,6}/g);
        if (digits && digits.length > 0) {
          list = list.filter((s) => {
            const code = s.serverCode.replace('#', '');
            return (
              digits.some((d) => code === d || code.startsWith(d)) ||
              s.hostname.toLowerCase().includes(q) ||
              s.name.toLowerCase().includes(q)
            );
          });
        } else {
          list = list.filter(
            (s) =>
              s.countryName.toLowerCase().includes(q) ||
              s.cityName.toLowerCase().includes(q) ||
              s.countryCode.toLowerCase() === q ||
              s.hostname.toLowerCase().includes(q) ||
              s.name.toLowerCase().includes(q)
          );
        }
      }

      const sorted = [...list].sort((a, b) => a.loadPercent - b.loadPercent).slice(0, 60);
      res.json({
        servers: sorted,
        totalIndexed: items.length,
        fromCache,
        tech,
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Server catalog query failed' });
    }
  });

  // 4. Stateless NordVPN Access Token Verification
  app.post('/api/nord/credentials', async (req, res) => {
    try {
      const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
      if (!token || token.length < 16 || token.length > 256) {
        res.status(400).json({ error: 'Enter a valid NordVPN Access Token (minimum 16 characters).' });
        return;
      }
      const basic = Buffer.from(`token:${token}`, 'utf8').toString('base64');
      const upstream = await fetch(`${NORD_BASE}/users/services/credentials`, {
        headers: { Authorization: `Basic ${basic}` },
        signal: AbortSignal.timeout(12000),
      });

      if (upstream.status === 401 || upstream.status === 403) {
        res.status(401).json({ error: 'Invalid or expired NordVPN Access Token.' });
        return;
      }
      if (!upstream.ok) {
        res.status(upstream.status).json({ error: `NordVPN API returned HTTP ${upstream.status}` });
        return;
      }
      const data = (await upstream.json()) as Record<string, unknown>;
      const user = typeof data.username === 'string' ? data.username : '';
      const maskedUser = user.length > 6 ? `${user.slice(0, 3)}•••${user.slice(-3)}` : 'verified-user';
      res.json({
        verified: true,
        maskedUser,
        hasProxyCredentials: Boolean(data.username && data.password),
        hasWireGuardKey: Boolean(data.nordlynx_private_key),
        verifiedAt: new Date().toISOString(),
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Credential verification failed' });
    }
  });

  // 5. Live Focused-Site & NordVPN SSL Proxy Verifier (Real TLS :89 + Target Site HTTPS Check)
  app.post('/api/verify-focused-site', async (req, res) => {
    try {
      const rawDomain = typeof req.body?.domain === 'string' ? req.body.domain.trim().toLowerCase() : '';
      const cleanDomain = rawDomain.replace(/^https?:\/\//, '').split(/[/?#]/)[0].replace(/^\*\./, '');
      if (!isSafePublicHostname(cleanDomain)) {
        res.status(400).json({ error: 'Enter a valid public website domain to verify.' });
        return;
      }

      const rawProxy = typeof req.body?.proxyHostname === 'string' ? req.body.proxyHostname.trim().toLowerCase() : '';
      const rawServerHost = typeof req.body?.serverHostname === 'string' ? req.body.serverHostname.trim().toLowerCase() : '';
      const proxyHostname = toNordProxyHostname(rawServerHost, rawProxy);

      if (!isSafeNordProxyHostname(proxyHostname)) {
        res.status(400).json({
          error: 'Assigned server does not have a valid *.proxy.nordvpn.com SSL proxy hostname.',
        });
        return;
      }

      // Run both checks concurrently: (A) Real TLS handshake to *.proxy.nordvpn.com:89, (B) Live target site reachability
      const proxyPromise = probeNordHttpsProxy(proxyHostname, cleanDomain);

      const sitePromise = (async () => {
        const t0 = Date.now();
        let resolvedIps: string[] = [];
        try {
          resolvedIps = await dns.resolve4(cleanDomain);
          if (resolvedIps.some(isPrivateOrBlockedIp)) {
            return {
              domain: cleanDomain,
              reachable: false,
              httpStatus: null,
              latencyMs: Date.now() - t0,
              resolvedIps: [],
              error: 'Domain resolved to a private or loopback IP address',
            };
          }
        } catch (e) {
          return {
            domain: cleanDomain,
            reachable: false,
            httpStatus: null,
            latencyMs: Date.now() - t0,
            resolvedIps: [],
            error: `DNS resolution failed (${e instanceof Error ? e.message : 'NXDOMAIN'})`,
          };
        }

        try {
          let r = await fetch(`https://${cleanDomain}/`, {
            method: 'HEAD',
            redirect: 'manual',
            signal: AbortSignal.timeout(7000),
          });
          if (r.status === 405) {
            r = await fetch(`https://${cleanDomain}/`, {
              method: 'GET',
              redirect: 'manual',
              signal: AbortSignal.timeout(7000),
            });
          }
          return {
            domain: cleanDomain,
            reachable: r.status >= 100 && r.status < 500,
            httpStatus: r.status,
            latencyMs: Date.now() - t0,
            resolvedIps,
          };
        } catch (e) {
          return {
            domain: cleanDomain,
            reachable: false,
            httpStatus: null,
            latencyMs: Date.now() - t0,
            resolvedIps,
            error: e instanceof Error ? e.message : 'HTTPS connection failed',
          };
        }
      })();

      const [proxyCheck, siteCheck] = await Promise.all([proxyPromise, sitePromise]);
      const ok = proxyCheck.ok && siteCheck.reachable;

      const summary = ok
        ? `Ready: ${proxyCheck.proxyHostname}:89 TLS verified (${proxyCheck.latencyMs}ms) & ${cleanDomain} reachable (HTTP ${siteCheck.httpStatus}, ${siteCheck.latencyMs}ms)`
        : !proxyCheck.ok
          ? `Proxy issue: ${proxyCheck.error || 'TLS/Handshake failed'} — hop to another online node`
          : `Website issue: ${siteCheck.error || `HTTP ${siteCheck.httpStatus}`}`;

      res.json({
        checkedAt: new Date().toISOString(),
        domain: cleanDomain,
        ok,
        proxyCheck,
        siteCheck,
        summary,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Verification failed' });
    }
  });

  // 6. Live Cloudflare 1.1.1.1 Trace + DoH Probe Verification
  app.post('/api/leak-check', async (req, res) => {
    try {
      const presetKey = typeof req.body?.preset === 'string' ? req.body.preset : 'cloudflare';
      const customDohUrl = typeof req.body?.customDohUrl === 'string' ? req.body.customDohUrl.trim() : '';
      const queryDomain =
        typeof req.body?.domain === 'string' && isSafePublicHostname(req.body.domain)
          ? req.body.domain.trim().toLowerCase()
          : 'cloudflare.com';

      let targetDoh = ALLOWLISTED_DOH_PRESETS[presetKey] || ALLOWLISTED_DOH_PRESETS.cloudflare;
      if (presetKey === 'custom') {
        if (!isSafePublicHttpsUrl(customDohUrl)) {
          res.status(400).json({ error: 'Custom DoH URL must use HTTPS on a public hostname.' });
          return;
        }
        targetDoh = {
          label: 'Custom DoH',
          primary: new URL(customDohUrl).hostname,
          dohUrl: customDohUrl,
        };
      }

      const traceResp = await fetch(TRACE_URL, { signal: AbortSignal.timeout(8000) });
      const traceRaw = await traceResp.text();
      const traceMap: Record<string, string> = {};
      for (const line of traceRaw.split('\n')) {
        const idx = line.indexOf('=');
        if (idx > 0) traceMap[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      }

      const t0 = Date.now();
      let dohOk = false;
      let answers: string[] = [];
      let dohError: string | undefined;
      try {
        const sep = targetDoh.dohUrl.includes('?') ? '&' : '?';
        const dohResp = await fetch(
          `${targetDoh.dohUrl}${sep}name=${encodeURIComponent(queryDomain)}&type=A`,
          {
            headers: { Accept: 'application/dns-json' },
            signal: AbortSignal.timeout(8000),
          }
        );
        if (!dohResp.ok) {
          dohError = `HTTP ${dohResp.status}`;
        } else {
          const json = (await dohResp.json()) as { Answer?: { data?: string }[] };
          answers = (json.Answer || []).map((a) => String(a.data || '')).filter(Boolean);
          dohOk = answers.length > 0;
        }
      } catch (e) {
        dohError = e instanceof Error ? e.message : 'DoH query failed';
      }
      const latencyMs = Date.now() - t0;

      res.json({
        checkedAt: new Date().toISOString(),
        trace: {
          ip: traceMap.ip || 'Unknown',
          loc: traceMap.loc || '??',
          colo: traceMap.colo || '—',
          tls: traceMap.tls || '—',
          http: traceMap.http || '—',
          warp: traceMap.warp || 'off',
        },
        doh: {
          preset: presetKey,
          label: targetDoh.label,
          primary: targetDoh.primary,
          dohUrl: targetDoh.dohUrl,
          domain: queryDomain,
          ok: dohOk,
          latencyMs,
          answers,
          error: dohError,
        },
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Leak check failed' });
    }
  });

  // 6b. Lightweight Real-Time Connectivity Heartbeat (TLS :89 Proxy Stability + DoH Latency)
  app.post('/api/heartbeat', async (req, res) => {
    try {
      const checkTunnel = req.body?.checkTunnel !== false;
      const rawProxy = typeof req.body?.proxyHostname === 'string' ? req.body.proxyHostname.trim().toLowerCase() : '';
      const rawServerHost = typeof req.body?.serverHostname === 'string' ? req.body.serverHostname.trim().toLowerCase() : '';
      const proxyHostname = toNordProxyHostname(rawServerHost, rawProxy);

      const presetKey = typeof req.body?.dohPreset === 'string' ? req.body.dohPreset : 'cloudflare';
      const customDohUrl = typeof req.body?.customDohUrl === 'string' ? req.body.customDohUrl.trim() : '';

      let targetDoh = ALLOWLISTED_DOH_PRESETS[presetKey] || ALLOWLISTED_DOH_PRESETS.cloudflare;
      if (presetKey === 'custom' && isSafePublicHttpsUrl(customDohUrl)) {
        targetDoh = {
          label: 'Custom DoH',
          primary: new URL(customDohUrl).hostname,
          dohUrl: customDohUrl,
        };
      }

      const tunnelPromise = (async () => {
        if (!checkTunnel || !proxyHostname) {
          return {
            checked: false,
            ok: true,
            proxyHostname: '',
            latencyMs: null as number | null,
            tlsAuthorized: false,
          };
        }
        if (!isSafeNordProxyHostname(proxyHostname)) {
          return {
            checked: true,
            ok: false,
            proxyHostname,
            latencyMs: null as number | null,
            tlsAuthorized: false,
            error: 'Invalid NordVPN proxy hostname',
          };
        }
        const probe = await probeNordHttpsProxy(proxyHostname, 'ipinfo.io');
        return {
          checked: true,
          ok: probe.ok,
          proxyHostname: probe.proxyHostname,
          latencyMs: probe.latencyMs,
          tlsAuthorized: probe.tlsAuthorized,
          error: probe.error,
        };
      })();

      const dohPromise = (async () => {
        const t0 = Date.now();
        try {
          const sep = targetDoh.dohUrl.includes('?') ? '&' : '?';
          const dohResp = await fetch(`${targetDoh.dohUrl}${sep}name=cloudflare.com&type=A`, {
            headers: { Accept: 'application/dns-json' },
            signal: AbortSignal.timeout(4500),
          });
          const latencyMs = Date.now() - t0;
          if (!dohResp.ok) {
            return {
              ok: false,
              label: targetDoh.label,
              primary: targetDoh.primary,
              latencyMs,
              error: `HTTP ${dohResp.status}`,
            };
          }
          const json = (await dohResp.json()) as { Answer?: { data?: string }[] };
          const hasAnswer = Array.isArray(json.Answer) && json.Answer.length > 0;
          return {
            ok: hasAnswer,
            label: targetDoh.label,
            primary: targetDoh.primary,
            latencyMs,
            error: hasAnswer ? undefined : 'Empty DoH answer',
          };
        } catch (err) {
          return {
            ok: false,
            label: targetDoh.label,
            primary: targetDoh.primary,
            latencyMs: Date.now() - t0,
            error: err instanceof Error ? err.message : 'DoH timeout',
          };
        }
      })();

      const [tunnel, doh] = await Promise.all([tunnelPromise, dohPromise]);
      const ok = (tunnel.checked ? tunnel.ok : true) && doh.ok;

      res.json({
        timestamp: new Date().toISOString(),
        ok,
        tunnel,
        doh,
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Heartbeat failed' });
    }
  });

  // 6c. Fast Concurrent TCP Latency Probe for D3 Server Latency Heatmap (strictly *.proxy.nordvpn.com:89)
  app.post('/api/servers/ping', async (req, res) => {
    try {
      const rawHosts: unknown[] = Array.isArray(req.body?.proxyHostnames) ? req.body.proxyHostnames : [];
      const uniqueHosts: string[] = [];
      for (const item of rawHosts) {
        if (typeof item !== 'string') continue;
        const clean = toNordProxyHostname(item, '');
        if (isSafeNordProxyHostname(clean) && !uniqueHosts.includes(clean)) {
          uniqueHosts.push(clean);
        }
        if (uniqueHosts.length >= 24) break;
      }

      if (uniqueHosts.length === 0) {
        res.status(400).json({ error: 'Provide at least one valid *.proxy.nordvpn.com hostname.' });
        return;
      }

      const entries = await Promise.all(
        uniqueHosts.map(async (host) => {
          const result = await tcpPingNordProxy(host, 2400);
          return [host, result] as const;
        })
      );

      const pings: Record<string, { ok: boolean; latencyMs: number | null }> = {};
      for (const [host, result] of entries) {
        pings[host] = result;
      }

      res.json({
        checkedAt: new Date().toISOString(),
        count: uniqueHosts.length,
        pings,
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Batch server ping failed' });
    }
  });

  // 7. Read-only Inspector for Rust Core & Extension Source Files
  app.get('/api/source-files', (_req, res) => {
    const files = Object.entries(SOURCE_FILE_MAP).map(([id, meta]) => {
      const buf = readProjectFileSafe(meta.relPath);
      return {
        id,
        label: meta.label,
        group: meta.group,
        bytes: buf ? buf.length : 0,
        content: buf ? buf.toString('utf8') : '',
      };
    });
    res.json({ files });
  });

  // 8. Universal Agentic Bridge (WebSocket Pairing + REST + OpenAPI 3.1 + MCP JSON-RPC)
  interface PairedExtensionSession {
    ws: WebSocket;
    pairingToken: string;
    extensionId: string;
    version: string;
    connectedAt: string;
    lastSeenAt: string;
    status: Record<string, unknown> | null;
  }

  let pairedExtension: PairedExtensionSession | null = null;
  const pendingAgentRequests = new Map<
    string,
    {
      resolve: (val: Record<string, unknown>) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();

  function timingSafeTokenMatch(provided: string, expected: string): boolean {
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length === 0 || a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  function extractBearerToken(req: express.Request): string {
    const auth = req.header('authorization') || '';
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    return match ? match[1].trim() : '';
  }

  function invokePairedExtension(
    tool: string,
    args: Record<string, unknown>,
    token: string,
    clientLabel: string,
    transport: string
  ): Promise<Record<string, unknown>> {
    if (!AGENT_TOOL_NAMES.has(tool)) {
      return Promise.reject(Object.assign(new Error(`Unknown agent tool: ${tool}`), { statusCode: 400 }));
    }
    if (!pairedExtension || pairedExtension.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(
        Object.assign(
          new Error('Chrome extension bridge is not connected. Open SwiftTunnel Extension -> Tools -> Enable Agent Control.'),
          { statusCode: 503 }
        )
      );
    }
    if (!timingSafeTokenMatch(token, pairedExtension.pairingToken)) {
      return Promise.reject(Object.assign(new Error('Invalid or missing Agent Pairing Token'), { statusCode: 401 }));
    }

    const requestId = `req_${crypto.randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingAgentRequests.delete(requestId);
        reject(Object.assign(new Error(`Extension bridge timeout executing "${tool}"`), { statusCode: 504 }));
      }, 30000);

      pendingAgentRequests.set(requestId, { resolve, reject, timer });
      try {
        pairedExtension!.ws.send(
          JSON.stringify({
            type: 'invoke',
            requestId,
            tool,
            args,
            pairingToken: token,
            clientLabel,
            transport,
          })
        );
      } catch (err) {
        clearTimeout(timer);
        pendingAgentRequests.delete(requestId);
        reject(Object.assign(new Error(err instanceof Error ? err.message : 'WebSocket send error'), { statusCode: 502 }));
      }
    });
  }

  app.get('/api/agent/bridge-status', (_req, res) => {
    const online = Boolean(pairedExtension && pairedExtension.ws.readyState === WebSocket.OPEN);
    res.json({
      paired: online,
      extensionId: online ? pairedExtension!.extensionId : null,
      version: online ? pairedExtension!.version : null,
      connectedAt: online ? pairedExtension!.connectedAt : null,
      lastSeenAt: online ? pairedExtension!.lastSeenAt : null,
      status: online ? pairedExtension!.status : null,
      toolsCount: AGENT_TOOLS.length,
    });
  });

  app.get('/api/agent/tools', (_req, res) => {
    res.json({
      version: '4.0.0',
      tools: AGENT_TOOLS,
    });
  });

  app.get('/api/agent/openapi.json', (req, res) => {
    const proto = req.header('x-forwarded-proto') || req.protocol || 'http';
    const host = req.header('x-forwarded-host') || req.header('host') || `127.0.0.1:${PORT}`;
    const baseUrl = process.env.APP_URL || `${proto}://${host}`;
    res.json(buildOpenApiSpec(baseUrl));
  });

  function mapAgentErrorStatus(reply: Record<string, unknown>): number {
    const code = String(reply.code || '');
    if (code === 'AUTH_ERROR') return 401;
    if (code === 'PERMISSION_DENIED' || code === 'AGENT_DISABLED') return 403;
    if (code === 'CREDENTIALS_REQUIRED') return 412;
    if (code === 'INVALID_INPUT' || code === 'UNKNOWN_TOOL') return 400;
    return 422;
  }

  app.post('/api/agent/tools/:tool', async (req, res) => {
    const tool = String(req.params.tool || '');
    const token = extractBearerToken(req);
    const clientLabel = String(req.header('x-agent-client') || 'REST / OpenAPI Agent').slice(0, 48);
    try {
      const reply = await invokePairedExtension(
        tool,
        req.body && typeof req.body === 'object' ? req.body : {},
        token,
        clientLabel,
        'http_rest'
      );
      res.status(reply.ok === false ? mapAgentErrorStatus(reply) : 200).json(reply);
    } catch (err: unknown) {
      const code = (err as { statusCode?: number })?.statusCode || 500;
      res.status(code).json({
        ok: false,
        tool,
        error: err instanceof Error ? err.message : 'Agent invocation failed',
      });
    }
  });

  app.post('/api/agent/mcp', async (req, res) => {
    const msg = req.body;
    if (!msg || typeof msg !== 'object') {
      res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
      return;
    }

    const id = msg.id ?? null;
    const method = String(msg.method || '');

    if (method === 'notifications/initialized') {
      res.status(202).json({ jsonrpc: '2.0', result: {} });
      return;
    }

    if (method === 'ping') {
      res.json({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'initialize') {
      res.json({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'swifttunnel-browser', version: '4.0.0' },
        },
      });
      return;
    }

    if (method === 'tools/list') {
      res.json({
        jsonrpc: '2.0',
        id,
        result: {
          tools: AGENT_TOOLS.map((t) => ({
            name: t.name,
            description: `[Permission: ${t.tier}] ${t.description}`,
            inputSchema: t.inputSchema,
          })),
        },
      });
      return;
    }

    if (method === 'tools/call') {
      const token = extractBearerToken(req);
      const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
      const toolName = String(params.name || '');
      const toolArgs = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      try {
        const reply = await invokePairedExtension(toolName, toolArgs, token, 'MCP Client (Claude/Codex)', 'mcp_http');
        res.json({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(reply, null, 2) }],
            isError: reply.ok === false,
          },
        });
      } catch (err: unknown) {
        res.json({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ ok: false, error: err instanceof Error ? err.message : 'MCP execution error' }),
              },
            ],
            isError: true,
          },
        });
      }
      return;
    }

    res.json({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  });

  // 9. Download Ready-to-Load Chrome MV3 Extension v4.0 + Rust Workspace + MCP Bridge ZIP (Secret-Free)
  app.post('/api/extension/download', async (req, res) => {
    try {
      const zip = new JSZip();

      const bundlePaths = [
        'extension/manifest.json',
        'extension/background.js',
        'extension/popup.html',
        'extension/popup.css',
        'extension/popup.js',
        'extension/agent.html',
        'extension/agent.css',
        'extension/agent.js',
        'extension/core/engine.js',
        'extension/core/agent.js',
        'extension/core/d3-lite.js',
        'extension/README.md',
        'extension/icons/icon16.png',
        'extension/icons/icon48.png',
        'extension/icons/icon128.png',
        'mcp/swifttunnel-mcp.mjs',
        'rust/Cargo.toml',
        'rust/build.sh',
        'rust/crates/swifttunnel-core/Cargo.toml',
        'rust/crates/swifttunnel-core/src/lib.rs',
        'rust/crates/swifttunnel-helper/Cargo.toml',
        'rust/crates/swifttunnel-helper/src/main.rs',
        'rust/native-messaging/com.swifttunnel.helper.json',
      ];

      for (const rel of bundlePaths) {
        const buf = readProjectFileSafe(rel);
        if (buf) {
          zip.file(rel, buf);
        }
      }

      if (req.body && typeof req.body === 'object') {
        const sanitizedPreset = {
          schemaVersion: 4,
          platform: 'chromium-extension',
          secretsExcluded: true,
          connectionModeId: req.body.connectionModeId || 'vpn_only',
          transportMode: req.body.transportMode || 'chrome_https_proxy',
          dnsPresetId: req.body.dnsPresetId || 'mode_default',
          siteRoutingMode: req.body.siteRoutingMode || 'focus_only',
          focusRules: Array.isArray(req.body.focusRules) ? req.body.focusRules : [],
          excludedDomains: Array.isArray(req.body.excludedDomains) ? req.body.excludedDomains : [],
          lanBypassEnabled: Boolean(req.body.lanBypassEnabled ?? true),
          webRtcLeakShield: Boolean(req.body.webRtcLeakShield ?? true),
          killSwitchEnabled: Boolean(req.body.killSwitchEnabled ?? false),
        };
        zip.file('swifttunnel-preset-backup.json', JSON.stringify(sanitizedPreset, null, 2));
      }

      const zipBuf = await zip.generateAsync({
        type: 'nodebuffer',
        compression: 'DEFLATE',
        compressionOptions: { level: 9 },
      });

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="swifttunnel-chrome-extension-v4.0.zip"');
      res.send(zipBuf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build zip package' });
    }
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  wss.on('connection', (ws) => {
    let registeredForThisSocket = false;
    // Keep Chrome MV3 service worker awake while paired (Chrome sleeps idle workers after ~30s)
    const keepaliveTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN && registeredForThisSocket) {
        try {
          ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        } catch {
          // ignore transient error
        }
      }
    }, 20000);

    ws.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }

      if (msg.type === 'register') {
        const tok = typeof msg.pairingToken === 'string' ? msg.pairingToken.trim() : '';
        if (tok.length < 16) {
          ws.close(1008, 'Invalid pairing token');
          return;
        }
        registeredForThisSocket = true;
        if (pairedExtension && pairedExtension.ws !== ws) {
          try {
            pairedExtension.ws.close(1000, 'Replaced by newer extension session');
          } catch {
            // ignore
          }
        }
        const nowIso = new Date().toISOString();
        pairedExtension = {
          ws,
          pairingToken: tok,
          extensionId: String(msg.extensionId || 'unknown'),
          version: String(msg.version || '4.0.0'),
          connectedAt: nowIso,
          lastSeenAt: nowIso,
          status: msg.status && typeof msg.status === 'object' ? (msg.status as Record<string, unknown>) : null,
        };
        return;
      }

      if (!registeredForThisSocket || !pairedExtension || pairedExtension.ws !== ws) return;
      pairedExtension.lastSeenAt = new Date().toISOString();

      if (msg.type === 'pong') {
        return;
      }

      if (msg.type === 'status_update' && msg.status && typeof msg.status === 'object') {
        pairedExtension.status = msg.status as Record<string, unknown>;
        return;
      }

      if (msg.type === 'result' && typeof msg.requestId === 'string') {
        const pending = pendingAgentRequests.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          pendingAgentRequests.delete(msg.requestId);
          pending.resolve(msg);
        }
      }
    });

    ws.on('close', () => {
      clearInterval(keepaliveTimer);
      if (pairedExtension && pairedExtension.ws === ws) {
        pairedExtension = null;
        for (const [reqId, pending] of pendingAgentRequests.entries()) {
          clearTimeout(pending.timer);
          pending.reject(Object.assign(new Error('Extension bridge disconnected mid-request'), { statusCode: 503 }));
          pendingAgentRequests.delete(reqId);
        }
      }
    });
  });

  httpServer.on('upgrade', (req, socket, head) => {
    const reqPath = (req.url || '').split('?')[0];
    if (reqPath !== '/api/agent/ws') {
      socket.destroy();
      return;
    }
    const origin = String(req.headers.origin || '');
    const host = String(req.headers.host || '');
    const isExtensionOrLocal =
      !origin ||
      origin.startsWith('chrome-extension://') ||
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
    const isLocalHostHeader = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);

    if (!isExtensionOrLocal && !isLocalHostHeader) {
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`SwiftTunnel Browser v4.0 Workbench + Agent Bridge listening on http://localhost:${PORT}`);
  });
}

startServer();

import React, { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Download, ExternalLink, RefreshCw, ShieldAlert } from 'lucide-react';
import type {
  AppConfigState,
  FocusedSiteCheckResult,
  NordCountry,
  NordServer,
  SavedProfile,
} from './types/vpn';
import {
  compilePacScript,
  evaluateRouteForUrl,
  isKillSwitchTripped,
  normalizeDomain,
  resolveEffectiveDoh,
  toNordProxyHostname,
} from './lib/vpnEngine';
import { ExtensionPopup } from './components/ExtensionPopup';
import { RouteTesterView } from './components/RouteTesterView';
import { RustCoreView } from './components/RustCoreView';
import { InstallGuideView } from './components/InstallGuideView';
import { AgentHubView } from './components/AgentHubView';
import { ImportExportModal } from './components/ImportExportModal';
import { RoutingVisualizationCard } from './components/RoutingVisualizationCard';
import { TunnelHealthIndicator, useTunnelHeartbeat } from './components/TunnelHealthMonitor';

type WorkbenchView = 'workbench' | 'agent' | 'tester' | 'rust' | 'install';

const STORAGE_KEY = 'swifttunnel_browser_config_v2';

const DEFAULT_PROFILES: SavedProfile[] = [
  {
    id: 'prof-vpn-only',
    name: 'VPN Only (Focus Selected Sites)',
    connectionMode: 'vpn_only',
    dnsPreset: 'mode_default',
    countryId: 228,
    countryCode: 'US',
    countryName: 'United States',
    cityName: 'Los Angeles',
    pinnedHostname: '',
    pinnedServerCode: '',
    siteRoutingMode: 'focus_only',
    lanBypassEnabled: true,
    webRtcLeakShield: true,
  },
  {
    id: 'prof-focus-us',
    name: 'Focus Streaming US + 1.1.1.1',
    connectionMode: 'cf_vpn',
    dnsPreset: 'cloudflare',
    countryId: 228,
    countryCode: 'US',
    countryName: 'United States',
    cityName: 'Los Angeles',
    pinnedHostname: '',
    pinnedServerCode: '',
    siteRoutingMode: 'focus_only',
    lanBypassEnabled: true,
    webRtcLeakShield: true,
  },
  {
    id: 'prof-google-dns',
    name: 'Google 8.8.8.8 DoH Only',
    connectionMode: 'google_only',
    dnsPreset: 'google',
    countryId: -1,
    countryCode: '',
    countryName: '',
    cityName: '',
    pinnedHostname: '',
    pinnedServerCode: '',
    siteRoutingMode: 'all_traffic',
    lanBypassEnabled: true,
    webRtcLeakShield: true,
  },
];

const INITIAL_STATE: AppConfigState = {
  connected: true,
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
      id: 'rule-netflix',
      domain: 'netflix.com',
      enabled: true,
      countryId: null,
      countryCode: '',
      countryName: '',
      cityName: '',
      pinnedHostname: '',
      pinnedProxyHostname: '',
      pinnedServerCode: '',
    },
    {
      id: 'rule-bbc',
      domain: 'bbc.co.uk',
      enabled: true,
      countryId: 227,
      countryCode: 'GB',
      countryName: 'United Kingdom',
      cityName: 'London',
      pinnedHostname: 'uk1741.nordvpn.com',
      pinnedProxyHostname: 'uk1741.proxy.nordvpn.com',
      pinnedServerCode: '#1741',
    },
    {
      id: 'rule-ipinfo',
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
  excludedDomains: ['github.com', 'localhost'],
  favoriteCountryIds: [228, 227, 2, 100],
  savedProfiles: DEFAULT_PROFILES,
  credentials: {
    verified: false,
    maskedUser: '',
    hasProxyCredentials: false,
    hasWireGuardKey: false,
  },
};

function loadPersistedState(): AppConfigState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return INITIAL_STATE;
    const parsed = JSON.parse(raw) as Partial<AppConfigState>;
    return {
      ...INITIAL_STATE,
      ...parsed,
      credentials: INITIAL_STATE.credentials,
      savedProfiles:
        Array.isArray(parsed.savedProfiles) && parsed.savedProfiles.length > 0
          ? parsed.savedProfiles
          : DEFAULT_PROFILES,
    };
  } catch {
    return INITIAL_STATE;
  }
}

export default function App() {
  const [view, setView] = useState<WorkbenchView>('workbench');
  const [state, setState] = useState<AppConfigState>(loadPersistedState);
  const [countries, setCountries] = useState<NordCountry[]>([]);
  const [recommendations, setRecommendations] = useState<NordServer[]>([]);
  const [loadingServers, setLoadingServers] = useState(true);
  const [simulatedTabUrl, setSimulatedTabUrl] = useState('https://www.netflix.com/browse');
  const [modalMode, setModalMode] = useState<'sites' | 'backup' | null>(null);
  const [copiedPac, setCopiedPac] = useState(false);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [siteChecks, setSiteChecks] = useState<Record<string, FocusedSiteCheckResult>>({});
  const [verifyingSite, setVerifyingSite] = useState<string | null>(null);
  const [verifyingAll, setVerifyingAll] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const heartbeat = useTunnelHeartbeat(state);
  const killSwitchTripped = useMemo(() => isKillSwitchTripped(state), [state]);

  // Sync live heartbeat proxy health into Kill Switch fail-closed state
  useEffect(() => {
    const latest = heartbeat.latest;
    if (!latest || !latest.tunnel.checked) return;
    if (state.connected && state.tunnelHealthy !== latest.tunnel.ok) {
      setState((prev) => ({ ...prev, tunnelHealthy: latest.tunnel.ok }));
    }
  }, [heartbeat.latest, state.connected, state.tunnelHealthy]);

  const notify = (message: string) => {
    setToast(message);
    setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 2800);
  };

  useEffect(() => {
    try {
      const { credentials: _ignored, ...safeToStore } = state;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(safeToStore));
    } catch {
      // Ignore storage quota errors
    }
  }, [state]);

  useEffect(() => {
    let active = true;
    setLoadingServers(true);
    Promise.all([
      fetch('/api/nord/countries').then((r) => r.json()),
      fetch('/api/nord/recommendations?tech=proxy_ssl&limit=24').then((r) => r.json()),
    ])
      .then(([countryData, recData]) => {
        if (!active) return;
        if (Array.isArray(countryData.countries)) {
          setCountries(countryData.countries);
        }
        if (Array.isArray(recData.servers) && recData.servers.length > 0) {
          setRecommendations(recData.servers);
          setState((prev) => {
            if (prev.activeServer?.proxyHostname) return prev;
            return {
              ...prev,
              activeServer: recData.servers[0],
              selectedCountryId: recData.servers[0].countryId,
            };
          });
        }
      })
      .catch(() => {
        if (active) notify('Could not reach live NordVPN API; check network connection.');
      })
      .finally(() => {
        if (active) setLoadingServers(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const updateState = (patch: Partial<AppConfigState>) => {
    setState((prev) => ({ ...prev, ...patch }));
  };

  const handleSelectServer = (server: NordServer, connectNow = true) => {
    setState((prev) => ({
      ...prev,
      activeServer: server,
      selectedCountryId: server.countryId,
      selectedCityName: server.cityName,
      connected: connectNow ? true : prev.connected,
      tunnelHealthy: true,
    }));
    notify(`Selected ${server.name} (${server.proxyHostname}:89)`);
  };

  const handleHopLowerLoad = async () => {
    try {
      const cid = state.activeServer?.countryId || state.selectedCountryId || 0;
      const params = new URLSearchParams({ tech: 'proxy_ssl', limit: '10' });
      if (cid > 0) params.set('countryId', String(cid));
      const resp = await fetch(`/api/nord/recommendations?${params.toString()}`);
      const data = await resp.json();
      const list: NordServer[] = Array.isArray(data.servers) ? data.servers : [];
      if (list.length === 0) return;
      const alt = list.find((s) => s.hostname !== state.activeServer?.hostname) || list[0];
      handleSelectServer(alt, state.connected);
    } catch {
      notify('Unable to hop server right now');
    }
  };

  const handleApplyProfile = async (profile: SavedProfile) => {
    updateState({
      connectionMode: profile.connectionMode,
      dnsPreset: profile.dnsPreset,
      siteRoutingMode: profile.siteRoutingMode,
      lanBypassEnabled: profile.lanBypassEnabled,
      webRtcLeakShield: profile.webRtcLeakShield,
      selectedCountryId: profile.countryId,
      connected: true,
    });
    if (profile.countryId > 0) {
      try {
        const resp = await fetch(
          `/api/nord/recommendations?tech=proxy_ssl&limit=1&countryId=${profile.countryId}`
        );
        const data = await resp.json();
        if (Array.isArray(data.servers) && data.servers[0]) {
          updateState({ activeServer: data.servers[0] });
        }
      } catch {
        // Keep existing server if lookup fails
      }
    }
    notify(`Applied profile: ${profile.name}`);
  };

  const handleAssignSiteCountry = async (ruleId: string, countryId: number | null) => {
    if (!countryId) {
      updateState({
        focusRules: state.focusRules.map((r) =>
          r.id === ruleId
            ? {
                ...r,
                countryId: null,
                countryCode: '',
                countryName: '',
                cityName: '',
                pinnedHostname: '',
                pinnedProxyHostname: '',
                pinnedServerCode: '',
              }
            : r
        ),
      });
      return;
    }

    try {
      const resp = await fetch(
        `/api/nord/recommendations?tech=proxy_ssl&limit=1&countryId=${countryId}`
      );
      const data = await resp.json();
      const best: NordServer | undefined = Array.isArray(data.servers) ? data.servers[0] : undefined;
      const country = countries.find((c) => c.id === countryId);
      updateState({
        focusRules: state.focusRules.map((r) =>
          r.id === ruleId
            ? {
                ...r,
                countryId,
                countryCode: best?.countryCode || country?.code || '',
                countryName: best?.countryName || country?.name || '',
                cityName: best?.cityName || '',
                pinnedHostname: best?.hostname || '',
                pinnedProxyHostname: best?.proxyHostname || '',
                pinnedServerCode: best?.serverCode || '',
              }
            : r
        ),
      });
      if (best) notify(`Pinned site to ${best.name} (${best.proxyHostname}:89)`);
    } catch {
      notify('Could not fetch country server for override');
    }
  };

  const handleVerifyFocusedSite = async (
    rawDomain: string,
    pinnedProxyHostname?: string,
    pinnedHostname?: string
  ) => {
    const clean = rawDomain.replace(/^\*\./, '').trim().toLowerCase();
    const proxyHost =
      pinnedProxyHostname ||
      (pinnedHostname ? toNordProxyHostname(pinnedHostname) : '') ||
      state.activeServer?.proxyHostname ||
      toNordProxyHostname(state.activeServer?.hostname || '');

    if (!proxyHost) {
      notify('Select an online NordVPN server first.');
      return;
    }
    setVerifyingSite(clean);
    try {
      const resp = await fetch('/api/verify-focused-site', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain: clean, proxyHostname: proxyHost }),
      });
      const data = (await resp.json()) as FocusedSiteCheckResult & { error?: string };
      if (!resp.ok) {
        notify(data.error || 'Site verification failed');
        return;
      }
      setSiteChecks((prev) => ({ ...prev, [clean]: data }));
      notify(data.ok ? `${clean} verified via ${proxyHost}:89` : `${clean}: ${data.summary}`);
    } catch {
      notify(`Could not verify ${clean}`);
    } finally {
      setVerifyingSite(null);
    }
  };

  const handleVerifyAllFocusedSites = async () => {
    const enabledRules = state.focusRules.filter((r) => r.enabled);
    if (enabledRules.length === 0) return;
    setVerifyingAll(true);
    for (const rule of enabledRules) {
      await handleVerifyFocusedSite(rule.domain, rule.pinnedProxyHostname, rule.pinnedHostname);
    }
    setVerifyingAll(false);
  };

  const handleDownloadExtension = async () => {
    setDownloadingZip(true);
    try {
      const resp = await fetch('/api/extension/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          connectionModeId: state.connectionMode,
          transportMode: state.transportMode,
          dnsPresetId: state.dnsPreset,
          siteRoutingMode: state.siteRoutingMode,
          focusRules: state.focusRules,
          excludedDomains: state.excludedDomains,
          lanBypassEnabled: state.lanBypassEnabled,
          webRtcLeakShield: state.webRtcLeakShield,
          killSwitchEnabled: state.killSwitchEnabled,
        }),
      });
      if (!resp.ok) throw new Error('Package download failed');
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'swifttunnel-chrome-extension-v3.0.zip';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      notify('Downloaded SwiftTunnel v3.0 Chrome Extension + MCP + Rust Core ZIP');
    } catch {
      notify('Failed to package extension ZIP');
    } finally {
      setDownloadingZip(false);
    }
  };

  const pacScript = useMemo(() => compilePacScript(state), [state]);
  const currentTabTrace = useMemo(
    () => evaluateRouteForUrl(state, simulatedTabUrl),
    [state, simulatedTabUrl]
  );
  const activeDoh = useMemo(
    () => resolveEffectiveDoh(state.connectionMode, state.dnsPreset, state.customDohUrl),
    [state.connectionMode, state.dnsPreset, state.customDohUrl]
  );

  const handleCopyPac = async () => {
    await navigator.clipboard.writeText(pacScript);
    setCopiedPac(true);
    setTimeout(() => setCopiedPac(false), 1800);
  };

  const handleDownloadPac = () => {
    const blob = new Blob([pacScript], { type: 'application/x-ns-proxy-autoconfig' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'swifttunnel.pac';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleImportDomains = (domains: string[]) => {
    if (state.siteRoutingMode === 'exclude') {
      const merged = [...new Set([...domains, ...state.excludedDomains])];
      updateState({ excludedDomains: merged });
      notify(`Imported ${domains.length} excluded website(s)`);
    } else {
      const existing = new Set(state.focusRules.map((r) => r.domain));
      const additions = domains
        .filter((d) => !existing.has(d))
        .map((d, i) => ({
          id: `imp-${Date.now()}-${i}`,
          domain: d,
          enabled: true,
          countryId: null,
          countryCode: '',
          countryName: '',
          cityName: '',
          pinnedHostname: '',
          pinnedProxyHostname: '',
          pinnedServerCode: '',
        }));
      updateState({ focusRules: [...additions, ...state.focusRules] });
      notify(`Imported ${additions.length} focus website(s)`);
    }
  };

  const handleImportConfig = (patch: Partial<AppConfigState>) => {
    updateState(patch);
    notify('Restored secret-free SwiftTunnel configuration');
  };

  return (
    <div className="min-h-screen bg-[#0B0C0E] text-[#F3F4F6]">
      {/* Top Bar Contract: 3 exact zones separated by gap-8 */}
      <header className="sticky top-0 z-30 border-b border-[#242830] bg-[#0B0C0E]/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-[1400px] items-center justify-between gap-8 px-6 py-4">
          <button
            onClick={() => setView('workbench')}
            className="text-lg font-bold tracking-tight text-[#F3F4F6] whitespace-nowrap shrink-0"
          >
            SwiftTunnel
          </button>

          <nav className="hidden items-center gap-6 text-sm font-medium md:flex">
            {(
              [
                { id: 'workbench', label: 'Workbench' },
                { id: 'agent', label: 'Agent Hub' },
                { id: 'tester', label: 'Route Tester' },
                { id: 'rust', label: 'Rust Core' },
                { id: 'install', label: 'Docs & Guide' },
              ] as { id: WorkbenchView; label: string }[]
            ).map((item) => (
              <button
                key={item.id}
                onClick={() => setView(item.id)}
                className={`border-b-2 py-1 transition-colors whitespace-nowrap shrink-0 ${
                  view === item.id
                    ? 'border-[#38BDF8] text-[#F3F4F6]'
                    : 'border-transparent text-[#9CA3AF] hover:text-[#F3F4F6]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <TunnelHealthIndicator monitor={heartbeat} />
            <button
              onClick={handleDownloadExtension}
              disabled={downloadingZip}
              className="inline-flex items-center gap-2 rounded-md bg-[#38BDF8] px-4 py-2 text-xs font-semibold text-[#061A24] transition-opacity hover:opacity-90 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              {downloadingZip ? 'Packaging...' : 'Download Extension v3.0'}
            </button>
          </div>
        </div>

        {/* Mobile navigation row */}
        <div className="flex items-center gap-4 overflow-x-auto border-t border-[#242830] px-6 py-2 md:hidden">
          {(
            [
              { id: 'workbench', label: 'Workbench' },
              { id: 'agent', label: 'Agent Hub' },
              { id: 'tester', label: 'Route Tester' },
              { id: 'rust', label: 'Rust Core' },
              { id: 'install', label: 'Docs & Guide' },
            ] as { id: WorkbenchView; label: string }[]
          ).map((item) => (
            <button
              key={item.id}
              onClick={() => setView(item.id)}
              className={`text-xs font-semibold whitespace-nowrap shrink-0 ${
                view === item.id ? 'text-[#38BDF8]' : 'text-[#9CA3AF]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </header>

      <main className="mx-auto max-w-[1400px] px-6 py-8">
        {view === 'workbench' && (
          <div className="space-y-8">
            {/* Compact Header Row */}
            <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#242830] pb-6">
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-[#F3F4F6] text-balance">
                  NordVPN Chromium Extension &amp; Per-Website Focus Router
                </h1>
                <p className="mt-1.5 max-w-2xl text-sm text-[#9CA3AF]">
                  Live Manifest V3 extension workbench modeled after SwiftTunnel v7 — search live NordVPN servers by
                  location or #code, focus VPN strictly onto chosen websites, route individual sites to different
                  countries, and enforce Cloudflare 1.1.1.1 or Google 8.8.8.8 DoH.
                </p>
              </div>
              <div className="text-xs text-[#9CA3AF]">
                <span>Chromium MV3</span>
                <span className="mx-2 text-[#242830]">·</span>
                <span>Rust WASM + Tokio Helper</span>
                <span className="mx-2 text-[#242830]">·</span>
                <span>Secret-Free JSON</span>
              </div>
            </div>

            {/* 5-Column Tabular Summary & Kill Switch Strip */}
            <div className="grid grid-cols-2 divide-y divide-[#242830] rounded-lg border border-[#242830] bg-[#131518] md:grid-cols-5 md:divide-x md:divide-y-0">
              <div className="p-4">
                <div className="text-xs text-[#9CA3AF]">Tunnel Status</div>
                <div
                  className={`mt-1 font-mono text-sm font-semibold ${
                    killSwitchTripped
                      ? 'text-[#EF4444]'
                      : state.connected
                        ? 'text-[#22C55E]'
                        : 'text-[#9CA3AF]'
                  }`}
                >
                  {killSwitchTripped
                    ? 'BLOCKED · Kill Switch'
                    : `${state.connected ? 'Active' : 'Standby'} · ${
                        state.transportMode === 'rust_wireguard_helper' ? 'Rust WG' : 'HTTPS :89'
                      }`}
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs text-[#9CA3AF]">Primary Exit Node</div>
                <div className="mt-1 truncate font-mono text-sm font-semibold tabular-nums text-[#38BDF8]">
                  {state.activeServer
                    ? `${state.activeServer.countryCode} ${state.activeServer.serverCode} (${state.activeServer.loadPercent}%)`
                    : 'Loading live nodes...'}
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs text-[#9CA3AF]">Website Routing</div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[#F3F4F6]">
                  {state.siteRoutingMode === 'focus_only'
                    ? `Focus Only (${state.focusRules.filter((r) => r.enabled).length} sites)`
                    : state.siteRoutingMode === 'exclude'
                      ? `Exclude (${state.excludedDomains.length} sites)`
                      : 'All Websites'}
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs text-[#9CA3AF]">Active DoH Resolver</div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-[#F59E0B]">
                  {activeDoh.label} ({activeDoh.primary})
                  {heartbeat.latest?.doh.latencyMs !== null && heartbeat.latest
                    ? ` · ${heartbeat.latest.doh.latencyMs}ms`
                    : ''}
                </div>
              </div>
              <div className="col-span-2 flex items-center justify-between gap-3 p-4 md:col-span-1">
                <div>
                  <div className="flex items-center gap-1.5 text-xs text-[#9CA3AF]">
                    <ShieldAlert
                      className={`h-3.5 w-3.5 ${state.killSwitchEnabled ? 'text-[#EF4444]' : 'text-[#6B7280]'}`}
                    />
                    <span>Kill Switch</span>
                  </div>
                  <div
                    className={`mt-1 font-mono text-xs font-semibold ${
                      killSwitchTripped
                        ? 'text-[#EF4444]'
                        : state.killSwitchEnabled
                          ? 'text-[#22C55E]'
                          : 'text-[#6B7280]'
                    }`}
                  >
                    {killSwitchTripped ? 'ENGAGED (Locked)' : state.killSwitchEnabled ? 'Armed (Fail-Closed)' : 'Off'}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={state.killSwitchEnabled}
                  onClick={() => {
                    const next = !state.killSwitchEnabled;
                    updateState({ killSwitchEnabled: next, tunnelHealthy: true });
                    notify(
                      next
                        ? 'Kill Switch armed — blocks all traffic if VPN or proxy drops'
                        : 'Kill Switch disabled'
                    );
                  }}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
                    state.killSwitchEnabled
                      ? 'border-[#EF4444] bg-[#EF4444]/85'
                      : 'border-[#242830] bg-[#0B0C0E]'
                  }`}
                  aria-label="Toggle Kill Switch"
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-[#F3F4F6] transition-transform ${
                      state.killSwitchEnabled ? 'translate-x-5' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </div>

            {/* Primary 2-Column Workbench Split */}
            <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[400px_1fr]">
              {/* Left Column: Simulated Chrome Tab Bar + Authentic 380px Extension Popup */}
              <div className="space-y-4">
                {/* Simulated Active Browser Tab */}
                <div className="rounded-lg border border-[#242830] bg-[#131518] p-3.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[#9CA3AF]">Simulated Active Browser Tab</span>
                    <span
                      className={`font-mono text-[11px] font-semibold ${
                        currentTabTrace.action === 'BLOCKED'
                          ? 'text-[#EF4444]'
                          : currentTabTrace.action === 'PROXY'
                            ? 'text-[#22C55E]'
                            : 'text-[#9CA3AF]'
                      }`}
                    >
                      {currentTabTrace.action} → {currentTabTrace.exitLabel}
                    </span>
                  </div>
                  <input
                    type="text"
                    value={simulatedTabUrl}
                    onChange={(e) => setSimulatedTabUrl(e.target.value)}
                    className="mt-2 w-full rounded-md border border-[#242830] bg-[#0B0C0E] px-3 py-1.5 font-mono text-xs text-[#F3F4F6] focus:border-[#38BDF8] focus:outline-none"
                  />
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {['netflix.com', 'bbc.co.uk', 'hotstar.com', 'github.com', '192.168.1.1'].map((site) => (
                      <button
                        key={site}
                        onClick={() => setSimulatedTabUrl(`https://${site}`)}
                        className="rounded border border-[#242830] bg-[#1B1E23] px-2 py-1 font-mono text-[10.5px] text-[#9CA3AF] hover:border-[#38BDF8] hover:text-[#F3F4F6]"
                      >
                        {site}
                      </button>
                    ))}
                  </div>
                </div>

                <ExtensionPopup
                  state={state}
                  countries={countries}
                  recommendations={recommendations}
                  loadingServers={loadingServers}
                  simulatedTabUrl={simulatedTabUrl}
                  siteChecks={siteChecks}
                  verifyingSite={verifyingSite}
                  onUpdateState={updateState}
                  onSelectServer={handleSelectServer}
                  onHopLowerLoad={handleHopLowerLoad}
                  onApplyProfile={handleApplyProfile}
                  onOpenImportExport={(m) => setModalMode(m)}
                  onAssignSiteCountry={handleAssignSiteCountry}
                  onVerifyFocusedSite={handleVerifyFocusedSite}
                  onNotify={notify}
                />
              </div>

              {/* Right Column: D3 Routing Visualization + Live Compiled Chrome PAC Script + Per-Website Table */}
              <div className="space-y-6">
                <RoutingVisualizationCard
                  state={state}
                  siteChecks={siteChecks}
                  onSelectDomain={(domain) => setSimulatedTabUrl(`https://${domain}`)}
                />

                {/* Live Compiled Chrome PAC Script */}
                <section className="overflow-hidden rounded-lg border border-[#242830] bg-[#131518]">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#242830] px-5 py-4">
                    <div>
                      <h2 className="text-sm font-semibold text-[#F3F4F6]">
                        Compiled Chrome PAC Script (chrome.proxy.settings)
                      </h2>
                      <p className="mt-0.5 text-xs text-[#9CA3AF]">
                        Regenerates deterministically on every website focus, country pin, or LAN bypass change.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={handleCopyPac}
                        className="inline-flex items-center gap-1.5 rounded-md border border-[#242830] bg-[#1B1E23] px-3 py-1.5 text-xs font-medium text-[#F3F4F6] hover:border-[#38BDF8] whitespace-nowrap"
                      >
                        {copiedPac ? <Check className="h-3.5 w-3.5 text-[#22C55E]" /> : <Copy className="h-3.5 w-3.5" />}
                        {copiedPac ? 'Copied' : 'Copy PAC'}
                      </button>
                      <button
                        onClick={handleDownloadPac}
                        className="inline-flex items-center gap-1.5 rounded-md border border-[#242830] bg-[#1B1E23] px-3 py-1.5 text-xs font-medium text-[#F3F4F6] hover:border-[#38BDF8] whitespace-nowrap"
                      >
                        <Download className="h-3.5 w-3.5" />
                        .pac
                      </button>
                    </div>
                  </div>
                  <div className="max-h-[300px] overflow-auto bg-[#0B0C0E] p-5">
                    <pre className="font-mono text-xs leading-relaxed text-[#D1D5DB]">
                      <code>{pacScript}</code>
                    </pre>
                  </div>
                </section>

                {/* Active Per-Website Focus & Multi-Country Table with Live Verifier */}
                <section className="overflow-hidden rounded-lg border border-[#242830] bg-[#131518]">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#242830] px-5 py-4">
                    <div>
                      <h2 className="text-sm font-semibold text-[#F3F4F6]">
                        Per-Website Focus &amp; Live Proxy Verification
                      </h2>
                      <p className="mt-0.5 text-xs text-[#9CA3AF]">
                        Verify that each focused website&apos;s NordVPN <code className="font-mono text-[#38BDF8]">*.proxy.nordvpn.com:89</code> TLS
                        handshake and HTTPS endpoint are live and reachable.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={handleVerifyAllFocusedSites}
                        disabled={verifyingAll || verifyingSite !== null}
                        className="inline-flex items-center gap-1.5 rounded-md bg-[#38BDF8] px-3 py-1.5 text-xs font-semibold text-[#061A24] transition-opacity hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
                      >
                        {verifyingAll ? (
                          <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Check className="h-3.5 w-3.5" />
                        )}
                        {verifyingAll ? 'Verifying...' : 'Verify All Sites'}
                      </button>
                      <button
                        onClick={() => setModalMode('sites')}
                        className="inline-flex items-center gap-1.5 rounded-md border border-[#242830] bg-[#1B1E23] px-3 py-1.5 text-xs font-medium text-[#F3F4F6] hover:border-[#38BDF8] whitespace-nowrap"
                      >
                        Import / Export
                      </button>
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-[#242830] text-[#9CA3AF]">
                          <th className="px-5 py-3 font-medium">Website</th>
                          <th className="px-4 py-3 font-medium">Assigned Proxy (:89)</th>
                          <th className="px-4 py-3 font-medium">Live Verification</th>
                          <th className="px-5 py-3 text-right font-medium">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#242830]/70">
                        {state.focusRules.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="px-5 py-6 text-center text-[#9CA3AF]">
                              No focused websites configured. Add websites in the Sites tab or import a list.
                            </td>
                          </tr>
                        ) : (
                          state.focusRules.map((rule) => {
                            const clean = normalizeDomain(rule.domain)?.replace(/^\*\./, '') || rule.domain;
                            const trace = evaluateRouteForUrl(state, `https://${clean}`);
                            const check = siteChecks[clean];
                            const isChecking = verifyingSite === clean;
                            return (
                              <tr key={rule.id} className="hover:bg-[#1B1E23]/50">
                                <td className="px-5 py-3">
                                  <div className="font-mono font-medium text-[#F3F4F6]">{rule.domain}</div>
                                  <div className="text-[11px] text-[#9CA3AF]">
                                    {rule.enabled ? 'Enabled' : 'Paused'} ·{' '}
                                    {rule.pinnedHostname
                                      ? `${rule.countryName} ${rule.pinnedServerCode}`
                                      : `Default (${state.activeServer?.countryCode || 'Auto'})`}
                                  </div>
                                </td>
                                <td className="px-4 py-3 font-mono text-[#38BDF8]">{trace.proxyDirective}</td>
                                <td className="px-4 py-3 font-mono tabular-nums">
                                  {isChecking ? (
                                    <span className="text-[#38BDF8]">Probing TLS :89 &amp; HTTPS...</span>
                                  ) : check ? (
                                    check.ok ? (
                                      <span className="text-[#22C55E]">
                                        Working · TLS {check.proxyCheck.latencyMs}ms · HTTP {check.siteCheck.httpStatus}
                                      </span>
                                    ) : (
                                      <span className="text-[#EF4444]">{check.summary}</span>
                                    )
                                  ) : (
                                    <span className="text-[#6B7280]">Not tested yet</span>
                                  )}
                                </td>
                                <td className="px-5 py-3 text-right">
                                  <div className="inline-flex items-center gap-3">
                                    <button
                                      onClick={() =>
                                        handleVerifyFocusedSite(
                                          rule.domain,
                                          rule.pinnedProxyHostname,
                                          rule.pinnedHostname
                                        )
                                      }
                                      disabled={isChecking}
                                      className="font-semibold text-[#38BDF8] hover:underline disabled:opacity-50"
                                    >
                                      Verify
                                    </button>
                                    <button
                                      onClick={() => setSimulatedTabUrl(`https://${clean}`)}
                                      className="inline-flex items-center gap-1 text-[#9CA3AF] hover:text-[#F3F4F6]"
                                    >
                                      Tab
                                      <ExternalLink className="h-3 w-3" />
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            </div>
          </div>
        )}

        {view === 'agent' && <AgentHubView />}
        {view === 'tester' && <RouteTesterView state={state} />}
        {view === 'rust' && <RustCoreView />}
        {view === 'install' && (
          <InstallGuideView
            onDownloadExtension={handleDownloadExtension}
            downloading={downloadingZip}
          />
        )}
      </main>

      {modalMode && (
        <ImportExportModal
          mode={modalMode}
          state={state}
          onClose={() => setModalMode(null)}
          onImportDomains={handleImportDomains}
          onImportConfig={handleImportConfig}
        />
      )}

      {toast && (
        <div
          role="status"
          className="fixed right-6 bottom-6 z-50 rounded-md border border-[#38BDF8]/60 bg-[#131518] px-4 py-2.5 text-xs font-medium text-[#F3F4F6] shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
}

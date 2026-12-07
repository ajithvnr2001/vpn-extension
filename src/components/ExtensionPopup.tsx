import React, { useEffect, useState } from 'react';
import {
  ArrowRightLeft,
  Check,
  Download,
  Flame,
  Globe,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  SlidersHorizontal,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  AppConfigState,
  ConnectionModeId,
  DnsPresetId,
  FocusedSiteCheckResult,
  LeakCheckReport,
  NordCountry,
  NordServer,
  SavedProfile,
  ServerPingResult,
  SiteRoutingModeId,
} from '../types/vpn';
import {
  extractHostnameFromUrl,
  isKillSwitchTripped,
  isValidCustomDohUrl,
  normalizeDomain,
  resolveEffectiveDoh,
  searchServers,
  toNordProxyHostname,
} from '../lib/vpnEngine';
import { getLatencyHexColor, ServerLatencyHeatmap } from './ServerLatencyHeatmap';

type PopupTab = 'tunnel' | 'servers' | 'sites' | 'tools';

interface ExtensionPopupProps {
  state: AppConfigState;
  countries: NordCountry[];
  recommendations: NordServer[];
  loadingServers: boolean;
  simulatedTabUrl: string;
  siteChecks: Record<string, FocusedSiteCheckResult>;
  verifyingSite: string | null;
  onUpdateState: (patch: Partial<AppConfigState>) => void;
  onSelectServer: (server: NordServer, connectNow?: boolean) => void;
  onHopLowerLoad: () => void;
  onApplyProfile: (profile: SavedProfile) => void;
  onOpenImportExport: (mode: 'sites' | 'backup') => void;
  onAssignSiteCountry: (ruleId: string, countryId: number | null) => void;
  onVerifyFocusedSite: (domain: string, pinnedProxyHostname?: string, pinnedHostname?: string) => void;
  onNotify: (msg: string) => void;
}

export function ExtensionPopup({
  state,
  countries,
  recommendations,
  loadingServers,
  simulatedTabUrl,
  siteChecks,
  verifyingSite,
  onUpdateState,
  onSelectServer,
  onHopLowerLoad,
  onApplyProfile,
  onOpenImportExport,
  onAssignSiteCountry,
  onVerifyFocusedSite,
  onNotify,
}: ExtensionPopupProps) {
  const [tab, setTab] = useState<PopupTab>('tunnel');

  // Servers tab state
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCountryFilter, setSelectedCountryFilter] = useState<number>(0);
  const [serverTech, setServerTech] = useState<'proxy_ssl' | 'wireguard_udp'>('proxy_ssl');
  const [searchResults, setSearchResults] = useState<NordServer[]>([]);
  const [totalIndexed, setTotalIndexed] = useState<number>(0);
  const [searching, setSearching] = useState(false);
  const [showHeatmap, setShowHeatmap] = useState(false);
  const [serverPings, setServerPings] = useState<Record<string, ServerPingResult>>({});
  const [pingingServers, setPingingServers] = useState(false);

  // Sites tab state
  const [siteInput, setSiteInput] = useState('');
  const [siteError, setSiteError] = useState('');

  // Tools tab state
  const [tokenInput, setTokenInput] = useState('');
  const [verifyingToken, setVerifyingToken] = useState(false);
  const [tokenError, setTokenError] = useState('');
  const [customDohDraft, setCustomDohDraft] = useState(state.customDohUrl);
  const [dohError, setDohError] = useState('');
  const [leakReport, setLeakReport] = useState<LeakCheckReport | null>(null);
  const [leakLoading, setLeakLoading] = useState(false);

  useEffect(() => {
    setCustomDohDraft(state.customDohUrl);
  }, [state.customDohUrl]);

  // Run live NordVPN server search when query, country filter, or protocol changes
  useEffect(() => {
    if (tab !== 'servers') return;
    let active = true;
    const trimmed = searchQuery.trim();
    const timer = setTimeout(async () => {
      if (!trimmed && selectedCountryFilter === 0 && serverTech === 'proxy_ssl') {
        setSearchResults(recommendations);
        setTotalIndexed(0);
        return;
      }
      setSearching(true);
      try {
        const params = new URLSearchParams({ tech: serverTech });
        if (trimmed) params.set('q', trimmed);
        if (selectedCountryFilter > 0) params.set('countryId', String(selectedCountryFilter));
        const endpoint =
          trimmed.length > 0
            ? `/api/nord/servers?${params.toString()}`
            : `/api/nord/recommendations?${params.toString()}&limit=30`;
        const resp = await fetch(endpoint);
        const data = await resp.json();
        if (!active) return;
        const rawList: NordServer[] = Array.isArray(data.servers) ? data.servers : [];
        const ranked = trimmed ? searchServers(rawList, trimmed, 40) : rawList;
        setSearchResults(ranked);
        setTotalIndexed(Number(data.totalIndexed || rawList.length));
      } catch {
        if (active) setSearchResults([]);
      } finally {
        if (active) setSearching(false);
      }
    }, 240);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [tab, searchQuery, selectedCountryFilter, serverTech, recommendations]);

  const runServerBatchPing = async (list: NordServer[]) => {
    const hosts = list
      .slice(0, 18)
      .map((s) => toNordProxyHostname(s.hostname, s.proxyHostname))
      .filter((h) => h.endsWith('.proxy.nordvpn.com'));
    if (hosts.length === 0) return;
    setPingingServers(true);
    try {
      const resp = await fetch('/api/servers/ping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ proxyHostnames: hosts }),
      });
      const data = await resp.json();
      if (resp.ok && data.pings) {
        setServerPings((prev) => ({ ...prev, ...data.pings }));
      }
    } catch {
      // Ignore transient ping errors
    } finally {
      setPingingServers(false);
    }
  };

  // Automatically ping visible servers whenever heatmap overlay opens or server list changes while heatmap is open
  useEffect(() => {
    if (tab !== 'servers' || !showHeatmap || searchResults.length === 0) return;
    const unprobed = searchResults
      .slice(0, 18)
      .filter((s) => !serverPings[toNordProxyHostname(s.hostname, s.proxyHostname)]);
    if (unprobed.length > 0) {
      void runServerBatchPing(searchResults);
    }
  }, [tab, showHeatmap, searchResults]);

  const activeDoh = resolveEffectiveDoh(state.connectionMode, state.dnsPreset, state.customDohUrl);
  const activeTabHost = extractHostnameFromUrl(simulatedTabUrl);
  const isDnsOnly = state.connectionMode === 'cf_only' || state.connectionMode === 'google_only';
  const killSwitchTripped = isKillSwitchTripped(state);
  const primaryFocusDomain = state.focusRules.find((r) => r.enabled)?.domain || 'ipinfo.io';
  const primaryFocusRule = state.focusRules.find((r) => r.enabled);
  const primaryFocusCheck = siteChecks[primaryFocusDomain.replace(/^\*\./, '')];

  const handleAddWebsite = (raw: string) => {
    setSiteError('');
    const norm = normalizeDomain(raw);
    if (!norm) {
      setSiteError('Enter a valid website domain (e.g. netflix.com or *.bbc.co.uk)');
      return;
    }

    if (state.siteRoutingMode === 'exclude') {
      if (state.excludedDomains.includes(norm)) {
        setSiteError(`${norm} is already excluded.`);
        return;
      }
      onUpdateState({ excludedDomains: [norm, ...state.excludedDomains] });
      onNotify(`Added ${norm} to Exclude list`);
      setSiteInput('');
      return;
    }

    if (state.focusRules.some((r) => r.domain === norm)) {
      setSiteError(`${norm} is already in Focus rules.`);
      return;
    }
    const nextRule = {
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
    };
    onUpdateState({ focusRules: [nextRule, ...state.focusRules] });
    onNotify(`Focused VPN on ${norm}`);
    setSiteInput('');
  };

  const handleVerifyToken = async () => {
    setTokenError('');
    if (tokenInput.trim().length < 16) {
      setTokenError('NordVPN Access Token must be at least 16 characters.');
      return;
    }
    setVerifyingToken(true);
    try {
      const resp = await fetch('/api/nord/credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: tokenInput.trim() }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setTokenError(data.error || 'Token verification failed');
        return;
      }
      setTokenInput('');
      onUpdateState({
        credentials: {
          verified: true,
          maskedUser: data.maskedUser,
          hasProxyCredentials: Boolean(data.hasProxyCredentials),
          hasWireGuardKey: Boolean(data.hasWireGuardKey),
          verifiedAt: data.verifiedAt,
        },
      });
      onNotify('NordVPN API token verified');
    } catch (err) {
      setTokenError(err instanceof Error ? err.message : 'Network error');
    } finally {
      setVerifyingToken(false);
    }
  };

  const handleSaveCustomDoh = () => {
    setDohError('');
    const trimmed = customDohDraft.trim();
    if (!trimmed) {
      onUpdateState({ customDohUrl: '', dnsPreset: 'mode_default' });
      onNotify('Cleared Custom DoH endpoint');
      return;
    }
    if (!isValidCustomDohUrl(trimmed)) {
      setDohError('Use a valid public HTTPS DoH URL (e.g. https://dns.nextdns.io/dns-query).');
      return;
    }
    onUpdateState({ customDohUrl: trimmed, dnsPreset: 'custom' });
    onNotify('Saved Custom DoH resolver');
  };

  const handleRunLeakCheck = async () => {
    setLeakLoading(true);
    try {
      const preset =
        state.dnsPreset === 'mode_default'
          ? state.connectionMode === 'google_vpn' || state.connectionMode === 'google_only'
            ? 'google'
            : 'cloudflare'
          : state.dnsPreset;
      const resp = await fetch('/api/leak-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preset,
          customDohUrl: state.customDohUrl,
          domain: 'cloudflare.com',
        }),
      });
      const data = await resp.json();
      if (resp.ok) {
        setLeakReport(data);
        onNotify('IP & DoH leak verification complete');
      } else {
        onNotify(data.error || 'Leak check failed');
      }
    } finally {
      setLeakLoading(false);
    }
  };

  const toggleFavoriteCountry = (countryId: number) => {
    const exists = state.favoriteCountryIds.includes(countryId);
    const next = exists
      ? state.favoriteCountryIds.filter((id) => id !== countryId)
      : [...state.favoriteCountryIds, countryId];
    onUpdateState({ favoriteCountryIds: next });
  };

  const activeProxyHost = state.activeServer
    ? toNordProxyHostname(state.activeServer.hostname, state.activeServer.proxyHostname)
    : '';

  return (
    <div className="flex h-[610px] w-full max-w-[386px] flex-col overflow-hidden rounded-lg border border-[#242830] bg-[#0B0C0E]">
      {/* Popup Top Bar */}
      <div className="flex items-center justify-between border-b border-[#242830] bg-[#131518] px-4 py-3">
        <span className="text-sm font-bold tracking-tight text-[#F3F4F6]">SwiftTunnel</span>
        <span
          className={`font-mono text-xs font-medium ${
            killSwitchTripped
              ? 'text-[#EF4444]'
              : state.connected
                ? isDnsOnly
                  ? 'text-[#F59E0B]'
                  : 'text-[#22C55E]'
                : 'text-[#9CA3AF]'
          }`}
        >
          {killSwitchTripped
            ? 'Kill Switch Locked'
            : state.connected
              ? isDnsOnly
                ? 'DNS Active'
                : 'Protected'
              : 'Standby'}
        </span>
      </div>

      {/* Scrollable Tab Viewport */}
      <div className="flex-1 overflow-y-auto px-4 py-4">
        {/* ================= TAB 1: TUNNEL ================= */}
        {tab === 'tunnel' && (
          <div className="space-y-4">
            {/* Active Node & Power Action */}
            <div className="rounded-lg border border-[#242830] bg-[#131518] p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-[#F3F4F6]">
                    {state.activeServer?.name || 'Auto Recommended Node'}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums text-[#9CA3AF]">
                    <span>{state.activeServer?.cityName || state.activeServer?.countryName || 'Global'}</span>
                    <span aria-hidden="true">·</span>
                    <span className="text-[#38BDF8]">
                      {state.transportMode === 'rust_wireguard_helper' ? 'Rust WG' : 'HTTPS :89'}
                    </span>
                    {state.activeServer && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{state.activeServer.loadPercent}% load</span>
                      </>
                    )}
                  </div>
                </div>
                <button
                  onClick={() =>
                    onUpdateState({
                      connected: !state.connected,
                      tunnelHealthy: !state.connected ? true : state.tunnelHealthy,
                    })
                  }
                  className={`shrink-0 rounded-md px-4 py-2 text-xs font-bold transition-colors whitespace-nowrap ${
                    killSwitchTripped
                      ? 'bg-[#EF4444] text-[#FEF2F2] hover:bg-[#DC2626]'
                      : state.connected
                        ? 'bg-[#22C55E] text-[#052E16] hover:bg-[#16A34A]'
                        : 'bg-[#38BDF8] text-[#061A24] hover:bg-[#0EA5E9]'
                  }`}
                >
                  {state.connected ? 'Disconnect' : 'Connect'}
                </button>
              </div>

              <div className="mt-3 flex items-center justify-between border-t border-[#242830] pt-3 text-[11px] text-[#9CA3AF]">
                <span className="truncate font-mono tabular-nums">
                  {activeProxyHost ? `${activeProxyHost}:89` : 'Select server in Servers tab'}
                </span>
                <button
                  onClick={onHopLowerLoad}
                  className="inline-flex items-center gap-1 font-medium text-[#38BDF8] transition-opacity hover:opacity-80 whitespace-nowrap"
                >
                  <ArrowRightLeft className="h-3 w-3" />
                  Hop Lower Load
                </button>
              </div>
            </div>

            {/* Routing Mode: VPN Only + 4 Hybrid/DNS modes */}
            <div className="space-y-2">
              <div className="text-xs font-medium text-[#9CA3AF]">Routing Mode</div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  onClick={() => onUpdateState({ connectionMode: 'vpn_only' })}
                  className={`col-span-2 rounded-md border px-3 py-2 text-left text-xs font-semibold transition-colors whitespace-nowrap ${
                    state.connectionMode === 'vpn_only'
                      ? 'border-[#38BDF8] bg-[#1B1E23] text-[#22C55E]'
                      : 'border-[#242830] bg-[#131518] text-[#9CA3AF] hover:border-[#353B47] hover:text-[#F3F4F6]'
                  }`}
                >
                  VPN Only (No DNS Override)
                </button>
                {(
                  [
                    { id: 'cf_vpn', label: '1.1.1.1 + VPN', accent: 'text-[#F59E0B]' },
                    { id: 'google_vpn', label: '8.8.8.8 + VPN', accent: 'text-[#60A5FA]' },
                    { id: 'cf_only', label: '1.1.1.1 Only', accent: 'text-[#F59E0B]' },
                    { id: 'google_only', label: '8.8.8.8 Only', accent: 'text-[#60A5FA]' },
                  ] as { id: ConnectionModeId; label: string; accent: string }[]
                ).map((m) => {
                  const active = state.connectionMode === m.id;
                  return (
                    <button
                      key={m.id}
                      onClick={() => onUpdateState({ connectionMode: m.id })}
                      className={`rounded-md border px-3 py-2 text-left text-xs font-semibold transition-colors whitespace-nowrap ${
                        active
                          ? 'border-[#38BDF8] bg-[#1B1E23] text-[#F3F4F6]'
                          : 'border-[#242830] bg-[#131518] text-[#9CA3AF] hover:border-[#353B47] hover:text-[#F3F4F6]'
                      }`}
                    >
                      <span className={active ? m.accent : ''}>{m.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Live Focused Site Connectivity Check */}
            <div className="space-y-1.5">
              <button
                onClick={() =>
                  onVerifyFocusedSite(
                    primaryFocusDomain,
                    primaryFocusRule?.pinnedProxyHostname,
                    primaryFocusRule?.pinnedHostname
                  )
                }
                disabled={verifyingSite !== null}
                className="flex w-full items-center justify-center gap-2 rounded-md border border-[#242830] bg-[#1B1E23] py-2 text-xs font-semibold text-[#F3F4F6] transition-colors hover:border-[#38BDF8] disabled:opacity-50"
              >
                {verifyingSite === primaryFocusDomain.replace(/^\*\./, '') ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin text-[#38BDF8]" />
                ) : (
                  <Check className="h-3.5 w-3.5 text-[#22C55E]" />
                )}
                Verify Focused Site ({primaryFocusDomain})
              </button>
              {primaryFocusCheck && (
                <div
                  className={`rounded border px-2.5 py-2 font-mono text-[10.5px] leading-relaxed ${
                    primaryFocusCheck.ok
                      ? 'border-[#22C55E]/50 bg-[#11241A] text-[#BBF7D0]'
                      : 'border-[#EF4444]/50 bg-[#2E1316] text-[#FECACA]'
                  }`}
                >
                  {primaryFocusCheck.summary}
                </div>
              )}
            </div>

            {/* DNS-over-HTTPS Preset */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[#9CA3AF]">DNS-over-HTTPS</span>
                <span className="font-mono text-[11px] text-[#38BDF8]">{activeDoh.primary}</span>
              </div>
              <div className="grid grid-cols-4 gap-1 rounded-md border border-[#242830] bg-[#131518] p-1">
                {(
                  [
                    { id: 'mode_default', label: 'Mode' },
                    { id: 'adguard', label: 'AdGuard' },
                    { id: 'quad9', label: 'Quad9' },
                    { id: 'custom', label: 'Custom' },
                  ] as { id: DnsPresetId; label: string }[]
                ).map((d) => (
                  <button
                    key={d.id}
                    onClick={() => onUpdateState({ dnsPreset: d.id })}
                    className={`rounded py-1.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      state.dnsPreset === d.id
                        ? 'bg-[#1B1E23] text-[#38BDF8]'
                        : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                    }`}
                  >
                    {d.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Transport Engine Selector */}
            <div className="space-y-2">
              <div className="text-xs font-medium text-[#9CA3AF]">Transport Backend</div>
              <div className="grid grid-cols-2 gap-1 rounded-md border border-[#242830] bg-[#131518] p-1">
                <button
                  onClick={() => onUpdateState({ transportMode: 'chrome_https_proxy' })}
                  className={`rounded py-1.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    state.transportMode === 'chrome_https_proxy'
                      ? 'bg-[#1B1E23] text-[#38BDF8]'
                      : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                  }`}
                >
                  Chrome HTTPS :89
                </button>
                <button
                  onClick={() => onUpdateState({ transportMode: 'rust_wireguard_helper' })}
                  className={`rounded py-1.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    state.transportMode === 'rust_wireguard_helper'
                      ? 'bg-[#1B1E23] text-[#38BDF8]'
                      : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                  }`}
                >
                  Rust WG Helper
                </button>
              </div>
            </div>

            {/* 1-Tap Saved Profiles */}
            <div className="space-y-2">
              <div className="text-xs font-medium text-[#9CA3AF]">1-Tap Profiles</div>
              <div className="space-y-1.5">
                {state.savedProfiles.map((prof) => (
                  <button
                    key={prof.id}
                    onClick={() => onApplyProfile(prof)}
                    className="flex w-full items-center justify-between rounded-md border border-[#242830] bg-[#131518] px-3 py-2 text-left transition-colors hover:border-[#38BDF8]"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-[#F3F4F6]">{prof.name}</div>
                      <div className="font-mono text-[10.5px] text-[#9CA3AF]">
                        {prof.countryCode || 'DNS'} · {prof.dnsPreset} · {prof.siteRoutingMode}
                      </div>
                    </div>
                    <span className="shrink-0 text-[11px] font-semibold text-[#38BDF8]">Apply</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ================= TAB 2: SERVERS ================= */}
        {tab === 'servers' && (
          <div className="space-y-3">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[#6B7280]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Country, city, #13084, #12790-12792, us13084"
                className="w-full rounded-md border border-[#242830] bg-[#131518] py-2 pr-3 pl-8 text-xs text-[#F3F4F6] placeholder-[#6B7280] focus:border-[#38BDF8] focus:outline-none"
              />
            </div>

            <div className="flex gap-2">
              <select
                value={selectedCountryFilter}
                onChange={(e) => setSelectedCountryFilter(Number(e.target.value))}
                className="flex-1 rounded-md border border-[#242830] bg-[#131518] px-2.5 py-1.5 text-xs text-[#F3F4F6] focus:border-[#38BDF8] focus:outline-none"
              >
                <option value={0}>All {countries.length || 118}+ Countries</option>
                {countries.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.code})
                  </option>
                ))}
              </select>

              <div className="flex rounded-md border border-[#242830] bg-[#131518] p-0.5">
                <button
                  onClick={() => setServerTech('proxy_ssl')}
                  className={`rounded px-2 py-1 text-[11px] font-semibold whitespace-nowrap ${
                    serverTech === 'proxy_ssl' ? 'bg-[#1B1E23] text-[#38BDF8]' : 'text-[#9CA3AF]'
                  }`}
                >
                  SSL :89
                </button>
                <button
                  onClick={() => setServerTech('wireguard_udp')}
                  className={`rounded px-2 py-1 text-[11px] font-semibold whitespace-nowrap ${
                    serverTech === 'wireguard_udp' ? 'bg-[#1B1E23] text-[#38BDF8]' : 'text-[#9CA3AF]'
                  }`}
                >
                  NordLynx
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-[#9CA3AF]">
              <span>
                {searching || loadingServers
                  ? 'Querying api.nordvpn.com...'
                  : `${searchResults.length} nodes${totalIndexed > searchResults.length ? ` of ${totalIndexed}` : ''}`}
              </span>
              <button
                type="button"
                onClick={() => setShowHeatmap((v) => !v)}
                className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[10.5px] font-semibold transition-colors whitespace-nowrap ${
                  showHeatmap
                    ? 'border-[#38BDF8] bg-[#13222E] text-[#38BDF8]'
                    : 'border-[#242830] bg-[#131518] text-[#D1D5DB] hover:border-[#38BDF8]'
                }`}
              >
                <Flame className="h-3 w-3 text-[#F59E0B]" />
                {showHeatmap ? 'Hide Heatmap' : 'Latency Heatmap'}
              </button>
            </div>

            {/* D3 Server Latency Heatmap Overlay */}
            {showHeatmap && (
              <ServerLatencyHeatmap
                servers={searchResults}
                pings={serverPings}
                pinging={pingingServers}
                activeHostname={state.activeServer?.hostname}
                onRefreshPings={() => void runServerBatchPing(searchResults)}
                onSelectServer={(srv) => {
                  onSelectServer(srv, true);
                  setShowHeatmap(false);
                  setTab('tunnel');
                }}
                onClose={() => setShowHeatmap(false)}
              />
            )}

            <div className="space-y-1.5">
              {searching || loadingServers ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-12 animate-pulse rounded-md border border-[#242830] bg-[#131518]"
                  />
                ))
              ) : searchResults.length === 0 ? (
                <div className="rounded-md border border-[#242830] bg-[#131518] p-4 text-center text-xs text-[#9CA3AF]">
                  No servers matched “{searchQuery}”. Try a country name, city, or #code.
                </div>
              ) : (
                searchResults.map((srv) => {
                  const isActive = state.activeServer?.hostname === srv.hostname;
                  const isFav = state.favoriteCountryIds.includes(srv.countryId);
                  const proxyHost = toNordProxyHostname(srv.hostname, srv.proxyHostname);
                  const ping = serverPings[proxyHost];
                  const pingColor = getLatencyHexColor(ping?.ok ? ping.latencyMs : null);
                  return (
                    <div
                      key={`${srv.id}-${srv.hostname}`}
                      className={`flex items-center justify-between gap-2 rounded-md border px-3 py-2 transition-colors ${
                        isActive
                          ? 'border-[#38BDF8] bg-[#13222E]/60'
                          : 'border-[#242830] bg-[#131518] hover:border-[#353B47]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-semibold text-[#F3F4F6]">{srv.name}</span>
                          {ping && (
                            <span
                              className="font-mono text-[10px] font-semibold tabular-nums"
                              style={{ color: pingColor }}
                            >
                              {ping.ok && ping.latencyMs !== null ? `${ping.latencyMs}ms` : 'timeout'}
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[10.5px] tabular-nums text-[#9CA3AF]">
                          {srv.cityName || srv.countryName} · {srv.loadPercent}% load · {srv.countryCode}
                        </div>
                      </div>
                      <button
                        onClick={() => toggleFavoriteCountry(srv.countryId)}
                        className="p-1 text-[#6B7280] hover:text-[#F59E0B]"
                        aria-label={`Favorite ${srv.countryName}`}
                      >
                        <Star className={`h-3.5 w-3.5 ${isFav ? 'fill-[#F59E0B] text-[#F59E0B]' : ''}`} />
                      </button>
                      <button
                        onClick={() => {
                          onSelectServer(srv, true);
                          setTab('tunnel');
                        }}
                        className="rounded border border-[#242830] bg-[#1B1E23] px-2.5 py-1 text-[11px] font-semibold text-[#F3F4F6] transition-colors hover:border-[#38BDF8] hover:text-[#38BDF8] whitespace-nowrap"
                      >
                        {isActive && state.connected ? 'Active' : 'Connect'}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* ================= TAB 3: SITES (FOCUS / EXCLUDE / PER-SITE COUNTRIES) ================= */}
        {tab === 'sites' && (
          <div className="space-y-3">
            {/* 3-Way Website Routing Mode */}
            <div className="grid grid-cols-3 gap-1 rounded-md border border-[#242830] bg-[#131518] p-1">
              {(
                [
                  { id: 'focus_only', label: 'Focus Only' },
                  { id: 'exclude', label: 'Exclude' },
                  { id: 'all_traffic', label: 'All Sites' },
                ] as { id: SiteRoutingModeId; label: string }[]
              ).map((m) => (
                <button
                  key={m.id}
                  onClick={() => onUpdateState({ siteRoutingMode: m.id })}
                  className={`rounded py-1.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    state.siteRoutingMode === m.id
                      ? 'bg-[#1B1E23] text-[#38BDF8]'
                      : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {/* 1-Click Focus Current Website */}
            {activeTabHost && (
              <button
                onClick={() => handleAddWebsite(activeTabHost)}
                className="flex w-full items-center justify-between rounded-md border border-[#0284C7] bg-[#13222E] px-3 py-2 text-xs font-semibold text-[#BAE6FD] transition-colors hover:bg-[#162C3C]"
              >
                <span className="truncate">
                  {state.siteRoutingMode === 'exclude' ? 'Exclude' : 'Focus'} Current Tab: {activeTabHost}
                </span>
                <Plus className="h-3.5 w-3.5 shrink-0" />
              </button>
            )}

            {/* Add Website Input */}
            <div className="flex gap-1.5">
              <input
                type="text"
                value={siteInput}
                onChange={(e) => setSiteInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleAddWebsite(siteInput);
                }}
                placeholder="Add website (e.g. netflix.com, *.bbc.co.uk)"
                className="flex-1 rounded-md border border-[#242830] bg-[#131518] px-3 py-2 text-xs text-[#F3F4F6] placeholder-[#6B7280] focus:border-[#38BDF8] focus:outline-none"
              />
              <button
                onClick={() => handleAddWebsite(siteInput)}
                className="rounded-md bg-[#1B1E23] border border-[#242830] px-3 py-2 text-xs font-semibold text-[#F3F4F6] hover:border-[#38BDF8] whitespace-nowrap"
              >
                Add
              </button>
            </div>
            {siteError && <p className="text-[11px] text-[#EF4444]">{siteError}</p>}

            {/* Website Rule List */}
            {state.siteRoutingMode === 'exclude' ? (
              <div className="space-y-1.5">
                {state.excludedDomains.length === 0 ? (
                  <div className="rounded-md border border-[#242830] bg-[#131518] p-4 text-center text-xs text-[#9CA3AF]">
                    No excluded sites. All websites route through VPN.
                  </div>
                ) : (
                  state.excludedDomains.map((dom) => (
                    <div
                      key={dom}
                      className="flex items-center justify-between rounded-md border border-[#242830] bg-[#131518] px-3 py-2"
                    >
                      <div>
                        <div className="font-mono text-xs font-medium text-[#F3F4F6]">{dom}</div>
                        <div className="text-[10.5px] text-[#9CA3AF]">Always DIRECT (Bypass VPN)</div>
                      </div>
                      <button
                        onClick={() =>
                          onUpdateState({
                            excludedDomains: state.excludedDomains.filter((d) => d !== dom),
                          })
                        }
                        className="p-1.5 text-[#6B7280] hover:text-[#EF4444]"
                        aria-label={`Remove ${dom}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            ) : (
              <div className="space-y-2">
                {state.focusRules.length === 0 ? (
                  <div className="rounded-md border border-[#242830] bg-[#131518] p-4 text-center text-xs text-[#9CA3AF]">
                    No websites focused yet. Add a domain above to connect VPN strictly on that site.
                  </div>
                ) : (
                  state.focusRules.map((rule) => {
                    const cleanDom = rule.domain.replace(/^\*\./, '');
                    const check = siteChecks[cleanDom];
                    const isChecking = verifyingSite === cleanDom;
                    return (
                      <div
                        key={rule.id}
                        className="space-y-2 rounded-md border border-[#242830] bg-[#131518] p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <label className="flex min-w-0 cursor-pointer items-center gap-2">
                            <input
                              type="checkbox"
                              checked={rule.enabled}
                              onChange={(e) =>
                                onUpdateState({
                                  focusRules: state.focusRules.map((r) =>
                                    r.id === rule.id ? { ...r, enabled: e.target.checked } : r
                                  ),
                                })
                              }
                              className="accent-[#38BDF8]"
                            />
                            <span
                              className={`truncate font-mono text-xs font-medium ${
                                rule.enabled ? 'text-[#F3F4F6]' : 'text-[#6B7280] line-through'
                              }`}
                            >
                              {rule.domain}
                            </span>
                          </label>
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() =>
                                onVerifyFocusedSite(
                                  rule.domain,
                                  rule.pinnedProxyHostname,
                                  rule.pinnedHostname
                                )
                              }
                              disabled={isChecking}
                              className="rounded border border-[#242830] bg-[#1B1E23] px-2 py-0.5 text-[10.5px] font-semibold text-[#38BDF8] hover:border-[#38BDF8] disabled:opacity-50"
                            >
                              {isChecking ? '...' : 'Test'}
                            </button>
                            <button
                              onClick={() =>
                                onUpdateState({
                                  focusRules: state.focusRules.filter((r) => r.id !== rule.id),
                                })
                              }
                              className="p-1 text-[#6B7280] hover:text-[#EF4444]"
                              aria-label={`Delete ${rule.domain}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <span className="text-[10.5px] text-[#9CA3AF] whitespace-nowrap">Exit Country:</span>
                          <select
                            value={rule.countryId ?? 0}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              onAssignSiteCountry(rule.id, val > 0 ? val : null);
                            }}
                            className="flex-1 rounded border border-[#242830] bg-[#0B0C0E] px-2 py-1 font-mono text-[11px] text-[#D1D5DB] focus:border-[#38BDF8] focus:outline-none"
                          >
                            <option value={0}>Default Tunnel ({state.activeServer?.countryCode || 'Auto'})</option>
                            {countries.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name} ({c.code})
                              </option>
                            ))}
                          </select>
                        </div>
                        {(rule.pinnedProxyHostname || rule.pinnedHostname) && (
                          <div className="font-mono text-[10.5px] text-[#38BDF8]">
                            Proxy: {rule.pinnedProxyHostname || toNordProxyHostname(rule.pinnedHostname)}:89
                          </div>
                        )}
                        {check && (
                          <div
                            className={`font-mono text-[10px] ${
                              check.ok ? 'text-[#22C55E]' : 'text-[#EF4444]'
                            }`}
                          >
                            {check.ok
                              ? `Working · TLS ${check.proxyCheck.latencyMs}ms · HTTP ${check.siteCheck.httpStatus}`
                              : check.summary}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {/* Import / Export Websites */}
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                onClick={() => onOpenImportExport('sites')}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[#242830] bg-[#131518] py-2 text-xs font-medium text-[#D1D5DB] transition-colors hover:border-[#38BDF8] hover:text-[#F3F4F6]"
              >
                <Download className="h-3.5 w-3.5" />
                Export Sites
              </button>
              <button
                onClick={() => onOpenImportExport('sites')}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[#242830] bg-[#131518] py-2 text-xs font-medium text-[#D1D5DB] transition-colors hover:border-[#38BDF8] hover:text-[#F3F4F6]"
              >
                <Upload className="h-3.5 w-3.5" />
                Import Sites
              </button>
            </div>
          </div>
        )}

        {/* ================= TAB 4: TOOLS ================= */}
        {tab === 'tools' && (
          <div className="space-y-4">
            {/* Swappable NordVPN API Access Token */}
            <div className="space-y-2 rounded-md border border-[#242830] bg-[#131518] p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#F3F4F6]">NordVPN API Access Token</span>
                {state.credentials.verified && (
                  <button
                    onClick={() =>
                      onUpdateState({
                        credentials: {
                          verified: false,
                          maskedUser: '',
                          hasProxyCredentials: false,
                          hasWireGuardKey: false,
                        },
                      })
                    }
                    className="text-[11px] text-[#EF4444] hover:underline"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="flex gap-1.5">
                <input
                  type="password"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="Paste NordVPN access token"
                  className="flex-1 rounded border border-[#242830] bg-[#0B0C0E] px-2.5 py-1.5 font-mono text-xs text-[#F3F4F6] placeholder-[#6B7280] focus:border-[#38BDF8] focus:outline-none"
                />
                <button
                  onClick={handleVerifyToken}
                  disabled={verifyingToken}
                  className="inline-flex items-center gap-1 rounded border border-[#242830] bg-[#1B1E23] px-3 py-1.5 text-xs font-semibold text-[#F3F4F6] hover:border-[#38BDF8] disabled:opacity-50 whitespace-nowrap"
                >
                  <KeyRound className="h-3 w-3" />
                  {verifyingToken ? '...' : 'Verify'}
                </button>
              </div>
              {tokenError && <p className="text-[11px] text-[#EF4444]">{tokenError}</p>}
              <div className="font-mono text-[10.5px] text-[#9CA3AF]">
                {state.credentials.verified ? (
                  <span className="text-[#22C55E]">
                    Verified ({state.credentials.maskedUser}) · SSL Proxy &amp; NordLynx ready
                  </span>
                ) : (
                  'Unverified — DNS-Only modes & server search work with zero key'
                )}
              </div>
            </div>

            {/* Custom DoH Endpoint */}
            <div className="space-y-2 rounded-md border border-[#242830] bg-[#131518] p-3">
              <div className="text-xs font-semibold text-[#F3F4F6]">Custom DoH Resolver (HTTPS)</div>
              <div className="flex gap-1.5">
                <input
                  type="url"
                  value={customDohDraft}
                  onChange={(e) => setCustomDohDraft(e.target.value)}
                  placeholder="https://dns.quad9.net:5053/dns-query"
                  className="flex-1 rounded border border-[#242830] bg-[#0B0C0E] px-2.5 py-1.5 font-mono text-[11px] text-[#F3F4F6] placeholder-[#6B7280] focus:border-[#38BDF8] focus:outline-none"
                />
                <button
                  onClick={handleSaveCustomDoh}
                  className="rounded border border-[#242830] bg-[#1B1E23] px-3 py-1.5 text-xs font-semibold text-[#F3F4F6] hover:border-[#38BDF8] whitespace-nowrap"
                >
                  Save
                </button>
              </div>
              {dohError && <p className="text-[11px] text-[#EF4444]">{dohError}</p>}
            </div>

            {/* Protection Toggles */}
            <div className="divide-y divide-[#242830] rounded-md border border-[#242830] bg-[#131518]">
              <label className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2.5 text-xs">
                <span className="flex items-center gap-1.5">
                  <ShieldAlert className={`h-3.5 w-3.5 ${state.killSwitchEnabled ? 'text-[#EF4444]' : 'text-[#6B7280]'}`} />
                  <span>Kill Switch (Block on Drop)</span>
                </span>
                <input
                  type="checkbox"
                  checked={state.killSwitchEnabled}
                  onChange={(e) => {
                    onUpdateState({ killSwitchEnabled: e.target.checked, tunnelHealthy: true });
                    onNotify(
                      e.target.checked
                        ? 'Kill Switch armed — all traffic blocks if tunnel drops'
                        : 'Kill Switch disabled'
                    );
                  }}
                  className="accent-[#EF4444]"
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between px-3 py-2.5 text-xs">
                <span>WebRTC IP Leak Shield</span>
                <input
                  type="checkbox"
                  checked={state.webRtcLeakShield}
                  onChange={(e) => onUpdateState({ webRtcLeakShield: e.target.checked })}
                  className="accent-[#38BDF8]"
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between px-3 py-2.5 text-xs">
                <span>LAN / RFC-1918 Bypass</span>
                <input
                  type="checkbox"
                  checked={state.lanBypassEnabled}
                  onChange={(e) => onUpdateState({ lanBypassEnabled: e.target.checked })}
                  className="accent-[#38BDF8]"
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between px-3 py-2.5 text-xs">
                <span>Auto-Failover Lower Load</span>
                <input
                  type="checkbox"
                  checked={state.autoFailoverEnabled}
                  onChange={(e) => onUpdateState({ autoFailoverEnabled: e.target.checked })}
                  className="accent-[#38BDF8]"
                />
              </label>
            </div>

            {/* Live IP & DoH Leak Check */}
            <div className="space-y-2 rounded-md border border-[#242830] bg-[#131518] p-3">
              <button
                onClick={handleRunLeakCheck}
                disabled={leakLoading}
                className="flex w-full items-center justify-center gap-2 rounded-md border border-[#242830] bg-[#1B1E23] py-2 text-xs font-semibold text-[#F3F4F6] transition-colors hover:border-[#38BDF8] disabled:opacity-50"
              >
                {leakLoading ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5 text-[#22C55E]" />
                )}
                {leakLoading ? 'Verifying 1.1.1.1 Trace & DoH...' : 'Run IP & DoH Leak Check'}
              </button>

              {leakReport ? (
                <div className="space-y-1 rounded bg-[#0B0C0E] p-2.5 font-mono text-[10.5px] tabular-nums text-[#D1D5DB]">
                  <div>
                    IP: <span className="text-[#38BDF8]">{leakReport.trace.ip}</span> ({leakReport.trace.loc} · POP{' '}
                    {leakReport.trace.colo})
                  </div>
                  <div>
                    TLS: {leakReport.trace.tls} · WebRTC Shield:{' '}
                    <span className={state.webRtcLeakShield ? 'text-[#22C55E]' : 'text-[#F59E0B]'}>
                      {state.webRtcLeakShield ? 'Locked' : 'Off'}
                    </span>
                  </div>
                  <div>
                    DoH: {leakReport.doh.label} ·{' '}
                    <span className={leakReport.doh.ok ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                      {leakReport.doh.ok ? `OK (${leakReport.doh.latencyMs}ms)` : leakReport.doh.error || 'Failed'}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="font-mono text-[10.5px] text-[#6B7280]">
                  Probes 1.1.1.1/cdn-cgi/trace + active DoH resolver live.
                </p>
              )}
            </div>

            {/* Secret-Free Full Config Backup */}
            <button
              onClick={() => onOpenImportExport('backup')}
              className="flex w-full items-center justify-center gap-2 rounded-md border border-[#242830] bg-[#131518] py-2 text-xs font-medium text-[#D1D5DB] transition-colors hover:border-[#38BDF8] hover:text-[#F3F4F6]"
            >
              <Download className="h-3.5 w-3.5" />
              Secret-Free JSON Backup / Restore
            </button>
          </div>
        )}
      </div>

      {/* Bottom 4-Tab Swiss Carbon Navigation */}
      <div className="grid grid-cols-4 border-t border-[#242830] bg-[#131518]">
        {(
          [
            { id: 'tunnel', label: 'Tunnel', icon: Shield },
            { id: 'servers', label: 'Servers', icon: Globe },
            { id: 'sites', label: 'Sites', icon: Plus },
            { id: 'tools', label: 'Tools', icon: SlidersHorizontal },
          ] as { id: PopupTab; label: string; icon: React.ComponentType<{ className?: string }> }[]
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setTab(item.id)}
              className={`flex flex-col items-center gap-1 border-t-2 py-2.5 text-[11px] font-semibold transition-colors ${
                active
                  ? 'border-[#38BDF8] text-[#38BDF8]'
                  : 'border-transparent text-[#9CA3AF] hover:text-[#F3F4F6]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export type ConnectionModeId = 'vpn_only' | 'cf_vpn' | 'google_vpn' | 'cf_only' | 'google_only';
export type TransportModeId = 'chrome_https_proxy' | 'rust_wireguard_helper';
export type DnsPresetId = 'mode_default' | 'cloudflare' | 'google' | 'adguard' | 'quad9' | 'custom';
export type SiteRoutingModeId = 'focus_only' | 'exclude' | 'all_traffic';

export interface NordCity {
  id: number;
  name: string;
}

export interface NordCountry {
  id: number;
  name: string;
  code: string;
  cities: NordCity[];
}

export interface NordServer {
  id: number;
  name: string;
  hostname: string;
  proxyHostname: string;
  serverCode: string;
  stationIp: string;
  loadPercent: number;
  countryId: number;
  countryName: string;
  countryCode: string;
  cityName: string;
  supportsHttpsProxy: boolean;
  supportsWireGuard: boolean;
  wgPublicKey?: string;
}

export interface SiteRule {
  id: string;
  domain: string;
  enabled: boolean;
  countryId: number | null;
  countryCode: string;
  countryName: string;
  cityName: string;
  pinnedHostname: string;
  pinnedProxyHostname: string;
  pinnedServerCode: string;
  localSocksPort?: number;
}

export interface SavedProfile {
  id: string;
  name: string;
  connectionMode: ConnectionModeId;
  dnsPreset: DnsPresetId;
  countryId: number;
  countryCode: string;
  countryName: string;
  cityName: string;
  pinnedHostname: string;
  pinnedServerCode: string;
  siteRoutingMode: SiteRoutingModeId;
  lanBypassEnabled: boolean;
  webRtcLeakShield: boolean;
}

export interface CredentialStatus {
  verified: boolean;
  maskedUser: string;
  hasProxyCredentials: boolean;
  hasWireGuardKey: boolean;
  verifiedAt?: string;
}

export interface LeakCheckReport {
  checkedAt: string;
  trace: {
    ip: string;
    loc: string;
    colo: string;
    tls: string;
    http: string;
    warp: string;
  };
  doh: {
    preset: string;
    label: string;
    primary: string;
    dohUrl: string;
    domain: string;
    ok: boolean;
    latencyMs: number;
    answers: string[];
    error?: string;
  };
}

export interface FocusedSiteCheckResult {
  checkedAt: string;
  domain: string;
  ok: boolean;
  proxyCheck: {
    proxyHostname: string;
    port: number;
    ok: boolean;
    tlsAuthorized: boolean;
    certCn: string;
    reply: string;
    latencyMs: number;
    resolvedIps: string[];
    error?: string;
  };
  siteCheck: {
    domain: string;
    reachable: boolean;
    httpStatus: number | null;
    latencyMs: number;
    resolvedIps: string[];
    error?: string;
  };
  summary: string;
}

export interface RouteTraceResult {
  inputUrl: string;
  hostname: string;
  action: 'PROXY' | 'DIRECT' | 'BLOCKED';
  proxyDirective: string;
  reason: string;
  matchedRule: string | null;
  exitLabel: string;
  dnsLabel: string;
}

export interface ServerPingResult {
  ok: boolean;
  latencyMs: number | null;
}

export type TunnelHealthLevel = 'healthy' | 'degraded' | 'offline' | 'standby' | 'checking';

export interface HeartbeatSample {
  timestamp: string;
  ok: boolean;
  tunnel: {
    checked: boolean;
    ok: boolean;
    proxyHostname: string;
    latencyMs: number | null;
    tlsAuthorized: boolean;
    error?: string;
  };
  doh: {
    ok: boolean;
    label: string;
    primary: string;
    latencyMs: number | null;
    error?: string;
  };
}

export interface AppConfigState {
  connected: boolean;
  connectionMode: ConnectionModeId;
  transportMode: TransportModeId;
  dnsPreset: DnsPresetId;
  customDohUrl: string;
  siteRoutingMode: SiteRoutingModeId;
  lanBypassEnabled: boolean;
  webRtcLeakShield: boolean;
  killSwitchEnabled: boolean;
  tunnelHealthy: boolean;
  autoFailoverEnabled: boolean;
  selectedCountryId: number;
  selectedCityName: string;
  activeServer: NordServer | null;
  focusRules: SiteRule[];
  excludedDomains: string[];
  favoriteCountryIds: number[];
  savedProfiles: SavedProfile[];
  credentials: CredentialStatus;
}

import React, { useMemo, useState } from 'react';
import { ArrowRight, Play, RefreshCw } from 'lucide-react';
import type { AppConfigState } from '../types/vpn';
import { evaluateRouteForUrl } from '../lib/vpnEngine';

interface RouteTesterViewProps {
  state: AppConfigState;
}

interface DohBenchmarkRow {
  id: string;
  label: string;
  primary: string;
  ok: boolean;
  latencyMs: number;
  answers: string[];
  error?: string;
}

const SAMPLE_URLS = [
  'https://www.netflix.com/browse',
  'https://www.bbc.co.uk/iplayer',
  'https://www.hotstar.com/in',
  'https://ipinfo.io/json',
  'https://github.com/ajithvnr2001/litevpn',
  'http://192.168.1.1/admin',
  'https://api.nordvpn.com/v1/servers',
];

export function RouteTesterView({ state }: RouteTesterViewProps) {
  const [testUrl, setTestUrl] = useState('https://www.netflix.com/browse');
  const [dohDomain, setDohDomain] = useState('cloudflare.com');
  const [benchRows, setBenchRows] = useState<DohBenchmarkRow[]>([]);
  const [benchLoading, setBenchLoading] = useState(false);

  const singleResult = useMemo(() => evaluateRouteForUrl(state, testUrl), [state, testUrl]);
  const batchResults = useMemo(
    () => SAMPLE_URLS.map((u) => evaluateRouteForUrl(state, u)),
    [state]
  );

  const runDohBenchmark = async () => {
    setBenchLoading(true);
    const presets = ['cloudflare', 'google', 'adguard', 'quad9'];
    const results: DohBenchmarkRow[] = [];
    for (const preset of presets) {
      try {
        const res = await fetch('/api/leak-check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ preset, domain: dohDomain }),
        });
        const data = await res.json();
        if (data?.doh) {
          results.push({
            id: preset,
            label: data.doh.label,
            primary: data.doh.primary,
            ok: Boolean(data.doh.ok),
            latencyMs: Number(data.doh.latencyMs || 0),
            answers: Array.isArray(data.doh.answers) ? data.doh.answers : [],
            error: data.doh.error,
          });
        }
      } catch (err) {
        results.push({
          id: preset,
          label: preset,
          primary: '—',
          ok: false,
          latencyMs: 0,
          answers: [],
          error: err instanceof Error ? err.message : 'Request failed',
        });
      }
    }
    setBenchRows(results);
    setBenchLoading(false);
  };

  return (
    <div className="space-y-8">
      {/* Interactive Single-URL Route Evaluator */}
      <section className="rounded-lg border border-[#242830] bg-[#131518] p-6">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#242830] pb-5">
          <div>
            <h2 className="text-lg font-semibold text-[#F3F4F6]">Live URL Route Evaluator</h2>
            <p className="mt-1 text-sm text-[#9CA3AF]">
              Test any URL against your current Focus-Only, Exclude, Per-Site Country, and LAN Bypass PAC rules.
            </p>
          </div>
          <div className="text-xs text-[#9CA3AF]">
            Mode: <span className="font-mono text-[#F3F4F6]">{state.siteRoutingMode}</span>
            <span className="mx-2 text-[#242830]">·</span>
            Tunnel:{' '}
            <span className={state.connected ? 'font-mono text-[#22C55E]' : 'font-mono text-[#9CA3AF]'}>
              {state.connected ? 'Protected' : 'Standby'}
            </span>
          </div>
        </div>

        <div className="mt-5 flex flex-col gap-3 sm:flex-row">
          <input
            type="text"
            value={testUrl}
            onChange={(e) => setTestUrl(e.target.value)}
            placeholder="Enter a URL or domain (e.g. https://www.bbc.co.uk)"
            className="flex-1 rounded-md border border-[#242830] bg-[#0B0C0E] px-4 py-2.5 font-mono text-sm text-[#F3F4F6] placeholder-[#6B7280] focus:border-[#38BDF8] focus:outline-none"
          />
          <div className="flex flex-wrap gap-2">
            {['netflix.com', 'bbc.co.uk', 'hotstar.com', '192.168.1.1'].map((quick) => (
              <button
                key={quick}
                onClick={() => setTestUrl(`https://${quick}`)}
                className="rounded-md border border-[#242830] bg-[#1B1E23] px-3 py-2 font-mono text-xs text-[#9CA3AF] transition-colors hover:border-[#38BDF8] hover:text-[#F3F4F6] whitespace-nowrap"
              >
                {quick}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 border-t border-[#242830] pt-5 md:grid-cols-4">
          <div>
            <div className="text-xs text-[#9CA3AF]">Resolved Host</div>
            <div className="mt-1 font-mono text-sm font-medium text-[#F3F4F6] truncate">
              {singleResult.hostname}
            </div>
          </div>
          <div>
            <div className="text-xs text-[#9CA3AF]">Routing Action</div>
            <div
              className={`mt-1 font-mono text-sm font-semibold ${
                singleResult.action === 'BLOCKED'
                  ? 'text-[#EF4444]'
                  : singleResult.action === 'PROXY'
                    ? 'text-[#22C55E]'
                    : 'text-[#F59E0B]'
              }`}
            >
              {singleResult.action} · {singleResult.exitLabel}
            </div>
          </div>
          <div>
            <div className="text-xs text-[#9CA3AF]">PAC Directive</div>
            <div className="mt-1 font-mono text-sm text-[#38BDF8] truncate">
              {singleResult.proxyDirective}
            </div>
          </div>
          <div>
            <div className="text-xs text-[#9CA3AF]">Match Reason</div>
            <div className="mt-1 text-xs text-[#D1D5DB]">{singleResult.reason}</div>
          </div>
        </div>
      </section>

      {/* Batch Matrix Table */}
      <section className="rounded-lg border border-[#242830] bg-[#131518]">
        <div className="border-b border-[#242830] px-6 py-4">
          <h3 className="text-base font-semibold text-[#F3F4F6]">Multi-Website Routing Matrix</h3>
          <p className="mt-0.5 text-xs text-[#9CA3AF]">
            Live evaluation across common websites, local network addresses, and NordVPN control plane endpoints.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[#242830] text-xs text-[#9CA3AF]">
                <th className="px-6 py-3 font-medium">Hostname</th>
                <th className="px-4 py-3 font-medium">Decision</th>
                <th className="px-4 py-3 font-medium">Exit Route</th>
                <th className="px-4 py-3 font-medium">PAC Directive</th>
                <th className="px-6 py-3 font-medium">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#242830]/70">
              {batchResults.map((row) => (
                <tr
                  key={row.inputUrl}
                  onClick={() => setTestUrl(row.inputUrl)}
                  className="cursor-pointer transition-colors hover:bg-[#1B1E23]/60"
                >
                  <td className="px-6 py-3 font-mono text-xs text-[#F3F4F6]">{row.hostname}</td>
                  <td className="px-4 py-3 font-mono text-xs font-semibold">
                    <span
                      className={
                        row.action === 'BLOCKED'
                          ? 'text-[#EF4444]'
                          : row.action === 'PROXY'
                            ? 'text-[#22C55E]'
                            : 'text-[#9CA3AF]'
                      }
                    >
                      {row.action}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs text-[#D1D5DB]">{row.exitLabel}</td>
                  <td className="px-4 py-3 font-mono text-xs text-[#38BDF8]">{row.proxyDirective}</td>
                  <td className="px-6 py-3 text-xs text-[#9CA3AF]">{row.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Live DoH Resolver Benchmark (Cloudflare 1.1.1.1 vs Google 8.8.8.8 vs AdGuard vs Quad9) */}
      <section className="rounded-lg border border-[#242830] bg-[#131518] p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#242830] pb-4">
          <div>
            <h3 className="text-base font-semibold text-[#F3F4F6]">
              Live DNS-over-HTTPS Benchmark (1.1.1.1 · 8.8.8.8 · AdGuard · Quad9)
            </h3>
            <p className="mt-0.5 text-xs text-[#9CA3AF]">
              Executes real HTTPS DNS-JSON queries to compare live response time and A-record resolution.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <input
              type="text"
              value={dohDomain}
              onChange={(e) => setDohDomain(e.target.value)}
              className="w-44 rounded-md border border-[#242830] bg-[#0B0C0E] px-3 py-2 font-mono text-xs text-[#F3F4F6] focus:border-[#38BDF8] focus:outline-none"
              placeholder="cloudflare.com"
            />
            <button
              onClick={runDohBenchmark}
              disabled={benchLoading}
              className="inline-flex items-center gap-2 rounded-md bg-[#38BDF8] px-4 py-2 text-xs font-semibold text-[#061A24] transition-opacity hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
            >
              {benchLoading ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              {benchLoading ? 'Probing...' : 'Run Live DoH Probe'}
            </button>
          </div>
        </div>

        {benchRows.length === 0 ? (
          <div className="flex items-center justify-between py-6 text-xs text-[#9CA3AF]">
            <span>Click “Run Live DoH Probe” to query Cloudflare 1.1.1.1, Google 8.8.8.8, AdGuard, and Quad9.</span>
            <ArrowRight className="h-4 w-4 text-[#6B7280]" />
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#242830] text-[#9CA3AF]">
                  <th className="py-2.5 pr-4 font-medium">Resolver</th>
                  <th className="px-4 py-2.5 font-medium">Primary IP</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 text-right font-medium">Latency</th>
                  <th className="py-2.5 pl-4 font-medium">Resolved A Records</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#242830]/70 font-mono tabular-nums">
                {benchRows.map((r) => (
                  <tr key={r.id}>
                    <td className="py-3 pr-4 font-sans text-xs font-medium text-[#F3F4F6]">{r.label}</td>
                    <td className="px-4 py-3 text-[#38BDF8]">{r.primary}</td>
                    <td className="px-4 py-3">
                      <span className={r.ok ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                        {r.ok ? 'Resolved' : r.error || 'Error'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right text-[#F3F4F6]">{r.latencyMs} ms</td>
                    <td className="py-3 pl-4 text-[#9CA3AF]">
                      {r.answers.length > 0 ? r.answers.slice(0, 3).join(', ') : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as d3 from 'd3';
import { Activity, Pause, Play, RefreshCw } from 'lucide-react';
import type { AppConfigState, HeartbeatSample, TunnelHealthLevel } from '../types/vpn';
import { isVpnConnectionMode, resolveEffectiveDoh, toNordProxyHostname } from '../lib/vpnEngine';

export interface TunnelHeartbeatMonitorState {
  level: TunnelHealthLevel;
  history: HeartbeatSample[];
  latest: HeartbeatSample | null;
  checking: boolean;
  paused: boolean;
  intervalSec: 15 | 30;
  stabilityPct: number;
  setPaused: (paused: boolean) => void;
  setIntervalSec: (sec: 15 | 30) => void;
  runNow: () => Promise<void>;
}

const MAX_HISTORY = 16;

export function useTunnelHeartbeat(state: AppConfigState): TunnelHeartbeatMonitorState {
  const [history, setHistory] = useState<HeartbeatSample[]>([]);
  const [checking, setChecking] = useState(false);
  const [paused, setPaused] = useState(false);
  const [intervalSec, setIntervalSec] = useState<15 | 30>(15);
  const inflightRef = useRef(false);

  const isVpn = state.connected && isVpnConnectionMode(state.connectionMode);
  const proxyHostname = state.activeServer
    ? toNordProxyHostname(state.activeServer.hostname, state.activeServer.proxyHostname)
    : '';
  const activeDoh = useMemo(
    () => resolveEffectiveDoh(state.connectionMode, state.dnsPreset, state.customDohUrl),
    [state.connectionMode, state.dnsPreset, state.customDohUrl]
  );

  const runNow = useCallback(async () => {
    if (!state.connected || inflightRef.current) return;
    inflightRef.current = true;
    setChecking(true);
    try {
      const resp = await fetch('/api/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          checkTunnel: isVpn && Boolean(proxyHostname),
          proxyHostname,
          dohPreset: activeDoh.id,
          customDohUrl: state.customDohUrl,
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const sample = (await resp.json()) as HeartbeatSample;
      setHistory((prev) => [...prev.slice(-(MAX_HISTORY - 1)), sample]);
    } catch {
      const fallback: HeartbeatSample = {
        timestamp: new Date().toISOString(),
        ok: false,
        tunnel: {
          checked: isVpn && Boolean(proxyHostname),
          ok: false,
          proxyHostname,
          latencyMs: null,
          tlsAuthorized: false,
          error: 'Heartbeat request unreachable',
        },
        doh: {
          ok: false,
          label: activeDoh.label,
          primary: activeDoh.primary,
          latencyMs: null,
          error: 'Heartbeat request unreachable',
        },
      };
      setHistory((prev) => [...prev.slice(-(MAX_HISTORY - 1)), fallback]);
    } finally {
      inflightRef.current = false;
      setChecking(false);
    }
  }, [state.connected, isVpn, proxyHostname, activeDoh.id, activeDoh.label, activeDoh.primary, state.customDohUrl]);

  // Run an immediate check (debounced 250ms) when tunnel target or DoH changes
  useEffect(() => {
    if (!state.connected || paused) return;
    const timer = setTimeout(() => {
      if (document.visibilityState === 'visible') {
        void runNow();
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [state.connected, paused, proxyHostname, activeDoh.id, state.customDohUrl, runNow]);

  // Periodic visibility-aware heartbeat loop (zero network/CPU when tab is hidden)
  useEffect(() => {
    if (!state.connected || paused) return;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void runNow();
      }
    }, intervalSec * 1000);

    const onVisChange = () => {
      if (document.visibilityState === 'visible') {
        void runNow();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, [state.connected, paused, intervalSec, runNow]);

  const latest = history.length > 0 ? history[history.length - 1] : null;

  const stabilityPct = useMemo(() => {
    if (history.length === 0) return 100;
    const okCount = history.filter((s) => s.ok).length;
    return Math.round((okCount / history.length) * 100);
  }, [history]);

  const level: TunnelHealthLevel = useMemo(() => {
    if (!state.connected) return 'standby';
    if (!latest) return checking ? 'checking' : 'standby';
    const tunnelOk = !latest.tunnel.checked || latest.tunnel.ok;
    const dohOk = latest.doh.ok;
    if (!tunnelOk && !dohOk) return 'offline';
    if (!tunnelOk || !dohOk) return 'degraded';
    const highLatency =
      (latest.tunnel.latencyMs !== null && latest.tunnel.latencyMs > 850) ||
      (latest.doh.latencyMs !== null && latest.doh.latencyMs > 500);
    return highLatency || stabilityPct < 80 ? 'degraded' : 'healthy';
  }, [state.connected, latest, checking, stabilityPct]);

  return {
    level,
    history,
    latest,
    checking,
    paused,
    intervalSec,
    stabilityPct,
    setPaused,
    setIntervalSec,
    runNow,
  };
}

interface TunnelHealthIndicatorProps {
  monitor: TunnelHeartbeatMonitorState;
}

const LEVEL_STYLES: Record<
  TunnelHealthLevel,
  { dot: string; text: string; label: string; border: string }
> = {
  healthy: {
    dot: 'bg-[#22C55E]',
    text: 'text-[#22C55E]',
    label: 'Healthy',
    border: 'border-[#22C55E]/35',
  },
  degraded: {
    dot: 'bg-[#F59E0B]',
    text: 'text-[#F59E0B]',
    label: 'Degraded',
    border: 'border-[#F59E0B]/40',
  },
  offline: {
    dot: 'bg-[#EF4444]',
    text: 'text-[#EF4444]',
    label: 'Unreachable',
    border: 'border-[#EF4444]/40',
  },
  checking: {
    dot: 'bg-[#38BDF8] animate-pulse',
    text: 'text-[#38BDF8]',
    label: 'Checking',
    border: 'border-[#38BDF8]/35',
  },
  standby: {
    dot: 'bg-[#6B7280]',
    text: 'text-[#9CA3AF]',
    label: 'Standby',
    border: 'border-[#242830]',
  },
};

export const TunnelHealthIndicator: React.FC<TunnelHealthIndicatorProps> = ({ monitor }) => {
  const [open, setOpen] = useState(false);
  const sparkRef = useRef<SVGSVGElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  // Close popover on outside click
  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  // Draw lightweight D3 latency sparkline inside popover when open
  useEffect(() => {
    if (!open || !sparkRef.current) return;
    const svg = d3.select(sparkRef.current);
    svg.selectAll('*').remove();

    const w = 280;
    const h = 68;
    const pad = { top: 8, right: 8, bottom: 14, left: 28 };
    const samples = monitor.history;

    if (samples.length === 0) {
      svg
        .append('text')
        .attr('x', w / 2)
        .attr('y', h / 2 + 3)
        .attr('text-anchor', 'middle')
        .attr('fill', '#6B7280')
        .attr('font-size', '10px')
        .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
        .text('Awaiting first heartbeat sample...');
      return;
    }

    const tunnelVals = samples.map((s) => s.tunnel.latencyMs ?? 0);
    const dohVals = samples.map((s) => s.doh.latencyMs ?? 0);
    const maxMs = Math.max(100, ...tunnelVals, ...dohVals);

    const x = d3
      .scaleLinear()
      .domain([0, Math.max(1, samples.length - 1)])
      .range([pad.left, w - pad.right]);

    const y = d3
      .scaleLinear()
      .domain([0, maxMs * 1.15])
      .range([h - pad.bottom, pad.top]);

    // Horizontal reference ticks (0 and max)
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
        .attr('font-size', '8.5px')
        .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
        .text(`${val}`);
    });

    const tunnelLine = d3
      .line<HeartbeatSample>()
      .defined((d) => d.tunnel.checked && d.tunnel.latencyMs !== null)
      .x((_d, i) => x(i))
      .y((d) => y(d.tunnel.latencyMs || 0))
      .curve(d3.curveMonotoneX);

    const dohLine = d3
      .line<HeartbeatSample>()
      .defined((d) => d.doh.latencyMs !== null)
      .x((_d, i) => x(i))
      .y((d) => y(d.doh.latencyMs || 0))
      .curve(d3.curveMonotoneX);

    svg
      .append('path')
      .datum(samples)
      .attr('fill', 'none')
      .attr('stroke', '#38BDF8')
      .attr('stroke-width', 1.75)
      .attr('d', tunnelLine);

    svg
      .append('path')
      .datum(samples)
      .attr('fill', 'none')
      .attr('stroke', '#F59E0B')
      .attr('stroke-width', 1.5)
      .attr('stroke-dasharray', '3 2')
      .attr('d', dohLine);

    // Latest point dots
    const lastIdx = samples.length - 1;
    const last = samples[lastIdx];
    if (last.tunnel.checked && last.tunnel.latencyMs !== null) {
      svg
        .append('circle')
        .attr('cx', x(lastIdx))
        .attr('cy', y(last.tunnel.latencyMs))
        .attr('r', 3)
        .attr('fill', '#38BDF8');
    }
    if (last.doh.latencyMs !== null) {
      svg
        .append('circle')
        .attr('cx', x(lastIdx))
        .attr('cy', y(last.doh.latencyMs))
        .attr('r', 2.8)
        .attr('fill', '#F59E0B');
    }
  }, [open, monitor.history]);

  const style = LEVEL_STYLES[monitor.level];
  const latest = monitor.latest;
  const tunnelMsLabel =
    latest?.tunnel.checked && latest.tunnel.latencyMs !== null ? `${latest.tunnel.latencyMs}ms` : '—';
  const dohMsLabel = latest?.doh.latencyMs !== null && latest ? `${latest.doh.latencyMs}ms` : '—';

  return (
    <div ref={popoverRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center gap-2 rounded-md border bg-[#131518] px-3 py-1.5 text-xs transition-colors hover:bg-[#1B1E23] whitespace-nowrap shrink-0 ${style.border}`}
        title="View real-time VPN tunnel & DoH heartbeat telemetry"
      >
        <span className={`h-2 w-2 rounded-full ${style.dot}`} />
        <span className="text-[#9CA3AF]">Tunnel Health:</span>
        <span className={`font-mono font-semibold ${style.text}`}>{style.label}</span>
        {latest && (
          <span className="hidden font-mono text-[11px] tabular-nums text-[#9CA3AF] sm:inline">
            · TLS {tunnelMsLabel} · DoH {dohMsLabel}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 z-50 mt-2 w-[320px] rounded-lg border border-[#242830] bg-[#131518] p-4 shadow-2xl">
          <div className="flex items-center justify-between border-b border-[#242830] pb-2.5">
            <div className="flex items-center gap-2">
              <Activity className="h-3.5 w-3.5 text-[#38BDF8]" />
              <span className="text-xs font-semibold text-[#F3F4F6]">Live Connectivity Monitor</span>
            </div>
            <span className={`font-mono text-[11px] font-semibold ${style.text}`}>
              {monitor.stabilityPct}% Stable
            </span>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
            <div className="rounded border border-[#242830] bg-[#0B0C0E] p-2.5">
              <div className="text-[#9CA3AF]">VPN TLS :89</div>
              <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[#38BDF8]">
                {tunnelMsLabel}
              </div>
              <div className="mt-0.5 truncate font-mono text-[10px] text-[#6B7280]">
                {latest?.tunnel.checked
                  ? latest.tunnel.ok
                    ? latest.tunnel.proxyHostname
                    : latest.tunnel.error || 'Probe failed'
                  : 'DNS-Only / Standby'}
              </div>
            </div>

            <div className="rounded border border-[#242830] bg-[#0B0C0E] p-2.5">
              <div className="text-[#9CA3AF]">DoH Resolver</div>
              <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[#F59E0B]">
                {dohMsLabel}
              </div>
              <div className="mt-0.5 truncate font-mono text-[10px] text-[#6B7280]">
                {latest ? `${latest.doh.label} (${latest.doh.primary})` : 'Waiting...'}
              </div>
            </div>
          </div>

          <div className="mt-3 rounded border border-[#242830] bg-[#0B0C0E] p-2">
            <div className="mb-1 flex items-center justify-between text-[10px] text-[#6B7280]">
              <span>Latency History (ms · last {monitor.history.length}/16)</span>
              <span className="inline-flex items-center gap-2">
                <span className="text-[#38BDF8]">— TLS</span>
                <span className="text-[#F59E0B]">-- DoH</span>
              </span>
            </div>
            <svg ref={sparkRef} width={280} height={68} viewBox="0 0 280 68" className="block w-full" />
          </div>

          <div className="mt-3 flex items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1 rounded border border-[#242830] bg-[#0B0C0E] p-0.5 text-[10.5px]">
              {([15, 30] as const).map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => monitor.setIntervalSec(sec)}
                  className={`rounded px-2 py-0.5 font-mono ${
                    monitor.intervalSec === sec
                      ? 'bg-[#1B1E23] text-[#38BDF8]'
                      : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                  }`}
                >
                  {sec}s
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => monitor.setPaused(!monitor.paused)}
                className="inline-flex items-center gap-1 rounded border border-[#242830] bg-[#1B1E23] px-2.5 py-1 text-[11px] font-medium text-[#F3F4F6] hover:border-[#38BDF8]"
              >
                {monitor.paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
                {monitor.paused ? 'Resume' : 'Pause'}
              </button>
              <button
                type="button"
                onClick={() => void monitor.runNow()}
                disabled={monitor.checking}
                className="inline-flex items-center gap-1 rounded bg-[#38BDF8] px-2.5 py-1 text-[11px] font-semibold text-[#061A24] hover:opacity-90 disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${monitor.checking ? 'animate-spin' : ''}`} />
                Ping
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

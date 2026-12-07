import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as d3 from 'd3';
import { RefreshCw, X, Zap } from 'lucide-react';
import type { NordServer, ServerPingResult } from '../types/vpn';
import { toNordProxyHostname } from '../lib/vpnEngine';

const latencyInterpolator = d3.interpolateRgbBasis(['#22C55E', '#38BDF8', '#F59E0B', '#EF4444']);

export function getLatencyHexColor(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '#6B7280';
  const clamped = Math.max(0, Math.min(1, ms / 500));
  return latencyInterpolator(clamped);
}

interface ServerLatencyHeatmapProps {
  servers: NordServer[];
  pings: Record<string, ServerPingResult>;
  pinging: boolean;
  activeHostname?: string;
  onRefreshPings: () => void;
  onSelectServer: (server: NordServer) => void;
  onClose: () => void;
}

export const ServerLatencyHeatmap: React.FC<ServerLatencyHeatmapProps> = ({
  servers,
  pings,
  pinging,
  activeHostname,
  onRefreshPings,
  onSelectServer,
  onClose,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const legendRef = useRef<SVGSVGElement | null>(null);
  const [hovered, setHovered] = useState<{ server: NordServer; ms: number | null; ok: boolean } | null>(null);

  const items = useMemo(() => {
    return servers.slice(0, 18).map((server) => {
      const proxyHost = toNordProxyHostname(server.hostname, server.proxyHostname);
      const ping = pings[proxyHost];
      return {
        server,
        proxyHost,
        ms: ping?.ok ? ping.latencyMs : null,
        ok: Boolean(ping?.ok),
        probed: Boolean(ping),
      };
    });
  }, [servers, pings]);

  const sortedItems = useMemo(() => {
    return [...items].sort((a, b) => {
      if (a.ms !== null && b.ms !== null) return a.ms - b.ms;
      if (a.ms !== null) return -1;
      if (b.ms !== null) return 1;
      return a.server.loadPercent - b.server.loadPercent;
    });
  }, [items]);

  const fastestItem = useMemo(() => sortedItems.find((x) => x.ms !== null) || null, [sortedItems]);

  const cols = 3;
  const rows = Math.max(1, Math.ceil(sortedItems.length / cols));
  const width = 330;
  const cellGap = 6;
  const cellW = Math.floor((width - cellGap * (cols - 1)) / cols);
  const cellH = 44;
  const height = rows * cellH + (rows - 1) * cellGap;

  // Render D3 heatmap matrix tiles
  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl) return;

    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    const groups = svg
      .selectAll<SVGGElement, (typeof sortedItems)[number]>('g.heat-tile')
      .data(sortedItems)
      .join('g')
      .attr('class', 'heat-tile')
      .attr('transform', (_d, i) => {
        const col = i % cols;
        const row = Math.floor(i / cols);
        return `translate(${col * (cellW + cellGap)}, ${row * (cellH + cellGap)})`;
      })
      .style('cursor', 'pointer')
      .on('mouseenter', (_ev, d) => setHovered({ server: d.server, ms: d.ms, ok: d.ok }))
      .on('mouseleave', () => setHovered(null))
      .on('click', (_ev, d) => onSelectServer(d.server));

    groups
      .append('rect')
      .attr('width', cellW)
      .attr('height', cellH)
      .attr('rx', 5)
      .attr('fill', (d) => {
        if (d.ms === null) return '#171A1F';
        const c = d3.color(getLatencyHexColor(d.ms));
        if (!c) return '#171A1F';
        c.opacity = 0.22;
        return c.formatRgb();
      })
      .attr('stroke', (d) => {
        if (d.server.hostname === activeHostname) return '#F3F4F6';
        return d.ms !== null ? getLatencyHexColor(d.ms) : '#2A2F3A';
      })
      .attr('stroke-width', (d) => (d.server.hostname === activeHostname ? 1.8 : 1.1));

    // Left vertical color strip
    groups
      .append('rect')
      .attr('x', 3)
      .attr('y', 5)
      .attr('width', 3)
      .attr('height', cellH - 10)
      .attr('rx', 1.5)
      .attr('fill', (d) => (d.ms !== null ? getLatencyHexColor(d.ms) : '#4B5563'));

    // Top row: ISO + #code
    groups
      .append('text')
      .attr('x', 11)
      .attr('y', 17)
      .attr('fill', '#F3F4F6')
      .attr('font-size', '10.5px')
      .attr('font-weight', '700')
      .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .text((d) => `${d.server.countryCode} ${d.server.serverCode}`.trim().slice(0, 12));

    // Bottom row: ping ms or load fallback
    groups
      .append('text')
      .attr('x', 11)
      .attr('y', 33)
      .attr('fill', (d) => (d.ms !== null ? getLatencyHexColor(d.ms) : '#9CA3AF'))
      .attr('font-size', '10px')
      .attr('font-weight', '600')
      .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .text((d) => {
        if (d.ms !== null) return `${d.ms}ms · ${d.server.loadPercent}%`;
        if (pinging) return 'pinging…';
        return d.probed ? 'timeout' : `${d.server.loadPercent}% load`;
      });
  }, [sortedItems, activeHostname, pinging, cellW, onSelectServer]);

  // Render D3 continuous gradient legend bar
  useEffect(() => {
    const legEl = legendRef.current;
    if (!legEl) return;
    const svg = d3.select(legEl);
    svg.selectAll('*').remove();

    const defs = svg.append('defs');
    const grad = defs.append('linearGradient').attr('id', 'swift-latency-grad').attr('x1', '0%').attr('x2', '100%');
    [0, 0.25, 0.5, 0.75, 1].forEach((stop) => {
      grad.append('stop').attr('offset', `${stop * 100}%`).attr('stop-color', latencyInterpolator(stop));
    });

    svg.append('rect').attr('x', 0).attr('y', 0).attr('width', 330).attr('height', 6).attr('rx', 3).attr('fill', 'url(#swift-latency-grad)');

    const ticks = [
      { x: 0, label: '0ms (Fast)', anchor: 'start' },
      { x: 110, label: '150ms', anchor: 'middle' },
      { x: 220, label: '350ms', anchor: 'middle' },
      { x: 330, label: '500ms+', anchor: 'end' },
    ];
    ticks.forEach((t) => {
      svg
        .append('text')
        .attr('x', t.x)
        .attr('y', 18)
        .attr('text-anchor', t.anchor)
        .attr('fill', '#9CA3AF')
        .attr('font-size', '9px')
        .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
        .text(t.label);
    });
  }, []);

  return (
    <div className="rounded-lg border border-[#38BDF8]/50 bg-[#0B0C0E] p-3 shadow-xl">
      <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-[#242830] pb-2">
        <div>
          <div className="text-xs font-semibold text-[#F3F4F6]">Server Latency Heatmap (D3)</div>
          <div className="font-mono text-[10px] text-[#9CA3AF]">
            Live TCP :89 ping · click any tile to connect
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {fastestItem && (
            <button
              type="button"
              onClick={() => onSelectServer(fastestItem.server)}
              className="inline-flex items-center gap-1 rounded bg-[#22C55E] px-2 py-1 text-[10.5px] font-bold text-[#052E16] hover:bg-[#16A34A] whitespace-nowrap"
              title={`Connect to fastest node (${fastestItem.server.name})`}
            >
              <Zap className="h-3 w-3" />
              Fastest ({fastestItem.ms}ms)
            </button>
          )}
          <button
            type="button"
            onClick={onRefreshPings}
            disabled={pinging}
            className="rounded border border-[#242830] bg-[#131518] p-1 text-[#9CA3AF] hover:border-[#38BDF8] hover:text-[#F3F4F6] disabled:opacity-50"
            aria-label="Re-ping servers"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${pinging ? 'animate-spin text-[#38BDF8]' : ''}`} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-[#242830] bg-[#131518] p-1 text-[#9CA3AF] hover:border-[#38BDF8] hover:text-[#F3F4F6]"
            aria-label="Close latency heatmap"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {sortedItems.length === 0 ? (
        <div className="py-6 text-center text-xs text-[#9CA3AF]">No servers loaded to map.</div>
      ) : (
        <>
          <div className="max-h-[210px] overflow-y-auto pr-0.5">
            <svg
              ref={svgRef}
              width={width}
              height={height}
              viewBox={`0 0 ${width} ${height}`}
              className="block w-full select-none"
              role="img"
              aria-label="D3 server latency heatmap"
            />
          </div>

          <div className="mt-2.5 border-t border-[#242830] pt-2">
            <svg ref={legendRef} width={330} height={22} viewBox="0 0 330 22" className="block w-full" />
          </div>

          <div className="mt-1.5 truncate font-mono text-[10px] text-[#D1D5DB]">
            {hovered
              ? `${hovered.server.name} (${hovered.server.cityName || hovered.server.countryName}) · ${
                  hovered.ms !== null ? `${hovered.ms}ms` : 'Unreachable'
                } · ${hovered.server.loadPercent}% load`
              : fastestItem
                ? `Fastest node: ${fastestItem.server.name} (${fastestItem.ms}ms) · ${sortedItems.length} nodes mapped`
                : 'Probing NordVPN *.proxy.nordvpn.com:89 nodes...'}
          </div>
        </>
      )}
    </div>
  );
};

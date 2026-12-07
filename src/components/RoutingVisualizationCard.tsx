import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as d3 from 'd3';
import type { AppConfigState, FocusedSiteCheckResult } from '../types/vpn';
import { isKillSwitchTripped, isVpnConnectionMode, normalizeDomain, toNordProxyHostname } from '../lib/vpnEngine';

interface RoutingVisualizationCardProps {
  state: AppConfigState;
  siteChecks: Record<string, FocusedSiteCheckResult>;
  onSelectDomain?: (domain: string) => void;
}

interface SiteNodeData {
  id: string;
  label: string;
  sublabel: string;
  kind: 'pinned' | 'default_vpn' | 'direct' | 'dns_only' | 'blocked';
  exitId: string;
  domain?: string;
}

interface ExitNodeData {
  id: string;
  title: string;
  subtitle: string;
  code: string;
  kind: 'pinned' | 'default_vpn' | 'direct' | 'dns_only' | 'blocked';
  siteCount: number;
}

const COLORS: Record<SiteNodeData['kind'], { stroke: string; fill: string; badge: string }> = {
  pinned: { stroke: '#22C55E', fill: '#0F2418', badge: '#22C55E' },
  default_vpn: { stroke: '#38BDF8', fill: '#0F202B', badge: '#38BDF8' },
  dns_only: { stroke: '#F59E0B', fill: '#261D0D', badge: '#F59E0B' },
  direct: { stroke: '#6B7280', fill: '#171A1F', badge: '#9CA3AF' },
  blocked: { stroke: '#EF4444', fill: '#2A1215', badge: '#EF4444' },
};

export const RoutingVisualizationCard: React.FC<RoutingVisualizationCardProps> = ({
  state,
  siteChecks,
  onSelectDomain,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [width, setWidth] = useState(760);
  const [hoveredInfo, setHoveredInfo] = useState<string | null>(null);

  // Measure container width efficiently without layout thrashing
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let rafId = 0;
    const obs = new ResizeObserver((entries) => {
      const nextWidth = Math.max(420, Math.floor(entries[0]?.contentRect.width || 760));
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => setWidth(nextWidth));
    });
    obs.observe(el);
    return () => {
      cancelAnimationFrame(rafId);
      obs.disconnect();
    };
  }, []);

  // Build deterministic graph model: Source -> Active Sites -> Assigned Exit Nodes (Countries)
  const graph = useMemo(() => {
    const killSwitchTripped = isKillSwitchTripped(state);
    const isVpn = state.connected && isVpnConnectionMode(state.connectionMode) && !killSwitchTripped;
    const isDnsOnly =
      state.connected && (state.connectionMode === 'cf_only' || state.connectionMode === 'google_only');

    if (killSwitchTripped) {
      const sites: SiteNodeData[] = state.focusRules
        .filter((r) => r.enabled)
        .slice(0, 6)
        .map((r) => {
          const clean = normalizeDomain(r.domain)?.replace(/^\*\./, '') || r.domain;
          return {
            id: `site-ks-${r.id}`,
            label: clean,
            sublabel: 'Blocked by Kill Switch',
            kind: 'blocked',
            exitId: 'exit-killswitch',
            domain: clean,
          };
        });
      sites.push({
        id: 'site-ks-all',
        label: 'All Other Websites',
        sublabel: 'Fail-Closed Blackhole',
        kind: 'blocked',
        exitId: 'exit-killswitch',
      });
      sites.push({
        id: 'site-ks-nord',
        label: 'nordvpn.com (API)',
        sublabel: 'Recovery Control Plane',
        kind: 'direct',
        exitId: 'exit-control',
        domain: 'nordvpn.com',
      });

      const exits: ExitNodeData[] = [
        {
          id: 'exit-killswitch',
          title: 'KILL SWITCH LOCKED',
          subtitle: 'PROXY 127.0.0.1:1 (Drop)',
          code: 'BLK',
          kind: 'blocked',
          siteCount: sites.length - 1,
        },
        {
          id: 'exit-control',
          title: 'NordVPN Recovery API',
          subtitle: 'DIRECT (Auth Only)',
          code: 'API',
          kind: 'direct',
          siteCount: 1,
        },
      ];
      return {
        sites,
        exits,
        distinctVpnCountries: 0,
        modeLabel: 'Kill Switch Active',
        transportLabel: 'BLOCKED (127.0.0.1:1)',
      };
    }

    const defaultProxy = state.activeServer
      ? toNordProxyHostname(state.activeServer.hostname, state.activeServer.proxyHostname)
      : '';
    const defaultCountryCode = state.activeServer?.countryCode || 'VPN';
    const defaultCountryName = state.activeServer?.countryName || 'Primary Tunnel';
    const defaultServerCode = state.activeServer?.serverCode || '';

    const sites: SiteNodeData[] = [];
    const exitMap = new Map<string, ExitNodeData>();

    const ensureExit = (exit: Omit<ExitNodeData, 'siteCount'>) => {
      const existing = exitMap.get(exit.id);
      if (existing) {
        existing.siteCount += 1;
        return existing.id;
      }
      exitMap.set(exit.id, { ...exit, siteCount: 1 });
      return exit.id;
    };

    const defaultTunnelExitSpec = (): Omit<ExitNodeData, 'siteCount'> => {
      if (!state.connected) {
        return {
          id: 'exit-direct',
          title: 'Direct (Standby)',
          subtitle: 'Local ISP · Unproxied',
          code: 'DIR',
          kind: 'direct',
        };
      }
      if (isDnsOnly) {
        return {
          id: 'exit-dns-only',
          title: state.connectionMode === 'google_only' ? 'Google 8.8.8.8 DoH' : 'Cloudflare 1.1.1.1 DoH',
          subtitle: 'DNS-Only · Direct IP',
          code: 'DoH',
          kind: 'dns_only',
        };
      }
      return {
        id: `exit-default-${defaultCountryCode}`,
        title: `${defaultCountryName} ${defaultServerCode}`.trim(),
        subtitle: defaultProxy ? `${defaultProxy}:89` : 'Auto Proxy SSL :89',
        code: defaultCountryCode,
        kind: 'default_vpn',
      };
    };

    const directExitSpec: Omit<ExitNodeData, 'siteCount'> = {
      id: 'exit-direct',
      title: 'Direct ISP Bypass',
      subtitle: 'Unproxied · Local Route',
      code: 'DIR',
      kind: 'direct',
    };

    if (state.siteRoutingMode === 'exclude') {
      const excluded = state.excludedDomains.slice(0, 8);
      excluded.forEach((dom, idx) => {
        const clean = normalizeDomain(dom)?.replace(/^\*\./, '') || dom;
        const exitId = ensureExit(directExitSpec);
        sites.push({
          id: `site-ex-${idx}`,
          label: clean,
          sublabel: 'Excluded · Direct',
          kind: 'direct',
          exitId,
          domain: clean,
        });
      });

      const defSpec = defaultTunnelExitSpec();
      const defExitId = ensureExit(defSpec);
      sites.push({
        id: 'site-all-other',
        label: 'All Other Websites',
        sublabel: isVpn ? 'Default Tunnel' : defSpec.title,
        kind: defSpec.kind,
        exitId: defExitId,
      });
    } else {
      const enabledRules = state.focusRules.filter((r) => r.enabled).slice(0, 8);
      enabledRules.forEach((rule) => {
        const clean = normalizeDomain(rule.domain)?.replace(/^\*\./, '') || rule.domain;
        const check = siteChecks[clean];
        const checkHint = check
          ? check.ok
            ? `OK · ${check.proxyCheck.latencyMs}ms`
            : 'Check Failed'
          : '';

        if (isVpn && (rule.pinnedProxyHostname || rule.pinnedHostname)) {
          const proxyHost = toNordProxyHostname(rule.pinnedHostname, rule.pinnedProxyHostname);
          const cCode = rule.countryCode || 'PIN';
          const cName = rule.countryName || cCode;
          const exitId = ensureExit({
            id: `exit-pin-${proxyHost}`,
            title: `${cName} ${rule.pinnedServerCode || ''}`.trim(),
            subtitle: `${proxyHost}:89`,
            code: cCode,
            kind: 'pinned',
          });
          sites.push({
            id: `site-${rule.id}`,
            label: clean,
            sublabel: checkHint || `${cName} Override`,
            kind: 'pinned',
            exitId,
            domain: clean,
          });
        } else {
          const defSpec = defaultTunnelExitSpec();
          const exitId = ensureExit(defSpec);
          sites.push({
            id: `site-${rule.id}`,
            label: clean,
            sublabel: checkHint || (isVpn ? 'Primary Tunnel' : defSpec.title),
            kind: defSpec.kind,
            exitId,
            domain: clean,
          });
        }
      });

      if (state.siteRoutingMode === 'focus_only') {
        const exitId = ensureExit(directExitSpec);
        sites.push({
          id: 'site-other-direct',
          label: 'All Other Websites',
          sublabel: 'Focus Bypass · Direct',
          kind: 'direct',
          exitId,
        });
      } else if (enabledRules.length === 0) {
        const defSpec = defaultTunnelExitSpec();
        const exitId = ensureExit(defSpec);
        sites.push({
          id: 'site-all-traffic',
          label: 'All Browser Traffic',
          sublabel: isVpn ? 'Global Tunnel' : defSpec.title,
          kind: defSpec.kind,
          exitId,
        });
      }
    }

    const exits = Array.from(exitMap.values());
    const distinctVpnCountries = exits.filter((e) => e.kind === 'pinned' || e.kind === 'default_vpn').length;

    return {
      sites,
      exits,
      distinctVpnCountries,
      modeLabel:
        state.siteRoutingMode === 'focus_only'
          ? 'Focus-Only PAC'
          : state.siteRoutingMode === 'exclude'
            ? 'Exclude-List PAC'
            : 'All-Traffic PAC',
      transportLabel: !state.connected
        ? 'Standby'
        : isDnsOnly
          ? 'DoH Only'
          : state.transportMode === 'rust_wireguard_helper'
            ? 'Rust WG Helper'
            : 'HTTPS Proxy :89',
    };
  }, [state, siteChecks]);

  const svgHeight = useMemo(() => {
    const maxRows = Math.max(graph.sites.length, graph.exits.length, 3);
    return Math.max(210, maxRows * 52 + 44);
  }, [graph.sites.length, graph.exits.length]);

  // Render D3 multi-column routing topology graph
  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl) return;

    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    const padX = 16;
    const padTop = 32;
    const padBottom = 16;
    const innerH = svgHeight - padTop - padBottom;

    const col1W = Math.min(148, Math.max(115, width * 0.2));
    const col2W = Math.min(196, Math.max(135, width * 0.27));
    const col3W = Math.min(220, Math.max(150, width * 0.3));

    const col1X = padX;
    const col3X = width - padX - col3W;
    const col2X = Math.round((col1X + col1W + col3X - col2W) / 2);

    const cardH = 38;
    const sourceNode = {
      x: col1X,
      y: padTop + innerH / 2 - 28,
      w: col1W,
      h: 56,
    };

    const distributeY = (count: number) => {
      if (count <= 1) return [padTop + innerH / 2 - cardH / 2];
      const totalSpace = innerH - cardH;
      const step = totalSpace / (count - 1);
      return Array.from({ length: count }, (_, i) => padTop + i * step);
    };

    const siteYs = distributeY(graph.sites.length);
    const exitYs = distributeY(graph.exits.length);

    const positionedSites = graph.sites.map((s, i) => ({
      ...s,
      x: col2X,
      y: siteYs[i],
      w: col2W,
      h: cardH,
    }));

    const positionedExits = graph.exits.map((e, i) => ({
      ...e,
      x: col3X,
      y: exitYs[i],
      w: col3W,
      h: cardH + 4,
    }));

    const exitById = new Map(positionedExits.map((e) => [e.id, e]));

    // Subtle column headers
    const headerGroup = svg.append('g').attr('class', 'column-headers');
    const colHeaders = [
      { x: col1X, text: 'BROWSER ROUTER' },
      { x: col2X, text: 'ACTIVE WEBSITES' },
      { x: col3X, text: 'ASSIGNED EXIT NODES' },
    ];
    headerGroup
      .selectAll('text')
      .data(colHeaders)
      .join('text')
      .attr('x', (d) => d.x)
      .attr('y', 16)
      .attr('fill', '#6B7280')
      .attr('font-size', '10px')
      .attr('font-weight', '600')
      .attr('letter-spacing', '0.06em')
      .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .text((d) => d.text);

    // D3 horizontal curved link generator
    const linkGen = d3
      .linkHorizontal<{ source: [number, number]; target: [number, number] }, [number, number]>()
      .x((d) => d[0])
      .y((d) => d[1]);

    const leftLinks = positionedSites.map((s) => ({
      id: `l-${s.id}`,
      siteId: s.id,
      exitId: s.exitId,
      kind: s.kind,
      source: [sourceNode.x + sourceNode.w, sourceNode.y + sourceNode.h / 2] as [number, number],
      target: [s.x, s.y + s.h / 2] as [number, number],
    }));

    const rightLinks = positionedSites
      .map((s) => {
        const exit = exitById.get(s.exitId);
        if (!exit) return null;
        return {
          id: `r-${s.id}`,
          siteId: s.id,
          exitId: s.exitId,
          kind: s.kind,
          source: [s.x + s.w, s.y + s.h / 2] as [number, number],
          target: [exit.x, exit.y + exit.h / 2] as [number, number],
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const linksLayer = svg.append('g').attr('fill', 'none');

    const leftPaths = linksLayer
      .selectAll('path.link-left')
      .data(leftLinks)
      .join('path')
      .attr('class', 'link-left')
      .attr('d', (d) => linkGen(d) || '')
      .attr('stroke', (d) => COLORS[d.kind].stroke)
      .attr('stroke-width', (d) => (d.kind === 'direct' ? 1.3 : 2))
      .attr('stroke-dasharray', (d) => (d.kind === 'direct' ? '4 4' : ''))
      .attr('stroke-opacity', 0.45);

    const rightPaths = linksLayer
      .selectAll('path.link-right')
      .data(rightLinks)
      .join('path')
      .attr('class', 'link-right')
      .attr('d', (d) => linkGen(d) || '')
      .attr('stroke', (d) => COLORS[d.kind].stroke)
      .attr('stroke-width', (d) => (d.kind === 'direct' ? 1.4 : 2.2))
      .attr('stroke-dasharray', (d) => (d.kind === 'direct' ? '4 4' : ''))
      .attr('stroke-opacity', 0.55);

    // Highlight helper
    const setHighlight = (filter: { siteId?: string; exitId?: string } | null) => {
      if (!filter) {
        leftPaths.attr('stroke-opacity', 0.45).attr('stroke-width', (d) => (d.kind === 'direct' ? 1.3 : 2));
        rightPaths.attr('stroke-opacity', 0.55).attr('stroke-width', (d) => (d.kind === 'direct' ? 1.4 : 2.2));
        siteGroups.attr('opacity', 1);
        exitGroups.attr('opacity', 1);
        setHoveredInfo(null);
        return;
      }

      const matchLink = (d: { siteId: string; exitId: string }) =>
        (filter.siteId && d.siteId === filter.siteId) || (filter.exitId && d.exitId === filter.exitId);

      leftPaths
        .attr('stroke-opacity', (d) => (matchLink(d) ? 0.95 : 0.12))
        .attr('stroke-width', (d) => (matchLink(d) ? 2.8 : 1.2));
      rightPaths
        .attr('stroke-opacity', (d) => (matchLink(d) ? 0.98 : 0.12))
        .attr('stroke-width', (d) => (matchLink(d) ? 3 : 1.2));

      siteGroups.attr('opacity', (d) =>
        (filter.siteId && d.id === filter.siteId) || (filter.exitId && d.exitId === filter.exitId) ? 1 : 0.3
      );
      exitGroups.attr('opacity', (d) => {
        if (filter.exitId) return d.id === filter.exitId ? 1 : 0.3;
        if (filter.siteId) {
          const site = positionedSites.find((s) => s.id === filter.siteId);
          return site?.exitId === d.id ? 1 : 0.3;
        }
        return 1;
      });
    };

    // Column 1: Source Node (Chrome PAC Router)
    const srcG = svg.append('g').attr('transform', `translate(${sourceNode.x}, ${sourceNode.y})`);
    srcG
      .append('rect')
      .attr('width', sourceNode.w)
      .attr('height', sourceNode.h)
      .attr('rx', 6)
      .attr('fill', '#131518')
      .attr('stroke', state.connected ? '#38BDF8' : '#374151')
      .attr('stroke-width', 1.4);

    srcG
      .append('text')
      .attr('x', 10)
      .attr('y', 22)
      .attr('fill', '#F3F4F6')
      .attr('font-size', '11.5px')
      .attr('font-weight', '600')
      .text(graph.modeLabel);

    srcG
      .append('text')
      .attr('x', 10)
      .attr('y', 40)
      .attr('fill', state.connected ? '#38BDF8' : '#9CA3AF')
      .attr('font-size', '10px')
      .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .text(graph.transportLabel);

    // Column 2: Active Website Nodes
    const siteGroups = svg
      .append('g')
      .selectAll<SVGGElement, (typeof positionedSites)[number]>('g.site-node')
      .data(positionedSites)
      .join('g')
      .attr('class', 'site-node')
      .attr('transform', (d) => `translate(${d.x}, ${d.y})`)
      .style('cursor', (d) => (d.domain ? 'pointer' : 'default'))
      .on('mouseenter', (_ev, d) => {
        setHighlight({ siteId: d.id });
        const exit = exitById.get(d.exitId);
        setHoveredInfo(`${d.label} → ${exit?.title || 'Direct'} (${exit?.subtitle || 'DIRECT'})`);
      })
      .on('mouseleave', () => setHighlight(null))
      .on('click', (_ev, d) => {
        if (d.domain && onSelectDomain) onSelectDomain(d.domain);
      });

    siteGroups
      .append('rect')
      .attr('width', (d) => d.w)
      .attr('height', (d) => d.h)
      .attr('rx', 6)
      .attr('fill', (d) => COLORS[d.kind].fill)
      .attr('stroke', (d) => COLORS[d.kind].stroke)
      .attr('stroke-opacity', 0.65)
      .attr('stroke-width', 1.1);

    // Accent bar on left of site card
    siteGroups
      .append('rect')
      .attr('width', 3)
      .attr('height', (d) => d.h - 10)
      .attr('x', 4)
      .attr('y', 5)
      .attr('rx', 1.5)
      .attr('fill', (d) => COLORS[d.kind].badge);

    siteGroups
      .append('text')
      .attr('x', 13)
      .attr('y', 16)
      .attr('fill', '#F3F4F6')
      .attr('font-size', '11px')
      .attr('font-weight', '600')
      .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .text((d) => (d.label.length > 22 ? `${d.label.slice(0, 20)}…` : d.label));

    siteGroups
      .append('text')
      .attr('x', 13)
      .attr('y', 30)
      .attr('fill', '#9CA3AF')
      .attr('font-size', '9.5px')
      .text((d) => (d.sublabel.length > 26 ? `${d.sublabel.slice(0, 24)}…` : d.sublabel));

    // Column 3: Assigned Exit Nodes (Countries / Direct)
    const exitGroups = svg
      .append('g')
      .selectAll<SVGGElement, (typeof positionedExits)[number]>('g.exit-node')
      .data(positionedExits)
      .join('g')
      .attr('class', 'exit-node')
      .attr('transform', (d) => `translate(${d.x}, ${d.y})`)
      .style('cursor', 'pointer')
      .on('mouseenter', (_ev, d) => {
        setHighlight({ exitId: d.id });
        setHoveredInfo(
          `Exit Node ${d.title} · ${d.subtitle} · serving ${d.siteCount} ${d.siteCount === 1 ? 'route' : 'routes'}`
        );
      })
      .on('mouseleave', () => setHighlight(null));

    exitGroups
      .append('rect')
      .attr('width', (d) => d.w)
      .attr('height', (d) => d.h)
      .attr('rx', 6)
      .attr('fill', (d) => COLORS[d.kind].fill)
      .attr('stroke', (d) => COLORS[d.kind].stroke)
      .attr('stroke-width', 1.3);

    // Country ISO badge box
    exitGroups
      .append('rect')
      .attr('x', 8)
      .attr('y', 9)
      .attr('width', 30)
      .attr('height', 24)
      .attr('rx', 4)
      .attr('fill', '#0B0C0E')
      .attr('stroke', (d) => COLORS[d.kind].stroke)
      .attr('stroke-opacity', 0.5);

    exitGroups
      .append('text')
      .attr('x', 23)
      .attr('y', 25)
      .attr('text-anchor', 'middle')
      .attr('fill', (d) => COLORS[d.kind].badge)
      .attr('font-size', '10px')
      .attr('font-weight', '700')
      .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .text((d) => d.code.slice(0, 3));

    exitGroups
      .append('text')
      .attr('x', 46)
      .attr('y', 18)
      .attr('fill', '#F3F4F6')
      .attr('font-size', '11.5px')
      .attr('font-weight', '600')
      .text((d) => (d.title.length > 22 ? `${d.title.slice(0, 20)}…` : d.title));

    exitGroups
      .append('text')
      .attr('x', 46)
      .attr('y', 33)
      .attr('fill', '#9CA3AF')
      .attr('font-size', '9.5px')
      .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .text((d) => (d.subtitle.length > 26 ? `${d.subtitle.slice(0, 24)}…` : d.subtitle));
  }, [graph, svgHeight, width, state.connected, onSelectDomain]);

  return (
    <section className="overflow-hidden rounded-lg border border-[#242830] bg-[#131518]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#242830] px-5 py-4">
        <div>
          <h2 className="text-sm font-semibold text-[#F3F4F6]">
            Routing Visualization (Multi-Country D3 Topology)
          </h2>
          <p className="mt-0.5 text-xs text-[#9CA3AF]">
            Live map of active websites to their assigned NordVPN exit countries or direct bypass. Hover any node to
            trace its route.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-[11px] text-[#9CA3AF]">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#22C55E]" />
            Per-Site Country
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#38BDF8]" />
            Primary Tunnel
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#6B7280]" />
            Direct Bypass
          </span>
        </div>
      </div>

      <div ref={containerRef} className="bg-[#0B0C0E] px-2 py-3">
        <svg
          ref={svgRef}
          width={width}
          height={svgHeight}
          viewBox={`0 0 ${width} ${svgHeight}`}
          className="block w-full select-none"
          role="img"
          aria-label="D3 multi-country website routing visualization"
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#242830] bg-[#131518] px-5 py-2.5 text-[11px]">
        <span className="font-mono text-[#D1D5DB]">
          {hoveredInfo ||
            `${graph.sites.length} active route(s) mapped across ${graph.distinctVpnCountries} NordVPN exit ${
              graph.distinctVpnCountries === 1 ? 'country' : 'countries'
            } · Click any site node to inspect in simulated tab`}
        </span>
        <span className="font-mono text-[#6B7280]">D3 SVG · Zero Idle CPU</span>
      </div>
    </section>
  );
};

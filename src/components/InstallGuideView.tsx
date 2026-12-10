import React, { useState } from 'react';
import {
  Activity,
  BookOpen,
  Bot,
  Check,
  Copy,
  Download,
  Flame,
  FolderUp,
  Globe,
  KeyRound,
  Network,
  ShieldAlert,
  Terminal,
  Wrench,
} from 'lucide-react';

interface InstallGuideViewProps {
  onDownloadExtension: () => void;
  downloading: boolean;
}

interface DocSectionMeta {
  id: string;
  num: string;
  title: string;
  icon: React.ComponentType<{ className?: string }>;
}

const DOC_SECTIONS: DocSectionMeta[] = [
  { id: 'install', num: '01', title: 'Install & Upgrade', icon: Download },
  { id: 'auth', num: '02', title: 'NordVPN Auth & Token', icon: KeyRound },
  { id: 'modes', num: '03', title: 'VPN Modes & DoH DNS', icon: Globe },
  { id: 'heatmap', num: '04', title: 'Servers & D3 Heatmap', icon: Flame },
  { id: 'multisite', num: '05', title: 'Per-Site Multi-Country', icon: Network },
  { id: 'health', num: '06', title: 'Tunnel Health & Kill Switch', icon: ShieldAlert },
  { id: 'backup', num: '07', title: 'Import / Export Backups', icon: FolderUp },
  { id: 'agentic', num: '08', title: 'Agent Control & Headless', icon: Bot },
  { id: 'rust', num: '09', title: 'Rust WASM & Helper', icon: Terminal },
  { id: 'troubleshoot', num: '10', title: 'Verify & Troubleshoot', icon: Wrench },
];

function CopyCodeBlock({ code, label }: { code: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard blocked in restricted frame
    }
  };

  return (
    <div className="overflow-hidden rounded-md border border-[#242830] bg-[#0B0C0E]">
      <div className="flex items-center justify-between border-b border-[#1D2129] px-3.5 py-2">
        <span className="font-mono text-[11px] uppercase tracking-wider text-[#9CA3AF]">
          {label || 'Snippet'}
        </span>
        <button
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 rounded border border-[#242830] bg-[#131518] px-2.5 py-1 text-[11px] font-medium text-[#D1D5DB] transition-colors hover:border-[#38BDF8] hover:text-[#F3F4F6]"
        >
          {copied ? <Check className="h-3 w-3 text-[#22C55E]" /> : <Copy className="h-3 w-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed text-[#D1D5DB]">
        {code}
      </pre>
    </div>
  );
}

export function InstallGuideView({ onDownloadExtension, downloading }: InstallGuideViewProps) {
  const [activeId, setActiveId] = useState<string>('install');

  const jumpTo = (id: string) => {
    setActiveId(id);
    const el = document.getElementById(`doc-${id}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="space-y-8">
      {/* Header Banner */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#242830] bg-[#131518] p-6">
        <div className="max-w-2xl space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-[#38BDF8]">
            <BookOpen className="h-3.5 w-3.5" />
            <span>SwiftTunnel Browser v4.0 · End-to-End Manual</span>
          </div>
          <h2 className="text-xl font-semibold tracking-tight text-[#F3F4F6]">
            Complete Setup, Multi-Country Routing &amp; Agent Operations Guide
          </h2>
          <p className="text-sm text-[#9CA3AF]">
            Everything you need to install the Chromium Manifest V3 extension, authenticate with NordVPN, route
            different websites through different countries simultaneously, connect Claude / ChatGPT / MCP / Headless
            Chromium agents anywhere, and enforce the fail-closed Kill Switch. The complete Markdown manual is also
            bundled inside the ZIP as <code className="font-mono text-xs text-[#F3F4F6]">extension/README.md</code>.
          </p>
        </div>
        <button
          onClick={onDownloadExtension}
          disabled={downloading}
          className="inline-flex items-center gap-2 rounded-md bg-[#38BDF8] px-5 py-2.5 text-xs font-semibold text-[#061A24] transition-opacity hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
        >
          <Download className="h-4 w-4" />
          {downloading ? 'Packaging ZIP...' : 'Download Extension v4.0 + Docs'}
        </button>
      </div>

      {/* Layout: Sticky Table of Contents + Full End-to-End Sections */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        <aside className="lg:col-span-3">
          <div className="sticky top-24 rounded-lg border border-[#242830] bg-[#131518] p-4">
            <div className="mb-3 px-2 text-[11px] font-mono uppercase tracking-wider text-[#9CA3AF]">
              Guide Sections
            </div>
            <nav className="space-y-1">
              {DOC_SECTIONS.map((sec) => {
                const Icon = sec.icon;
                const active = activeId === sec.id;
                return (
                  <button
                    key={sec.id}
                    onClick={() => jumpTo(sec.id)}
                    className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                      active
                        ? 'bg-[#1D2129] text-[#38BDF8]'
                        : 'text-[#9CA3AF] hover:bg-[#191C22] hover:text-[#F3F4F6]'
                    }`}
                  >
                    <span className="font-mono text-[10px] opacity-70">{sec.num}</span>
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{sec.title}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </aside>

        <div className="space-y-6 lg:col-span-9">
          {/* 01. Install & Upgrade */}
          <section
            id="doc-install"
            className="scroll-mt-24 rounded-lg border border-[#242830] bg-[#131518] p-6 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-[#F3F4F6]">
                01. Install or Upgrade the Chrome Extension (Zero Dependencies)
              </h3>
                <span className="font-mono text-[11px] text-[#38BDF8]">v4.0.0 · MV3</span>
            </div>
            <p className="text-sm text-[#9CA3AF]">
              Works natively on Chrome, Brave, Edge, Arc, and Vivaldi. All D3 visualizations are bundled locally in{' '}
              <code className="font-mono text-xs text-[#F3F4F6]">extension/core/d3-lite.js</code> with zero external
              CDNs.
            </p>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E] p-4 space-y-2.5">
                <div className="text-xs font-semibold uppercase tracking-wider text-[#F3F4F6]">Fresh Install</div>
                <ol className="space-y-2 text-xs leading-relaxed text-[#D1D5DB]">
                  <li>
                    <strong className="text-[#38BDF8]">1.</strong> Click <strong>Download Extension v4.0</strong> and
                    unzip <code className="font-mono text-[#F3F4F6]">swifttunnel-chrome-extension-v4.0.zip</code>.
                  </li>
                  <li>
                    <strong className="text-[#38BDF8]">2.</strong> Open{' '}
                    <code className="font-mono text-[#F3F4F6]">chrome://extensions</code> (or{' '}
                    <code className="font-mono text-[#F3F4F6]">brave://extensions</code> /{' '}
                    <code className="font-mono text-[#F3F4F6]">edge://extensions</code>).
                  </li>
                  <li>
                    <strong className="text-[#38BDF8]">3.</strong> Turn <strong>Developer mode</strong> ON (top-right).
                  </li>
                  <li>
                    <strong className="text-[#38BDF8]">4.</strong> Click <strong>Load unpacked</strong> and select the{' '}
                    <code className="font-mono text-[#F3F4F6]">extension/</code> folder.
                  </li>
                  <li>
                    <strong className="text-[#38BDF8]">5.</strong> Pin <strong>SwiftTunnel</strong> to the browser
                    toolbar.
                  </li>
                </ol>
              </div>
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E] p-4 space-y-2.5">
                <div className="text-xs font-semibold uppercase tracking-wider text-[#F3F4F6]">
                  Upgrading from v2.x / v3.x
                </div>
                <ol className="space-y-2 text-xs leading-relaxed text-[#D1D5DB]">
                  <li>
                    <strong className="text-[#22C55E]">1.</strong> Extract the new v4.0 ZIP and overwrite your old{' '}
                    <code className="font-mono text-[#F3F4F6]">extension/</code> directory (or load the new folder).
                  </li>
                  <li>
                    <strong className="text-[#22C55E]">2.</strong> Visit{' '}
                    <code className="font-mono text-[#F3F4F6]">chrome://extensions</code> and click the{' '}
                    <strong>Reload (↻)</strong> button on SwiftTunnel.
                  </li>
                  <li>
                    <strong className="text-[#22C55E]">3.</strong> Confirm the card displays version{' '}
                    <code className="font-mono text-[#22C55E]">4.0.0</code>. Your saved credentials and site rules stay
                    intact in Chrome local storage.
                  </li>
                </ol>
              </div>
            </div>
          </section>

          {/* 02. NordVPN Authentication */}
          <section
            id="doc-auth"
            className="scroll-mt-24 rounded-lg border border-[#242830] bg-[#131518] p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-[#F3F4F6]">
              02. Connect Your NordVPN Account (Access Token or Manual Credentials)
            </h3>
            <p className="text-sm text-[#9CA3AF]">
              NordVPN encrypts browser proxy traffic over TLS port <code className="font-mono text-[#F3F4F6]">89</code>{' '}
              on <code className="font-mono text-[#F3F4F6]">*.proxy.nordvpn.com</code>. Authenticate once inside the
              extension&apos;s <strong>Tools</strong> tab:
            </p>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E] p-4 space-y-2">
                <div className="text-xs font-semibold text-[#38BDF8]">Method A · Access Token</div>
                <p className="text-xs leading-relaxed text-[#D1D5DB]">
                  In Nord Account → <strong>Services → NordVPN → Manual setup</strong>, generate a new Access Token.
                  Paste it in SwiftTunnel → <strong>Tools</strong> → click <strong>Verify</strong>. SwiftTunnel fetches
                  your official proxy username, password, and NordLynx key directly from NordVPN&apos;s API.
                </p>
              </div>
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E] p-4 space-y-2">
                <div className="text-xs font-semibold text-[#22C55E]">Method B · Service Creds</div>
                <p className="text-xs leading-relaxed text-[#D1D5DB]">
                  If you prefer not to use a token, copy the <strong>Service username</strong> and{' '}
                  <strong>Service password</strong> from Nord Manual Setup, paste them under{' '}
                  <strong>Manual Service Credentials</strong> in <strong>Tools</strong>, and click{' '}
                  <strong>Save Credentials</strong>.
                </p>
              </div>
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E] p-4 space-y-2">
                <div className="text-xs font-semibold text-[#F59E0B]">Method C · Zero-Token DNS</div>
                <p className="text-xs leading-relaxed text-[#D1D5DB]">
                  No NordVPN account? Switch the <strong>Tunnel</strong> tab to <strong>1.1.1.1 Only</strong> or{' '}
                  <strong>8.8.8.8 Only</strong> to use encrypted DoH probing, leak checks, and privacy tools without any
                  credentials.
                </p>
              </div>
            </div>
            <div className="rounded-md border border-[#242830] bg-[#0F131A] px-4 py-3 text-xs text-[#9CA3AF]">
              <strong className="text-[#F3F4F6]">Privacy Guarantee:</strong> Credentials stay exclusively in your
              browser&apos;s local storage (<code className="font-mono text-[#D1D5DB]">chrome.storage.local</code>) and
              are automatically excluded from all JSON backups and extension ZIP exports.
            </div>
          </section>

          {/* 03. Connection Modes & DoH */}
          <section
            id="doc-modes"
            className="scroll-mt-24 rounded-lg border border-[#242830] bg-[#131518] p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-[#F3F4F6]">
              03. Connection Modes &amp; DNS-over-HTTPS (1.1.1.1, 8.8.8.8, AdGuard, Quad9, Custom)
            </h3>
            <div className="overflow-x-auto rounded-md border border-[#242830]">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#242830] bg-[#0B0C0E] text-[#9CA3AF]">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Mode</th>
                    <th className="px-4 py-2.5 font-semibold">Proxy Tunnel</th>
                    <th className="px-4 py-2.5 font-semibold">DNS / DoH Resolver</th>
                    <th className="px-4 py-2.5 font-semibold">Recommended Use</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1D2129] text-[#D1D5DB]">
                  <tr>
                    <td className="px-4 py-2.5 font-mono text-[#38BDF8]">VPN Only</td>
                    <td className="px-4 py-2.5">NordVPN TLS :89</td>
                    <td className="px-4 py-2.5">NordVPN Tunnel DNS</td>
                    <td className="px-4 py-2.5 text-[#9CA3AF]">Pure NordVPN tunnel without DoH override</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-mono text-[#38BDF8]">1.1.1.1 + VPN</td>
                    <td className="px-4 py-2.5">NordVPN TLS :89</td>
                    <td className="px-4 py-2.5">Cloudflare 1.1.1.1 DoH</td>
                    <td className="px-4 py-2.5 text-[#9CA3AF]">Lowest-latency global DNS + encrypted VPN exit</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-mono text-[#38BDF8]">8.8.8.8 + VPN</td>
                    <td className="px-4 py-2.5">NordVPN TLS :89</td>
                    <td className="px-4 py-2.5">Google 8.8.8.8 DoH</td>
                    <td className="px-4 py-2.5 text-[#9CA3AF]">Google Public DNS + encrypted VPN exit</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-mono text-[#F59E0B]">1.1.1.1 Only</td>
                    <td className="px-4 py-2.5">Direct (Off)</td>
                    <td className="px-4 py-2.5">Cloudflare 1.1.1.1 DoH</td>
                    <td className="px-4 py-2.5 text-[#9CA3AF]">DNS checks &amp; trace without VPN routing</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-mono text-[#F59E0B]">8.8.8.8 Only</td>
                    <td className="px-4 py-2.5">Direct (Off)</td>
                    <td className="px-4 py-2.5">Google 8.8.8.8 DoH</td>
                    <td className="px-4 py-2.5 text-[#9CA3AF]">Google DoH diagnostics without VPN routing</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="text-xs leading-relaxed text-[#9CA3AF]">
              You can override the DoH preset independently inside <strong>Tunnel → DNS Preset</strong> (
              <code className="font-mono text-[#D1D5DB]">Mode Default</code>,{' '}
              <code className="font-mono text-[#D1D5DB]">1.1.1.1</code>,{' '}
              <code className="font-mono text-[#D1D5DB]">8.8.8.8</code>,{' '}
              <code className="font-mono text-[#D1D5DB]">AdGuard 94.140.14.14</code>,{' '}
              <code className="font-mono text-[#D1D5DB]">Quad9 9.9.9.9</code>) or enter a public{' '}
              <code className="font-mono text-[#D1D5DB]">https://.../dns-query</code> endpoint under{' '}
              <strong>Tools → Custom DoH</strong>.
            </p>
          </section>

          {/* 04. Server Search & D3 Heatmap */}
          <section
            id="doc-heatmap"
            className="scroll-mt-24 rounded-lg border border-[#242830] bg-[#131518] p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-[#F3F4F6]">
              04. Server Search &amp; D3 Server Latency Heatmap
            </h3>
            <p className="text-sm text-[#9CA3AF]">
              Open the <strong>Servers</strong> tab inside the extension popup (or Workbench) to search live NordVPN
              nodes and benchmark real response times before connecting.
            </p>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E] p-4 space-y-2">
                <div className="text-xs font-semibold text-[#F3F4F6]">Supported Search Queries</div>
                <ul className="space-y-1.5 text-xs text-[#D1D5DB]">
                  <li>
                    <code className="font-mono text-[#38BDF8]">india</code>,{' '}
                    <code className="font-mono text-[#38BDF8]">united states</code>,{' '}
                    <code className="font-mono text-[#38BDF8]">singapore</code>,{' '}
                    <code className="font-mono text-[#38BDF8]">london</code> — Country or city filter
                  </li>
                  <li>
                    <code className="font-mono text-[#38BDF8]">#5645</code>,{' '}
                    <code className="font-mono text-[#38BDF8]">us#5645</code>,{' '}
                    <code className="font-mono text-[#38BDF8]">in217</code> — Direct server code lookup
                  </li>
                  <li>
                    <code className="font-mono text-[#38BDF8]">100-115</code> or{' '}
                    <code className="font-mono text-[#38BDF8]">us 5000-5020</code> — Server number ranges (up to 50)
                  </li>
                  <li>
                    <code className="font-mono text-[#38BDF8]">us13599.proxy.nordvpn.com</code> — Exact hostname match
                  </li>
                </ul>
              </div>
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E] p-4 space-y-2">
                <div className="text-xs font-semibold text-[#F3F4F6]">Using the D3 Latency Heatmap</div>
                <ol className="space-y-1.5 text-xs text-[#D1D5DB]">
                  <li>
                    <strong className="text-[#38BDF8]">1.</strong> Click the <strong>Heatmap</strong> button in the{' '}
                    <strong>Servers</strong> tab.
                  </li>
                  <li>
                    <strong className="text-[#38BDF8]">2.</strong> SwiftTunnel probes up to 18 visible{' '}
                    <code className="font-mono text-[#F3F4F6]">*.proxy.nordvpn.com:89</code> nodes in parallel (bypassing
                    any active VPN so RTT is true direct latency).
                  </li>
                  <li>
                    <strong className="text-[#38BDF8]">3.</strong> Tiles shade continuously:{' '}
                    <span className="text-[#22C55E]">Emerald (&lt;120ms)</span> →{' '}
                    <span className="text-[#38BDF8]">Cyan (120–240ms)</span> →{' '}
                    <span className="text-[#F59E0B]">Amber (240–400ms)</span> →{' '}
                    <span className="text-[#EF4444]">Crimson (400ms+)</span>.
                  </li>
                  <li>
                    <strong className="text-[#38BDF8]">4.</strong> Click <strong>Fastest</strong> to auto-connect to the
                    lowest-ping server, or click any tile directly.
                  </li>
                </ol>
              </div>
            </div>
          </section>

          {/* 05. Per-Website Focus & Multi-Country Routing */}
          <section
            id="doc-multisite"
            className="scroll-mt-24 rounded-lg border border-[#242830] bg-[#131518] p-6 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-[#F3F4F6]">
                05. Per-Website Focus &amp; Multi-Country Routing + D3 Routing Map
              </h3>
              <span className="font-mono text-[11px] text-[#22C55E]">Simultaneous Exit Countries</span>
            </div>
            <p className="text-sm text-[#9CA3AF]">
              Route <strong>Site 1 through the United States</strong>, <strong>Site 2 through India</strong>, and{' '}
              <strong>Site 3 through Japan or Direct ISP</strong> at the exact same time in one Chrome window.
            </p>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E] p-3.5">
                <div className="text-xs font-semibold text-[#38BDF8]">Focus Only</div>
                <p className="mt-1 text-xs text-[#9CA3AF]">
                  ONLY websites in your list use VPN (each on its chosen country or Default Tunnel). Every other site
                  goes fast <strong>DIRECT</strong>.
                </p>
              </div>
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E] p-3.5">
                <div className="text-xs font-semibold text-[#22C55E]">All Websites</div>
                <p className="mt-1 text-xs text-[#9CA3AF]">
                  Unlisted websites use your primary Tunnel server, while listed sites with a country override exit
                  through their pinned country.
                </p>
              </div>
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E] p-3.5">
                <div className="text-xs font-semibold text-[#F59E0B]">Exclude List</div>
                <p className="mt-1 text-xs text-[#9CA3AF]">
                  Everything routes through your primary VPN server EXCEPT listed domains, which always bypass{' '}
                  <strong>DIRECT</strong>.
                </p>
              </div>
            </div>

            <div className="rounded-md border border-[#1E3A4C] bg-[#0D161E] p-4 space-y-2.5">
              <div className="text-xs font-semibold text-[#38BDF8]">
                Walkthrough: Site 1 → United States (US) &amp; Site 2 → India (IN)
              </div>
              <ol className="space-y-1.5 text-xs leading-relaxed text-[#D1D5DB]">
                <li>
                  <strong className="text-[#38BDF8]">Step 1:</strong> In the <strong>Tunnel</strong> tab, pick{' '}
                  <code className="font-mono text-[#F3F4F6]">VPN Only</code> (or{' '}
                  <code className="font-mono text-[#F3F4F6]">1.1.1.1 + VPN</code>) and click <strong>Connect</strong>.
                </li>
                <li>
                  <strong className="text-[#38BDF8]">Step 2:</strong> Open the <strong>Sites</strong> tab and select{' '}
                  <strong>Focus Only</strong> (or <strong>All Websites</strong>).
                </li>
                <li>
                  <strong className="text-[#38BDF8]">Step 3:</strong> Type <code className="font-mono text-[#F3F4F6]">ipinfo.io</code>{' '}
                  (or click <strong>Focus Current Tab</strong>) → click <strong>Add</strong> → open its{' '}
                  <strong>Location</strong> dropdown → pick <strong>United States (US)</strong>.
                </li>
                <li>
                  <strong className="text-[#38BDF8]">Step 4:</strong> Type <code className="font-mono text-[#F3F4F6]">ifconfig.me</code>{' '}
                  → click <strong>Add</strong> → open its <strong>Location</strong> dropdown → pick{' '}
                  <strong>India (IN)</strong>.
                </li>
                <li>
                  <strong className="text-[#38BDF8]">Step 5:</strong> Watch the <strong>D3 Routing Map</strong> at the
                  top of the <strong>Sites</strong> tab update live with green multi-country links. Click{' '}
                  <strong>Test</strong> on each site card or open both sites in separate browser tabs to confirm each
                  reports its own country IP simultaneously.
                </li>
              </ol>
            </div>

            <p className="text-xs text-[#9CA3AF]">
              <strong className="text-[#F3F4F6]">Normalization tip:</strong> Adding{' '}
              <code className="font-mono text-[#D1D5DB]">https://www.netflix.com/browse</code> automatically normalizes
              to <code className="font-mono text-[#D1D5DB]">netflix.com</code> so the root domain and all subdomains
              match cleanly. Wildcards like <code className="font-mono text-[#D1D5DB]">*.example.com</code> are also
              supported.
            </p>
          </section>

          {/* 06. Tunnel Health & Kill Switch */}
          <section
            id="doc-health"
            className="scroll-mt-24 rounded-lg border border-[#242830] bg-[#131518] p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-[#F3F4F6]">
              06. Real-Time Tunnel Health Monitor &amp; Fail-Closed Kill Switch
            </h3>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E] p-4 space-y-2.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#38BDF8]">
                  <Activity className="h-3.5 w-3.5" />
                  <span>Tunnel Health Bar &amp; D3 Sparkline</span>
                </div>
                <p className="text-xs leading-relaxed text-[#D1D5DB]">
                  Pinned at the top of the extension popup across all 4 tabs. Click the bar to expand the live D3
                  sparkline plotting the last 16 samples of <strong>NordVPN TLS :89 RTT</strong> and{' '}
                  <strong>DoH latency</strong>, rolling stability %, and <code className="font-mono">15s</code> /{' '}
                  <code className="font-mono">30s</code> / <code className="font-mono">Pause</code> /{' '}
                  <code className="font-mono">Ping Now</code> controls. Stops automatically when the popup closes so
                  background CPU usage is zero.
                </p>
              </div>
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E] p-4 space-y-2.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#EF4444]">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  <span>Fail-Closed Kill Switch + Leak Shield</span>
                </div>
                <p className="text-xs leading-relaxed text-[#D1D5DB]">
                  Enable <strong>Kill Switch</strong> in <strong>Tools</strong>. If Chrome fires{' '}
                  <code className="font-mono text-[#F3F4F6]">onProxyError</code> or a live heartbeat loses the tunnel,
                  SwiftTunnel locks Chrome&apos;s PAC script to{' '}
                  <code className="font-mono text-[#EF4444]">PROXY 127.0.0.1:1</code> (non-listening sinkhole) and
                  turns the toolbar badge red (<code className="font-mono text-[#EF4444]">BLK</code>), blocking all
                  traffic until you hop to a healthy node or disable Kill Switch. Pair with{' '}
                  <strong>WebRTC Leak Shield</strong> and <strong>LAN Bypass</strong> in <strong>Tools</strong>.
                </p>
              </div>
            </div>
          </section>

          {/* 07. Import / Export Backups */}
          <section
            id="doc-backup"
            className="scroll-mt-24 rounded-lg border border-[#242830] bg-[#131518] p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-[#F3F4F6]">
              07. Importing &amp; Exporting Website Lists &amp; Secret-Free Backups
            </h3>
            <p className="text-sm text-[#9CA3AF]">
              Move your site rules between Chrome profiles or machines in seconds. Use <strong>Sites → Export / Import</strong>{' '}
              for plain-text domain lists, or <strong>Tools → Export JSON / Import JSON</strong> for full configuration
              backups including per-site country overrides.
            </p>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <CopyCodeBlock
                label="swifttunnel-websites.txt (Import / Export)"
                code={`# Lines starting with # are ignored
ipinfo.io
ifconfig.me
*.bbc.co.uk
github.com`}
              />
              <CopyCodeBlock
                label="swifttunnel-browser-backup.json (Secret-Free)"
                code={`{
  "schemaVersion": 2,
  "secretsExcluded": true,
  "connectionMode": "vpn_only",
  "siteRoutingMode": "focus_only",
  "killSwitchEnabled": true,
  "focusRules": [
    { "domain": "ipinfo.io", "countryCode": "US", "pinnedProxyHostname": "us13599.proxy.nordvpn.com" },
    { "domain": "ifconfig.me", "countryCode": "IN", "pinnedProxyHostname": "in217.proxy.nordvpn.com" }
  ]
}`}
              />
            </div>
          </section>

          {/* 08. Universal Agentic Control & Headless Chromium */}
          <section
            id="doc-agentic"
            className="scroll-mt-24 rounded-lg border border-[#242830] bg-[#131518] p-6 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-[#F3F4F6]">
                08. Universal Agentic Control (Claude · ChatGPT · MCP · Headless Chromium)
              </h3>
              <span className="font-mono text-[11px] text-[#38BDF8]">19 Unified Tools · v4.0</span>
            </div>
            <p className="text-sm text-[#9CA3AF]">
              Disabled by default. Toggle <strong>Enable Agent Access</strong> inside the extension{' '}
              <strong>Tools</strong> tab (or <code className="font-mono text-[#F3F4F6]">extension/agent.html</code>),
              choose a permission tier (<code className="font-mono text-[#D1D5DB]">read_only</code>,{' '}
              <code className="font-mono text-[#D1D5DB]">standard</code>, or{' '}
              <code className="font-mono text-[#D1D5DB]">full</code>), configure a custom loopback{' '}
              <strong>Bridge URL</strong> if running on an alternate port (e.g. <code className="font-mono text-[#D1D5DB]">PORT=3100</code>),
              and copy your revocable <code className="font-mono text-[#38BDF8]">st_agent_*</code> pairing token.
            </p>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E] p-4 space-y-1.5">
                <div className="text-xs font-semibold text-[#38BDF8]">
                  A · Claude Desktop / Claude Code / Cursor (MCP)
                </div>
                <p className="text-xs leading-relaxed text-[#9CA3AF]">
                  Connect via HTTP MCP (<code className="font-mono text-[#D1D5DB]">http://127.0.0.1:3000/api/agent/mcp</code>{' '}
                  with <code className="font-mono text-[#D1D5DB]">Authorization: Bearer &lt;token&gt;</code>) or use the
                  zero-dependency stdio bridge <code className="font-mono text-[#D1D5DB]">mcp/swifttunnel-mcp.mjs</code>.
                  Supports full MCP <code className="font-mono text-[#D1D5DB]">initialize</code>,{' '}
                  <code className="font-mono text-[#D1D5DB]">ping</code>, <code className="font-mono text-[#D1D5DB]">tools/list</code>,
                  and <code className="font-mono text-[#D1D5DB]">tools/call</code> with a 20s MV3 service-worker keepalive.
                </p>
              </div>
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E] p-4 space-y-1.5">
                <div className="text-xs font-semibold text-[#22C55E]">
                  B · ChatGPT Actions / OpenAI SDK / REST
                </div>
                <p className="text-xs leading-relaxed text-[#9CA3AF]">
                  Import the live OpenAPI 3.1 schema at{' '}
                  <code className="font-mono text-[#D1D5DB]">/api/agent/openapi.json</code> or invoke{' '}
                  <code className="font-mono text-[#D1D5DB]">POST /api/agent/tools/:tool</code> with your Bearer token.
                  Single-call atomic connect supports <code className="font-mono text-[#D1D5DB]">country</code>,{' '}
                  <code className="font-mono text-[#D1D5DB]">siteRoutingMode</code>, and{' '}
                  <code className="font-mono text-[#D1D5DB]">domains[]</code>.
                </p>
              </div>
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E] p-4 space-y-1.5">
                <div className="text-xs font-semibold text-[#F59E0B]">
                  C · Browser Agent Console Tab (agent.html)
                </div>
                <p className="text-xs leading-relaxed text-[#9CA3AF]">
                  Click <strong>Open Agent Console Tab</strong> in <strong>Tools</strong> for accessible controls and a
                  secret-redacted JSON Batch Runner (<code className="font-mono text-[#D1D5DB]">#agent-batch-input</code> +{' '}
                  <code className="font-mono text-[#D1D5DB]">#btn-run-batch</code>) tailored to Claude in Chrome,
                  Computer Use, and Playwright.
                </p>
              </div>
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E] p-4 space-y-1.5">
                <div className="text-xs font-semibold text-[#A855F7]">
                  D · Pure-Rust Native MCP (127.0.0.1:3939)
                </div>
                <p className="text-xs leading-relaxed text-[#9CA3AF]">
                  Enable <strong>Allow Rust Native Agent Bridge</strong> in <strong>Tools</strong> with{' '}
                  <code className="font-mono text-[#D1D5DB]">swifttunnel-helper</code> installed to serve MCP directly
                  from Rust without running Node.js.
                </p>
              </div>
            </div>

            <div className="rounded-md border border-[#1E3A4C] bg-[#0D161E] p-4 space-y-2.5">
              <div className="text-xs font-semibold text-[#38BDF8]">
                Headless Browser Support (Playwright / Puppeteer with --headless=new)
              </div>
              <p className="text-xs leading-relaxed text-[#D1D5DB]">
                Agents running a headless browser <strong>can</strong> route traffic through US or any other NordVPN
                country, provided they launch full Chromium with{' '}
                <code className="font-mono text-[#F3F4F6]">--headless=new</code> and a persistent profile directory
                (standard <code className="font-mono text-[#F3F4F6]">chrome-headless-shell</code> does not load MV3
                extensions). For fresh headless profiles, verify NordVPN credentials in <strong>Tools</strong> or via
                the write-only <code className="font-mono text-[#F3F4F6]">configure_nord_credentials</code> tool
                (Full tier), then call <code className="font-mono text-[#F3F4F6]">connect</code> with{' '}
                <code className="font-mono text-[#F3F4F6]">domains</code> or{' '}
                <code className="font-mono text-[#F3F4F6]">siteRoutingMode: &quot;all_traffic&quot;</code>.
              </p>
              <CopyCodeBlock
                label="Playwright Persistent Headless Chromium + Atomic US Route"
                code={`const context = await chromium.launchPersistentContext('/path/to/profile', {
  channel: 'chromium',
  args: [
    '--headless=new',
    '--disable-extensions-except=/abs/path/to/extension',
    '--load-extension=/abs/path/to/extension',
  ],
});
// Atomic 1-call US route via MCP/REST (after NordVPN credentials are verified in Tools or Full tier):
// POST /api/agent/tools/connect  { "country": "US", "siteRoutingMode": "focus_only", "domains": ["example.com"] }`}
              />
            </div>
          </section>

          {/* 09. Rust Core & Local Helper */}
          <section
            id="doc-rust"
            className="scroll-mt-24 rounded-lg border border-[#242830] bg-[#131518] p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-[#F3F4F6]">
              09. Optional: Build the Rust WASM Core &amp; Native Tokio Helper
            </h3>
            <p className="text-sm text-[#9CA3AF]">
              The extension runs out-of-the-box with zero build tools because{' '}
              <code className="font-mono text-xs text-[#F3F4F6]">extension/core/engine.js</code> mirrors{' '}
              <code className="font-mono text-xs text-[#F3F4F6]">rust/crates/swifttunnel-core/src/lib.rs</code> 1:1.
              Optionally compile the Rust WASM bundle and native messaging binary for local SOCKS5/WireGuard bridging
              and native MCP (<code className="font-mono text-xs text-[#F3F4F6]">127.0.0.1:3939</code>):
            </p>
            <CopyCodeBlock
              label="Build & Register Native Messaging Host (Linux / macOS)"
              code={`# 1. Install wasm-pack if not already installed
cargo install wasm-pack

# 2. Compile swifttunnel-core (WASM opt-level="z", LTO) & swifttunnel-helper
cd rust
chmod +x build.sh
./build.sh

# 3. Install native helper binary & Chrome manifest
sudo cp target/release/swifttunnel-helper /usr/local/bin/
cp native-messaging/com.swifttunnel.helper.json \\
   ~/.config/google-chrome/NativeMessagingHosts/`}
            />
            <p className="text-xs text-[#9CA3AF]">
              Edit <code className="font-mono text-[#F3F4F6]">com.swifttunnel.helper.json</code> and replace{' '}
              <code className="font-mono text-[#38BDF8]">REPLACE_WITH_YOUR_EXTENSION_ID</code> with the ID shown on{' '}
              <code className="font-mono text-[#F3F4F6]">chrome://extensions</code>.
            </p>
          </section>

          {/* 10. Verification & Troubleshooting */}
          <section
            id="doc-troubleshoot"
            className="scroll-mt-24 rounded-lg border border-[#242830] bg-[#131518] p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-[#F3F4F6]">
              10. Live Verification Checklist &amp; Troubleshooting
            </h3>
            <div className="space-y-3">
              {[
                {
                  q: 'Site fails to load or Chrome prompts for proxy username/password',
                  a: 'Open Tools and re-verify your NordVPN Access Token (or re-save Manual Service Credentials). SwiftTunnel handles proxy auth automatically per request and cancels after 2 failed retries to prevent infinite dialogs.',
                },
                {
                  q: 'All websites fail with ERR_PROXY_CONNECTION_FAILED',
                  a: 'Check if the Kill Switch tripped (red BLK badge on toolbar). Open Servers and pick a healthy low-ping node via the Heatmap, click Hop Node in Tunnel, or turn Kill Switch off in Tools.',
                },
                {
                  q: 'Focused website still shows my real ISP IP',
                  a: 'Verify three things: (1) Tunnel tab is Connected, (2) Mode is VPN Only / 1.1.1.1 + VPN / 8.8.8.8 + VPN (not DNS-Only), and (3) Sites tab is on Focus Only or All Websites with the domain enabled. Click Test on the site card to inspect its live PAC decision.',
                },
                {
                  q: 'Agent receives 401 Unauthorized or 503 Extension bridge offline',
                  a: 'Open the extension Tools tab, confirm Enable Agent Access is ON, copy the current st_agent_* pairing token, and verify the Workbench Agent Hub shows Paired. Click Revoke & Lock anytime to rotate tokens.',
                },
                {
                  q: 'Extension does not load in headless Playwright or Puppeteer',
                  a: 'Default chrome-headless-shell binaries ignore Chrome extensions. Switch to full Chromium with launchPersistentContext and pass --headless=new along with --load-extension=/path/to/extension.',
                },
                {
                  q: 'How to confirm zero DNS or WebRTC leaks',
                  a: 'Open Tools → click Run Leak & DoH Check. It queries Cloudflare 1.1.1.1 trace and your active DoH resolver, reporting your exit IP, POP, TLS version, whether the exit IP matches your NordVPN node, and DoH latency.',
                },
              ].map((item) => (
                <div
                  key={item.q}
                  className="rounded-md border border-[#242830] bg-[#0B0C0E] p-4 space-y-1.5"
                >
                  <div className="text-xs font-semibold text-[#F3F4F6]">{item.q}</div>
                  <p className="text-xs leading-relaxed text-[#9CA3AF]">{item.a}</p>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

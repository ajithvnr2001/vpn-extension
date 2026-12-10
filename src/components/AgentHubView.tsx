import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bot,
  Check,
  Copy,
  Download,
  Play,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { AGENT_TOOLS } from '../lib/agentSchema';

type ClientPreset = 'claude_mcp' | 'chrome_agent' | 'chatgpt_actions' | 'rust_native';

interface BridgeStatusResponse {
  paired: boolean;
  extensionId: string | null;
  version: string | null;
  connectedAt: string | null;
  lastSeenAt: string | null;
  status: {
    connected?: boolean;
    connectionMode?: string;
    siteRoutingMode?: string;
    killSwitchEnabled?: boolean;
    killSwitchTripped?: boolean;
    activeServer?: {
      name?: string;
      countryCode?: string;
      proxyHostname?: string;
    } | null;
    agentControl?: {
      permissionTier?: string;
    };
  } | null;
  toolsCount: number;
}

export function AgentHubView() {
  const [bridge, setBridge] = useState<BridgeStatusResponse | null>(null);
  const [loadingBridge, setLoadingBridge] = useState(true);
  const [clientTab, setClientTab] = useState<ClientPreset>('claude_mcp');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Live Playground state (pairing token stays in React memory ONLY)
  const [pairingToken, setPairingToken] = useState('');
  const [selectedTool, setSelectedTool] = useState<string>('get_status');
  const [argsText, setArgsText] = useState('{}');
  const [runningTool, setRunningTool] = useState(false);
  const [playgroundOut, setPlaygroundOut] = useState<string>(
    'Select a tool, enter your Agent Pairing Token from Extension -> Tools -> Agent Access, and click Execute Live Tool.'
  );

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3000';

  const fetchBridgeStatus = useCallback(async () => {
    try {
      const resp = await fetch('/api/agent/bridge-status', { cache: 'no-store' });
      if (resp.ok) {
        const data = (await resp.json()) as BridgeStatusResponse;
        setBridge(data);
      }
    } catch {
      // ignore transient network errors
    } finally {
      setLoadingBridge(false);
    }
  }, []);

  useEffect(() => {
    fetchBridgeStatus();
    const id = setInterval(fetchBridgeStatus, 5000);
    return () => clearInterval(id);
  }, [fetchBridgeStatus]);

  const copySnippet = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // Clipboard blocked in restricted context
    }
  };

  const selectedToolMeta = useMemo(
    () => AGENT_TOOLS.find((t) => t.name === selectedTool) || AGENT_TOOLS[0],
    [selectedTool]
  );

  const handleSelectTool = (name: string) => {
    setSelectedTool(name);
    const meta = AGENT_TOOLS.find((t) => t.name === name);
    setArgsText(JSON.stringify(meta?.sampleArgs || {}, null, 2));
  };

  const handleExecuteTool = async () => {
    if (!pairingToken.trim()) {
      setPlaygroundOut(
        'Enter your Agent Pairing Token from Chrome Extension -> Tools -> Agent Access first.'
      );
      return;
    }
    let parsedArgs: Record<string, unknown> = {};
    try {
      parsedArgs = argsText.trim() ? JSON.parse(argsText) : {};
    } catch (err) {
      setPlaygroundOut(`Invalid JSON arguments: ${err instanceof Error ? err.message : 'Syntax error'}`);
      return;
    }

    setRunningTool(true);
    try {
      const resp = await fetch(`/api/agent/tools/${encodeURIComponent(selectedTool)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${pairingToken.trim()}`,
          'X-Agent-Client': 'Workbench Playground',
        },
        body: JSON.stringify(parsedArgs),
      });
      const json = await resp.json();
      setPlaygroundOut(JSON.stringify(json, null, 2));
      fetchBridgeStatus();
    } catch (err) {
      setPlaygroundOut(`Request failed: ${err instanceof Error ? err.message : 'Network error'}`);
    } finally {
      setRunningTool(false);
    }
  };

  const claudeMcpConfig = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            swifttunnel: {
              command: 'node',
              args: ['/ABS/PATH/TO/unzipped/mcp/swifttunnel-mcp.mjs'],
              env: {
                SWIFTTUNNEL_BRIDGE_URL: 'http://127.0.0.1:3000',
                SWIFTTUNNEL_TOKEN: pairingToken.trim() || 'PASTE_AGENT_PAIRING_TOKEN',
              },
            },
          },
        },
        null,
        2
      ),
    [pairingToken]
  );

  const claudeCodeCommand = useMemo(
    () =>
      `claude mcp add swifttunnel -- node /ABS/PATH/TO/mcp/swifttunnel-mcp.mjs`,
    []
  );

  const browserAgentPrompt = useMemo(
    () =>
      `Open chrome-extension://${bridge?.extensionId || '<YOUR_EXTENSION_ID>'}/agent.html in Chromium.\n` +
      `Use the labeled controls or paste JSON commands into #agent-batch-input, click #btn-run-batch, and inspect #agent-batch-output.\n` +
      `Example to route Site 1 via US and Site 2 via India:\n` +
      `[\n` +
      `  { "tool": "connect", "args": { "country": "US", "connectionMode": "vpn_only" } },\n` +
      `  { "tool": "set_site_rule", "args": { "domain": "ipinfo.io", "country": "US" } },\n` +
      `  { "tool": "set_site_rule", "args": { "domain": "ifconfig.me", "country": "India" } }\n` +
      `]`,
    [bridge?.extensionId]
  );

  const chatGptSetupSnippet = useMemo(
    () =>
      `# 1. OpenAPI 3.1 Schema URL (Import into ChatGPT Custom GPT Actions or OpenAI Tools):\n` +
      `${origin}/api/agent/openapi.json\n\n` +
      `# 2. Authentication: API Key -> Bearer\n` +
      `# Paste your Agent Pairing Token from Extension -> Tools -> Agent Access\n\n` +
      `# 3. Direct cURL / Local OpenAI Script Test:\n` +
      `curl -X POST http://127.0.0.1:3000/api/agent/tools/set_site_rule \\\n` +
      `  -H "Authorization: Bearer ${pairingToken.trim() || 'PASTE_PAIRING_TOKEN'}" \\\n` +
      `  -H "Content-Type: application/json" \\\n` +
      `  -d '{"domain":"ifconfig.me","country":"India"}'`,
    [origin, pairingToken]
  );

  const rustNativeSnippet = useMemo(
    () =>
      `# Pure-Rust Persistent Native Bridge (No Node.js needed after build)\n` +
      `cd rust && ./build.sh\n\n` +
      `# 1. Register com.swifttunnel.helper.json with your Chrome Extension ID\n` +
      `# 2. Extension -> Tools -> Enable "Rust Native Messaging Bridge"\n` +
      `# 3. Rust helper exposes loopback MCP JSON-RPC on http://127.0.0.1:3939/api/agent/mcp\n\n` +
      `curl -X POST http://127.0.0.1:3939/api/agent/mcp \\\n` +
      `  -H "Authorization: Bearer ${pairingToken.trim() || 'PASTE_PAIRING_TOKEN'}" \\\n` +
      `  -H "Content-Type: application/json" \\\n` +
      `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_status","arguments":{}}}'`,
    [pairingToken]
  );

  return (
    <div className="space-y-8">
      {/* Live Bridge Status Strip */}
      <div className="rounded-lg border border-[#242830] bg-[#131518] p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-mono text-[#38BDF8]">
              <Bot className="h-4 w-4" />
              <span>Universal Agent Hub · MCP + OpenAPI 3.1 + Browser Console + Rust Native</span>
            </div>
            <h2 className="text-lg font-semibold text-[#F3F4F6]">
              Connect Claude, ChatGPT, or Any Chromium Agent Anywhere
            </h2>
            <p className="max-w-3xl text-sm text-[#9CA3AF]">
              Enable <strong className="text-[#F3F4F6]">Agent Control</strong> inside the SwiftTunnel Chrome Extension
              (<strong>Tools</strong> tab) to pair with this local bridge or open the full-tab{' '}
              <code className="font-mono text-xs text-[#F3F4F6]">agent.html</code> console inside Chromium.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="rounded-md border border-[#242830] bg-[#0B0C0E] px-4 py-2.5 text-right">
              <div className="text-[11px] text-[#9CA3AF]">Chrome Extension Bridge</div>
              <div
                className={`font-mono text-xs font-semibold tabular-nums ${
                  loadingBridge
                    ? 'text-[#9CA3AF]'
                    : bridge?.paired
                      ? 'text-[#22C55E]'
                      : 'text-[#F59E0B]'
                }`}
              >
                {loadingBridge
                  ? 'Checking...'
                  : bridge?.paired
                    ? `Paired · v${bridge.version} · ${bridge.status?.agentControl?.permissionTier || 'standard'}`
                    : 'Waiting for Extension'}
              </div>
            </div>
            <button
              onClick={fetchBridgeStatus}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#242830] bg-[#1B1E23] px-3.5 py-2.5 text-xs font-medium text-[#F3F4F6] hover:border-[#38BDF8] whitespace-nowrap shrink-0"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>
          </div>
        </div>

        {bridge?.paired && bridge.status && (
          <div className="mt-4 flex flex-wrap items-center gap-4 border-t border-[#242830] pt-3 font-mono text-xs text-[#D1D5DB] tabular-nums">
            <span>Ext ID: {bridge.extensionId}</span>
            <span aria-hidden="true">·</span>
            <span>
              Tunnel: {bridge.status.connected ? (bridge.status.killSwitchTripped ? 'Kill Switch Locked' : 'Protected') : 'Standby'}
            </span>
            <span aria-hidden="true">·</span>
            <span>Node: {bridge.status.activeServer?.name || 'Auto'}</span>
            <span aria-hidden="true">·</span>
            <span>Mode: {bridge.status.connectionMode} / {bridge.status.siteRoutingMode}</span>
          </div>
        )}
      </div>

      {/* Main 2-Column Layout: Setup Presets + Live Tool Playground */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Left: Client Setup Guides */}
        <section className="space-y-4 rounded-lg border border-[#242830] bg-[#131518] p-6 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-semibold text-[#F3F4F6]">01. Client Integration Setup</h3>
            <div className="flex flex-wrap gap-1 rounded-md border border-[#242830] bg-[#0B0C0E] p-1">
              {(
                [
                  { id: 'claude_mcp', label: 'Claude MCP' },
                  { id: 'chrome_agent', label: 'Chrome Agent Tab' },
                  { id: 'chatgpt_actions', label: 'ChatGPT / OpenAI' },
                  { id: 'rust_native', label: 'Rust Native' },
                ] as { id: ClientPreset; label: string }[]
              ).map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setClientTab(tab.id)}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    clientTab === tab.id
                      ? 'bg-[#1B1E23] text-[#38BDF8]'
                      : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {clientTab === 'claude_mcp' && (
            <div className="space-y-4">
              <p className="text-sm text-[#9CA3AF]">
                Connect <strong className="text-[#F3F4F6]">Claude Desktop</strong>,{' '}
                <strong className="text-[#F3F4F6]">Claude Code</strong>, or{' '}
                <strong className="text-[#F3F4F6]">Cursor</strong> using the bundled zero-dependency stdio MCP runner (
                <code className="font-mono text-xs text-[#F3F4F6]">mcp/swifttunnel-mcp.mjs</code>) or directly over HTTP
                at <code className="font-mono text-xs text-[#F3F4F6]">{origin}/api/agent/mcp</code>.
              </p>
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E]">
                <div className="flex items-center justify-between border-b border-[#1D2129] px-3.5 py-2">
                  <span className="font-mono text-xs text-[#9CA3AF]">claude_desktop_config.json / .mcp.json</span>
                  <button
                    onClick={() => copySnippet('mcp_json', claudeMcpConfig)}
                    className="inline-flex items-center gap-1.5 rounded border border-[#242830] bg-[#131518] px-2.5 py-1 text-xs text-[#D1D5DB] hover:border-[#38BDF8]"
                  >
                    {copiedId === 'mcp_json' ? <Check className="h-3 w-3 text-[#22C55E]" /> : <Copy className="h-3 w-3" />}
                    {copiedId === 'mcp_json' ? 'Copied' : 'Copy JSON'}
                  </button>
                </div>
                <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed text-[#D1D5DB]">
                  {claudeMcpConfig}
                </pre>
              </div>
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E]">
                <div className="flex items-center justify-between border-b border-[#1D2129] px-3.5 py-2">
                  <span className="font-mono text-xs text-[#9CA3AF]">Claude Code CLI Quick Register</span>
                  <button
                    onClick={() => copySnippet('claude_cli', claudeCodeCommand)}
                    className="inline-flex items-center gap-1.5 rounded border border-[#242830] bg-[#131518] px-2.5 py-1 text-xs text-[#D1D5DB] hover:border-[#38BDF8]"
                  >
                    {copiedId === 'claude_cli' ? <Check className="h-3 w-3 text-[#22C55E]" /> : <Copy className="h-3 w-3" />}
                    {copiedId === 'claude_cli' ? 'Copied' : 'Copy CLI'}
                  </button>
                </div>
                <pre className="overflow-x-auto p-4 font-mono text-xs text-[#D1D5DB]">{claudeCodeCommand}</pre>
              </div>
            </div>
          )}

          {clientTab === 'chrome_agent' && (
            <div className="space-y-4">
              <p className="text-sm text-[#9CA3AF]">
                Browser agents (<strong className="text-[#F3F4F6]">Claude in Chrome</strong>,{' '}
                <strong className="text-[#F3F4F6]">ChatGPT Browser / Atlas</strong>,{' '}
                <strong className="text-[#F3F4F6]">Computer Use</strong>, and{' '}
                <strong className="text-[#F3F4F6]">Playwright</strong>) cannot click inside ephemeral toolbar popups.
                Open the extension&apos;s dedicated full-tab console (<code className="font-mono text-xs text-[#F3F4F6]">agent.html</code>)
                via <strong className="text-[#F3F4F6]">Tools → Open Agent Console Tab</strong> and paste this prompt:
              </p>
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E]">
                <div className="flex items-center justify-between border-b border-[#1D2129] px-3.5 py-2">
                  <span className="font-mono text-xs text-[#9CA3AF]">Ready-to-Use Browser Agent Prompt</span>
                  <button
                    onClick={() => copySnippet('browser_prompt', browserAgentPrompt)}
                    className="inline-flex items-center gap-1.5 rounded border border-[#242830] bg-[#131518] px-2.5 py-1 text-xs text-[#D1D5DB] hover:border-[#38BDF8]"
                  >
                    {copiedId === 'browser_prompt' ? <Check className="h-3 w-3 text-[#22C55E]" /> : <Copy className="h-3 w-3" />}
                    {copiedId === 'browser_prompt' ? 'Copied' : 'Copy Prompt'}
                  </button>
                </div>
                <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed text-[#D1D5DB]">
                  {browserAgentPrompt}
                </pre>
              </div>
            </div>
          )}

          {clientTab === 'chatgpt_actions' && (
            <div className="space-y-4">
              <p className="text-sm text-[#9CA3AF]">
                Import the OpenAPI 3.1 specification into <strong className="text-[#F3F4F6]">ChatGPT Custom GPT Actions</strong>{' '}
                or OpenAI tool callers using Bearer authentication. Note: cloud ChatGPT runs from OpenAI&apos;s servers,
                so point your Action URL at a tunneled HTTPS endpoint forwarding to your local bridge (or call{' '}
                <code className="font-mono text-xs text-[#F3F4F6]">127.0.0.1:3000</code> directly from local Codex / OpenAI SDK agents).
              </p>
              <div className="flex flex-wrap gap-3">
                <a
                  href="/api/agent/openapi.json"
                  download="swifttunnel-openapi.json"
                  className="inline-flex items-center gap-2 rounded-md bg-[#38BDF8] px-4 py-2 text-xs font-semibold text-[#061A24] hover:opacity-90"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download OpenAPI 3.1 JSON
                </a>
                <button
                  onClick={() => copySnippet('openapi_url', `${origin}/api/agent/openapi.json`)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#242830] bg-[#1B1E23] px-3.5 py-2 text-xs font-medium text-[#F3F4F6] hover:border-[#38BDF8]"
                >
                  {copiedId === 'openapi_url' ? <Check className="h-3.5 w-3.5 text-[#22C55E]" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedId === 'openapi_url' ? 'Copied URL' : 'Copy Schema URL'}
                </button>
              </div>
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E]">
                <div className="flex items-center justify-between border-b border-[#1D2129] px-3.5 py-2">
                  <span className="font-mono text-xs text-[#9CA3AF]">OpenAPI &amp; cURL Setup</span>
                  <button
                    onClick={() => copySnippet('chatgpt_curl', chatGptSetupSnippet)}
                    className="inline-flex items-center gap-1.5 rounded border border-[#242830] bg-[#131518] px-2.5 py-1 text-xs text-[#D1D5DB] hover:border-[#38BDF8]"
                  >
                    {copiedId === 'chatgpt_curl' ? <Check className="h-3 w-3 text-[#22C55E]" /> : <Copy className="h-3 w-3" />}
                    {copiedId === 'chatgpt_curl' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed text-[#D1D5DB]">
                  {chatGptSetupSnippet}
                </pre>
              </div>
            </div>
          )}

          {clientTab === 'rust_native' && (
            <div className="space-y-4">
              <p className="text-sm text-[#9CA3AF]">
                Prefer a pure-Rust daemon with zero Node.js runtime? Compile{' '}
                <code className="font-mono text-xs text-[#F3F4F6]">swifttunnel-helper</code> and enable{' '}
                <strong className="text-[#F3F4F6]">Rust Native Messaging Bridge</strong> in the extension. Chrome keeps
                a persistent <code className="font-mono text-xs text-[#F3F4F6]">connectNative</code> stdio stream open and
                the Rust helper serves authenticated MCP requests on loopback{' '}
                <code className="font-mono text-xs text-[#F3F4F6]">127.0.0.1:3939</code>.
              </p>
              <div className="rounded-md border border-[#242830] bg-[#0B0C0E]">
                <div className="flex items-center justify-between border-b border-[#1D2129] px-3.5 py-2">
                  <span className="font-mono text-xs text-[#9CA3AF]">Rust Persistent Native MCP</span>
                  <button
                    onClick={() => copySnippet('rust_mcp', rustNativeSnippet)}
                    className="inline-flex items-center gap-1.5 rounded border border-[#242830] bg-[#131518] px-2.5 py-1 text-xs text-[#D1D5DB] hover:border-[#38BDF8]"
                  >
                    {copiedId === 'rust_mcp' ? <Check className="h-3 w-3 text-[#22C55E]" /> : <Copy className="h-3 w-3" />}
                    {copiedId === 'rust_mcp' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed text-[#D1D5DB]">
                  {rustNativeSnippet}
                </pre>
              </div>
            </div>
          )}

          {/* Guardrail Summary */}
          <div className="rounded-md border border-[#242830] bg-[#0B0C0E] p-4 space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#22C55E]">
              <ShieldCheck className="h-4 w-4" />
              <span>Prompt-Injection &amp; Secret Guardrails Active</span>
            </div>
            <p className="text-xs leading-relaxed text-[#9CA3AF]">
              Agent Control starts OFF, requires constant-time Bearer pairing authentication, redacts NordVPN tokens
              and passwords from all tool outputs, limits proxy targets to verified NordVPN nodes, and enforces
              Read-Only / Standard / Full permission tiers inside the Chrome extension worker.
            </p>
          </div>
        </section>

        {/* Right: Live Tool Playground */}
        <section className="space-y-4 rounded-lg border border-[#242830] bg-[#131518] p-6 lg:col-span-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-base font-semibold text-[#F3F4F6]">02. Live Agent Tool Tester</h3>
            <span className="font-mono text-xs text-[#9CA3AF] tabular-nums">{AGENT_TOOLS.length} tools</span>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#9CA3AF]" htmlFor="hub-pairing-token">
              Agent Pairing Token (kept in memory only)
            </label>
            <input
              id="hub-pairing-token"
              type="password"
              value={pairingToken}
              onChange={(e) => setPairingToken(e.target.value)}
              placeholder="st_agent_... (copy from Extension -> Tools)"
              className="w-full rounded-md border border-[#242830] bg-[#0B0C0E] px-3 py-2 font-mono text-xs text-[#F3F4F6] outline-none focus:border-[#38BDF8]"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#9CA3AF]" htmlFor="hub-tool-select">
              Tool Action
            </label>
            <select
              id="hub-tool-select"
              value={selectedTool}
              onChange={(e) => handleSelectTool(e.target.value)}
              className="w-full rounded-md border border-[#242830] bg-[#0B0C0E] px-3 py-2 font-mono text-xs text-[#F3F4F6] outline-none focus:border-[#38BDF8]"
            >
              {AGENT_TOOLS.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name} [{t.tier}]
                </option>
              ))}
            </select>
            <p className="text-xs text-[#9CA3AF]">{selectedToolMeta.description}</p>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#9CA3AF]" htmlFor="hub-tool-args">
              Arguments (JSON)
            </label>
            <textarea
              id="hub-tool-args"
              rows={5}
              value={argsText}
              onChange={(e) => setArgsText(e.target.value)}
              spellCheck={false}
              className="w-full rounded-md border border-[#242830] bg-[#0B0C0E] p-3 font-mono text-xs text-[#D1D5DB] outline-none focus:border-[#38BDF8]"
            />
          </div>

          <button
            onClick={handleExecuteTool}
            disabled={runningTool}
            className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-[#38BDF8] px-4 py-2.5 text-xs font-semibold text-[#061A24] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {runningTool ? 'Executing via Paired Chrome Extension...' : 'Execute Live Tool'}
          </button>

          <pre className="max-h-56 overflow-auto rounded-md border border-[#242830] bg-[#0B0C0E] p-3.5 font-mono text-xs leading-relaxed text-[#D1D5DB]">
            {playgroundOut}
          </pre>
        </section>
      </div>

      {/* Full 19-Tool Capability Matrix */}
      <section className="rounded-lg border border-[#242830] bg-[#131518] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-[#38BDF8]" />
            <h3 className="text-base font-semibold text-[#F3F4F6]">
              03. Complete Agent Tool Reference ({AGENT_TOOLS.length} Tools · v4.0)
            </h3>
          </div>
          <span className="font-mono text-xs text-[#9CA3AF]">
            100% parity across MCP, REST/OpenAPI, Rust Native &amp; Browser Console
          </span>
        </div>
        <div className="overflow-x-auto rounded-md border border-[#242830]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#242830] bg-[#0B0C0E] text-[#9CA3AF]">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Tool Name</th>
                <th className="px-4 py-2.5 font-semibold">Minimum Tier</th>
                <th className="px-4 py-2.5 font-semibold">Capability</th>
                <th className="px-4 py-2.5 text-right font-semibold">Test</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1D2129] text-[#D1D5DB]">
              {AGENT_TOOLS.map((tool) => (
                <tr key={tool.name} className="hover:bg-[#1B1E23]/50">
                  <td className="px-4 py-2.5 font-mono text-[#38BDF8]">{tool.name}</td>
                  <td className="px-4 py-2.5 font-mono text-[#9CA3AF]">{tool.tier}</td>
                  <td className="px-4 py-2.5 text-[#D1D5DB]">{tool.description}</td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      onClick={() => handleSelectTool(tool.name)}
                      className="font-medium text-[#38BDF8] hover:underline whitespace-nowrap"
                    >
                      Load
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

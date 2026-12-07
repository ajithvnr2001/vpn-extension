import React, { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface SourceFileItem {
  id: string;
  label: string;
  group: 'rust' | 'extension';
  bytes: number;
  content: string;
}

export function RustCoreView() {
  const [files, setFiles] = useState<SourceFileItem[]>([]);
  const [selectedId, setSelectedId] = useState<string>('rust-core');
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/source-files')
      .then((r) => r.json())
      .then((data) => {
        if (!active) return;
        const list = Array.isArray(data.files) ? data.files : [];
        setFiles(list);
        if (list.length > 0) setSelectedId(list[0].id);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const current = files.find((f) => f.id === selectedId) || files[0];

  const handleCopy = async () => {
    if (!current) return;
    await navigator.clipboard.writeText(current.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 border-b border-[#242830] pb-6 md:grid-cols-3">
        <div className="rounded-lg border border-[#242830] bg-[#131518] p-5">
          <div className="text-xs font-medium text-[#9CA3AF]">WASM Routing Core</div>
          <div className="mt-1.5 text-base font-semibold text-[#F3F4F6]">swifttunnel-core (Rust)</div>
          <p className="mt-2 text-xs leading-relaxed text-[#9CA3AF]">
            Compiles with <span className="font-mono text-[#38BDF8]">opt-level = &quot;z&quot;</span> and LTO for
            sub-90 KB WebAssembly execution: server #code/range indexing, domain validation, and deterministic PAC
            compilation.
          </p>
        </div>
        <div className="rounded-lg border border-[#242830] bg-[#131518] p-5">
          <div className="text-xs font-medium text-[#9CA3AF]">Local WireGuard &amp; DoH Daemon</div>
          <div className="mt-1.5 text-base font-semibold text-[#F3F4F6]">swifttunnel-helper (Tokio)</div>
          <p className="mt-2 text-xs leading-relaxed text-[#9CA3AF]">
            Speaks Chrome Native Messaging over stdio, binds local loopback SOCKS5 listeners per country, and forwards
            DNS-over-HTTPS to <span className="font-mono text-[#F59E0B]">1.1.1.1</span> or{' '}
            <span className="font-mono text-[#60A5FA]">8.8.8.8</span>.
          </p>
        </div>
        <div className="rounded-lg border border-[#242830] bg-[#131518] p-5">
          <div className="text-xs font-medium text-[#9CA3AF]">Zero-Install Browser Engine</div>
          <div className="mt-1.5 text-base font-semibold text-[#F3F4F6]">Chrome Manifest V3</div>
          <p className="mt-2 text-xs leading-relaxed text-[#9CA3AF]">
            Works immediately via <span className="font-mono text-[#22C55E]">HTTPS :89</span> NordVPN SSL proxies +{' '}
            <span className="font-mono text-[#D1D5DB]">chrome.proxy</span> PAC scripts + WebRTC leak shield, with zero
            external browser runtime dependencies.
          </p>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-[#242830] bg-[#131518]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#242830] px-4 py-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {files.map((file) => (
              <button
                key={file.id}
                onClick={() => setSelectedId(file.id)}
                className={`rounded-md px-3 py-1.5 font-mono text-xs transition-colors whitespace-nowrap ${
                  selectedId === file.id
                    ? 'bg-[#1B1E23] text-[#38BDF8]'
                    : 'text-[#9CA3AF] hover:bg-[#1B1E23]/50 hover:text-[#F3F4F6]'
                }`}
              >
                {file.label}
              </button>
            ))}
          </div>
          {current && (
            <div className="flex items-center gap-3">
              <span className="font-mono text-xs tabular-nums text-[#6B7280]">
                {(current.bytes / 1024).toFixed(1)} KB
              </span>
              <button
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#242830] bg-[#1B1E23] px-3 py-1.5 text-xs font-medium text-[#F3F4F6] transition-colors hover:border-[#38BDF8] whitespace-nowrap"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-[#22C55E]" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copied' : 'Copy Source'}
              </button>
            </div>
          )}
        </div>

        <div className="max-h-[540px] overflow-auto bg-[#0B0C0E] p-5">
          {loading ? (
            <div className="font-mono text-xs text-[#6B7280]">Loading Rust &amp; MV3 source files...</div>
          ) : (
            <pre className="font-mono text-xs leading-relaxed text-[#D1D5DB]">
              <code>{current?.content || ''}</code>
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}

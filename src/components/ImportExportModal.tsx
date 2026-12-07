import React, { useRef, useState } from 'react';
import { Copy, Download, Upload, X, Check } from 'lucide-react';
import type { AppConfigState } from '../types/vpn';
import { buildSecretFreeBackupJson, parseImportedSitesOrConfig } from '../lib/vpnEngine';

interface ImportExportModalProps {
  mode: 'sites' | 'backup';
  state: AppConfigState;
  onClose: () => void;
  onImportDomains: (domains: string[]) => void;
  onImportConfig: (patch: Partial<AppConfigState>) => void;
}

export function ImportExportModal({
  mode,
  state,
  onClose,
  onImportDomains,
  onImportConfig,
}: ImportExportModalProps) {
  const [activeTab, setActiveTab] = useState<'export' | 'import'>('export');
  const [importText, setImportText] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const exportContent =
    mode === 'sites'
      ? (state.siteRoutingMode === 'exclude'
          ? state.excludedDomains
          : state.focusRules.map((r) => r.domain)
        ).join('\n') + '\n'
      : buildSecretFreeBackupJson(state);

  const exportFilename =
    mode === 'sites' ? 'swifttunnel-websites.txt' : 'swifttunnel-browser-backup.json';

  const handleCopy = async () => {
    await navigator.clipboard.writeText(exportContent);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = () => {
    const blob = new Blob([exportContent], {
      type: mode === 'sites' ? 'text/plain;charset=utf-8' : 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = exportFilename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleApplyImport = (raw: string) => {
    setError('');
    try {
      const parsed = parseImportedSitesOrConfig(raw);
      if (parsed.kind === 'domains') {
        onImportDomains(parsed.domains);
      } else {
        onImportConfig(parsed.patch);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid import payload');
    }
  };

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setImportText(text);
    handleApplyImport(text);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'sites' ? 'Import or Export Websites' : 'Secret-Free Config Backup'}
    >
      <div className="w-full max-w-xl rounded-lg border border-[#242830] bg-[#131518] text-[#F3F4F6]">
        <div className="flex items-center justify-between border-b border-[#242830] px-5 py-4">
          <div>
            <h2 className="text-base font-semibold">
              {mode === 'sites' ? 'Import & Export Websites' : 'Secret-Free Configuration Backup'}
            </h2>
            <p className="mt-0.5 text-xs text-[#9CA3AF]">
              {mode === 'sites'
                ? 'Supports newline-delimited domains (.txt) or JSON arrays and SwiftTunnel backups.'
                : 'NordVPN API tokens and WireGuard private keys are never included (secretsExcluded: true).'}
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-md p-2 text-[#9CA3AF] transition-colors hover:bg-[#1B1E23] hover:text-[#F3F4F6]"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-5 pt-4">
          <div className="flex gap-1 rounded-md border border-[#242830] bg-[#0B0C0E] p-1">
            <button
              onClick={() => setActiveTab('export')}
              className={`flex-1 rounded px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                activeTab === 'export'
                  ? 'bg-[#1B1E23] text-[#38BDF8]'
                  : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
              }`}
            >
              Export
            </button>
            <button
              onClick={() => setActiveTab('import')}
              className={`flex-1 rounded px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                activeTab === 'import'
                  ? 'bg-[#1B1E23] text-[#38BDF8]'
                  : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
              }`}
            >
              Import
            </button>
          </div>
        </div>

        <div className="p-5">
          {activeTab === 'export' ? (
            <div className="space-y-4">
              <textarea
                readOnly
                value={exportContent}
                rows={11}
                className="w-full rounded-md border border-[#242830] bg-[#0B0C0E] p-3 font-mono text-xs text-[#D1D5DB] focus:border-[#38BDF8] focus:outline-none"
              />
              <div className="flex items-center justify-end gap-3">
                <button
                  onClick={handleCopy}
                  className="inline-flex items-center gap-2 rounded-md border border-[#242830] bg-[#1B1E23] px-4 py-2 text-xs font-semibold text-[#F3F4F6] transition-colors hover:border-[#38BDF8] whitespace-nowrap"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-[#22C55E]" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? 'Copied' : 'Copy Text'}
                </button>
                <button
                  onClick={handleDownload}
                  className="inline-flex items-center gap-2 rounded-md bg-[#38BDF8] px-4 py-2 text-xs font-semibold text-[#061A24] transition-opacity hover:opacity-90 whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download {mode === 'sites' ? '.txt' : '.json'}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <textarea
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                rows={10}
                placeholder={
                  mode === 'sites'
                    ? 'Paste one website per line, e.g.\nnetflix.com\n*.bbc.co.uk\nhotstar.com'
                    : 'Paste SwiftTunnel backup JSON or newline-separated website list...'
                }
                className="w-full rounded-md border border-[#242830] bg-[#0B0C0E] p-3 font-mono text-xs text-[#F3F4F6] placeholder-[#6B7280] focus:border-[#38BDF8] focus:outline-none"
              />
              {error && <p className="text-xs text-[#EF4444]">{error}</p>}
              <div className="flex items-center justify-between gap-3">
                <div>
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".txt,.json"
                    onChange={handleFile}
                    className="hidden"
                  />
                  <button
                    onClick={() => fileRef.current?.click()}
                    className="inline-flex items-center gap-2 rounded-md border border-[#242830] bg-[#1B1E23] px-4 py-2 text-xs font-semibold text-[#F3F4F6] transition-colors hover:border-[#38BDF8] whitespace-nowrap"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Load From File
                  </button>
                </div>
                <button
                  onClick={() => handleApplyImport(importText)}
                  className="rounded-md bg-[#38BDF8] px-4 py-2 text-xs font-semibold text-[#061A24] transition-opacity hover:opacity-90 whitespace-nowrap"
                >
                  Apply Import
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

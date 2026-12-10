function sendBg(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (res) => resolve(res || { ok: false, error: 'No response' }));
  });
}

let currentState = null;
let currentRuntime = null;
let currentAudit = [];

const SAMPLE_PRESETS = {
  status: JSON.stringify({ tool: 'get_status', args: {} }, null, 2),
  multi: JSON.stringify(
    [
      { tool: 'set_site_routing_mode', args: { mode: 'focus_only' } },
      { tool: 'connect', args: { country: 'US', connectionMode: 'vpn_only' } },
      { tool: 'set_site_rule', args: { domain: 'ipinfo.io', country: 'US' } },
      { tool: 'set_site_rule', args: { domain: 'ifconfig.me', country: 'India' } },
      { tool: 'verify_site', args: { domain: 'ifconfig.me' } },
    ],
    null,
    2
  ),
  fastest: JSON.stringify(
    { tool: 'connect_fastest', args: { query: 'United States' } },
    null,
    2
  ),
  verify: JSON.stringify(
    [
      { tool: 'run_heartbeat', args: {} },
      { tool: 'run_leak_check', args: {} },
    ],
    null,
    2
  ),
};

function showAlert(msg) {
  const el = document.getElementById('agent-alert');
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.classList.remove('hidden');
}

function showJsonOutput(obj) {
  document.getElementById('agent-batch-output').textContent = JSON.stringify(obj, null, 2);
}

async function refreshAll() {
  const [stRes, audRes] = await Promise.all([
    sendBg({ type: 'GET_STATE' }),
    sendBg({ type: 'GET_AGENT_AUDIT' }),
  ]);
  if (stRes.ok) {
    currentState = stRes.state;
    currentRuntime = stRes.agentRuntime || null;
  }
  if (audRes.ok) {
    currentAudit = audRes.audit || [];
    if (audRes.agentRuntime) currentRuntime = audRes.agentRuntime;
  }
  render();
}

function mergeSanitizedState(sanitized) {
  if (!sanitized) return;
  const prevToken = currentState?.agentControl?.pairingToken || '';
  currentState = {
    ...sanitized,
    agentControl: {
      ...(sanitized.agentControl || {}),
      pairingToken: prevToken,
    },
  };
}

async function runTool(tool, args = {}) {
  showAlert('');
  document.getElementById('batch-meta').textContent = `Running ${tool}...`;
  const res = await sendBg({
    type: 'RUN_AGENT_TOOL',
    tool,
    args,
    clientLabel: 'Agent Console Tab',
  });
  if (res.state) mergeSanitizedState(res.state);
  if (res.audit) currentAudit = res.audit;
  showJsonOutput(res);
  if (!res.ok) showAlert(res.error || 'Tool call failed');
  document.getElementById('batch-meta').textContent = res.ok
    ? `${tool} completed in ${res.durationMs || 0}ms`
    : `${tool} failed`;
  render();
}

function render() {
  if (!currentState) return;
  const s = currentState;
  const ac = s.agentControl || {};

  const statusEl = document.getElementById('agent-status-text');
  statusEl.className = 'status-meta';
  if (!ac.enabled) {
    statusEl.textContent = 'Agent Access: DISABLED';
    statusEl.classList.add('warn');
  } else if (currentRuntime?.wsConnected || currentRuntime?.nativeConnected) {
    statusEl.textContent = `Agent Online · Tier: ${ac.permissionTier}`;
    statusEl.classList.add('ok');
  } else {
    statusEl.textContent = `Console Ready · Tier: ${ac.permissionTier}`;
    statusEl.classList.add('ok');
  }

  document.getElementById('sum-vpn').textContent = s.connected
    ? s.tunnelHealthy === false && s.killSwitchEnabled
      ? 'KILL SWITCH LOCKED'
      : 'Protected'
    : 'Standby';
  const credLabel = s.credentials?.verified
    ? `NordVPN: ${s.credentials.maskedUser}`
    : 'NordVPN: Not verified';
  document.getElementById('sum-server').textContent = s.activeServer
    ? `${s.activeServer.name} (${s.activeServer.proxyHostname}:89) · ${credLabel}`
    : `No active node · ${credLabel}`;

  document.getElementById('sum-mode').textContent = `${s.connectionMode} · ${s.siteRoutingMode}`;
  document.getElementById('sum-doh').textContent = `DNS: ${s.dnsPreset}${s.customDohUrl ? ` (${s.customDohUrl})` : ''}`;

  const ruleCount = (s.focusRules || []).filter((r) => r.enabled).length;
  document.getElementById('sum-sites').textContent = `${ruleCount} focus · ${(s.excludedDomains || []).length} excluded`;
  document.getElementById('sum-ks').textContent = `Kill Switch: ${s.killSwitchEnabled ? 'Armed' : 'Off'} · WebRTC Shield: ${s.webRtcLeakShield ? 'On' : 'Off'}`;

  document.getElementById('sum-bridge').textContent = ac.enabled
    ? currentRuntime?.wsConnected
      ? 'WS Bridge Paired'
      : currentRuntime?.nativeConnected
        ? 'Rust Native Paired'
        : 'Tab Console Armed'
    : 'Bridge Disabled';
  document.getElementById('sum-ext-id').textContent = `Ext ID: ${currentRuntime?.extensionId || chrome.runtime.id}`;

  document.getElementById('sel-conn-mode').value = s.connectionMode;
  document.getElementById('sel-site-mode').value = s.siteRoutingMode;
  document.getElementById('chk-agent-enable').checked = Boolean(ac.enabled);
  document.getElementById('chk-native-bridge').checked = Boolean(ac.nativeBridgeEnabled);
  document.getElementById('sel-tier').value = ac.permissionTier || 'standard';
  document.getElementById('inp-pairing-token').value = ac.enabled ? ac.pairingToken || '' : '';
  const bridgeUrlInput = document.getElementById('inp-bridge-url');
  if (bridgeUrlInput && document.activeElement !== bridgeUrlInput) {
    bridgeUrlInput.value = ac.bridgeUrl || 'ws://127.0.0.1:3000/api/agent/ws';
  }

  // Render site rules list
  const siteWrap = document.getElementById('site-rules-list');
  siteWrap.innerHTML = '';
  const rules = s.focusRules || [];
  if (rules.length === 0) {
    siteWrap.innerHTML = '<div class="hint">No focus site rules yet.</div>';
  } else {
    rules.forEach((rule) => {
      const row = document.createElement('div');
      row.className = 'site-row';
      const info = document.createElement('div');
      info.className = 'site-row-info';
      const dom = document.createElement('div');
      dom.className = 'site-row-domain';
      dom.textContent = rule.domain;
      const route = document.createElement('div');
      route.className = 'site-row-route';
      route.textContent = rule.pinnedProxyHostname
        ? `${rule.countryName || rule.countryCode} ${rule.pinnedServerCode} (${rule.pinnedProxyHostname}:89)`
        : 'Default Tunnel';
      info.appendChild(dom);
      info.appendChild(route);

      const testBtn = document.createElement('button');
      testBtn.type = 'button';
      testBtn.className = 'btn-ghost';
      testBtn.textContent = 'Verify';
      testBtn.onclick = () => runTool('verify_site', { domain: rule.domain });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-ghost';
      delBtn.textContent = 'Remove';
      delBtn.onclick = () => runTool('remove_site_rule', { domain: rule.domain });

      row.appendChild(info);
      row.appendChild(testBtn);
      row.appendChild(delBtn);
      siteWrap.appendChild(row);
    });
  }

  // Render audit log
  const tbody = document.getElementById('agent-audit-body');
  tbody.innerHTML = '';
  if (!currentAudit.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty">No agent calls recorded yet.</td></tr>';
  } else {
    currentAudit.forEach((item) => {
      const tr = document.createElement('tr');
      const timeStr = (item.timestamp || '').slice(11, 19);
      const cls = item.status === 'allowed' ? 'tag-ok' : item.status === 'denied' ? 'tag-denied' : 'tag-err';
      tr.innerHTML = `
        <td class="mono"></td>
        <td></td>
        <td class="mono"></td>
        <td class="${cls}"></td>
        <td></td>
      `;
      tr.children[0].textContent = timeStr;
      tr.children[1].textContent = item.clientLabel;
      tr.children[2].textContent = item.tool;
      tr.children[3].textContent = `${item.status} (${item.durationMs}ms)`;
      tr.children[4].textContent = item.summary;
      tbody.appendChild(tr);
    });
  }
}

document.getElementById('agent-batch-input').value = SAMPLE_PRESETS.multi;

document.getElementById('btn-refresh').addEventListener('click', refreshAll);

document.getElementById('btn-revoke').addEventListener('click', async () => {
  const res = await sendBg({ type: 'REVOKE_AGENT_ACCESS' });
  if (res.ok) {
    showAlert('Agent Access disabled and pairing token rotated.');
    await refreshAll();
  }
});

document.getElementById('btn-connect').addEventListener('click', () => {
  const q = document.getElementById('inp-country').value.trim();
  const args = {};
  if (q) {
    if (q.startsWith('#') || /\d/.test(q)) args.serverQuery = q;
    else args.country = q;
  }
  runTool('connect', args);
});

document.getElementById('btn-disconnect').addEventListener('click', () => runTool('disconnect', {}));
document.getElementById('btn-hop').addEventListener('click', () => {
  const q = document.getElementById('inp-country').value.trim();
  runTool('hop_server', q && !/\d/.test(q) ? { country: q } : {});
});

document.querySelectorAll('.quick-country').forEach((btn) => {
  btn.addEventListener('click', () => {
    const c = btn.dataset.country;
    document.getElementById('inp-country').value = c;
    runTool('connect', { country: c });
  });
});

document.getElementById('btn-connect-fastest').addEventListener('click', () => {
  const q = document.getElementById('inp-country').value.trim();
  runTool('connect_fastest', q ? { query: q } : {});
});

document.getElementById('sel-conn-mode').addEventListener('change', (e) => {
  runTool('set_connection_mode', { mode: e.target.value });
});

document.getElementById('sel-site-mode').addEventListener('change', (e) => {
  runTool('set_site_routing_mode', { mode: e.target.value });
});

document.getElementById('btn-focus-tab').addEventListener('click', () => {
  const c = document.getElementById('inp-site-country').value.trim();
  runTool('focus_active_tab', c ? { country: c } : {});
});

document.getElementById('btn-add-site-rule').addEventListener('click', () => {
  const domain = document.getElementById('inp-site-domain').value.trim();
  const country = document.getElementById('inp-site-country').value.trim();
  if (!domain) {
    showAlert('Enter a website domain first.');
    return;
  }
  runTool('set_site_rule', country ? { domain, country } : { domain });
});

document.getElementById('btn-verify-first').addEventListener('click', () => {
  const domain =
    document.getElementById('inp-site-domain').value.trim() ||
    currentState?.focusRules?.[0]?.domain ||
    'ipinfo.io';
  runTool('verify_site', { domain });
});

document.getElementById('btn-heartbeat').addEventListener('click', () => runTool('run_heartbeat', {}));
document.getElementById('btn-leak').addEventListener('click', () => runTool('run_leak_check', {}));

document.getElementById('chk-agent-enable').addEventListener('change', async (e) => {
  const res = await sendBg({
    type: 'UPDATE_STATE',
    patch: { agentControl: { enabled: e.target.checked } },
  });
  if (res.ok) await refreshAll();
});

document.getElementById('chk-native-bridge').addEventListener('change', async (e) => {
  const res = await sendBg({
    type: 'UPDATE_STATE',
    patch: { agentControl: { nativeBridgeEnabled: e.target.checked } },
  });
  if (res.ok) await refreshAll();
});

document.getElementById('sel-tier').addEventListener('change', async (e) => {
  const res = await sendBg({
    type: 'UPDATE_STATE',
    patch: { agentControl: { permissionTier: e.target.value } },
  });
  if (res.ok) await refreshAll();
});

document.getElementById('btn-toggle-token-vis').addEventListener('click', (e) => {
  const inp = document.getElementById('inp-pairing-token');
  const nextType = inp.type === 'password' ? 'text' : 'password';
  inp.type = nextType;
  e.currentTarget.textContent = nextType === 'text' ? 'Hide' : 'Show';
});

document.getElementById('btn-copy-token').addEventListener('click', async (e) => {
  const tok = currentState?.agentControl?.pairingToken || '';
  if (!tok) return;
  await navigator.clipboard.writeText(tok);
  const btn = e.currentTarget;
  btn.textContent = 'Copied';
  setTimeout(() => { btn.textContent = 'Copy Token'; }, 1200);
});

document.getElementById('btn-rotate-token').addEventListener('click', async () => {
  await sendBg({ type: 'ROTATE_AGENT_TOKEN' });
  await refreshAll();
});

document.getElementById('btn-reconnect-bridge').addEventListener('click', async () => {
  await sendBg({ type: 'RECONNECT_AGENT_BRIDGE' });
  await refreshAll();
});

document.getElementById('btn-save-bridge-url').addEventListener('click', async () => {
  showAlert('');
  const bridgeUrl = document.getElementById('inp-bridge-url').value.trim();
  const res = await sendBg({
    type: 'UPDATE_STATE',
    patch: { agentControl: { bridgeUrl } },
  });
  if (!res.ok) {
    showAlert(res.error || 'Invalid loopback WebSocket URL');
  } else {
    await refreshAll();
  }
});

document.getElementById('btn-copy-prompt').addEventListener('click', async (e) => {
  const extUrl = chrome.runtime.getURL('agent.html');
  const prompt = [
    `You have access to SwiftTunnel Browser v4.0 Agent Console at ${extUrl}.`,
    `Available controls: Connect/Disconnect VPN by country or #code, set per-site country overrides (e.g. site1 -> US, site2 -> India), run latency benchmarks, and verify live routing.`,
    `For fast multi-step automation, paste JSON tool array into #agent-batch-input, click #btn-run-batch, and read #agent-batch-output.`,
  ].join('\n');
  await navigator.clipboard.writeText(prompt);
  const btn = e.currentTarget;
  btn.textContent = 'Copied Prompt';
  setTimeout(() => { btn.textContent = 'Copy Agent Instruction Prompt'; }, 1400);
});

document.querySelectorAll('.preset-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.preset;
    if (SAMPLE_PRESETS[key]) {
      document.getElementById('agent-batch-input').value = SAMPLE_PRESETS[key];
    }
  });
});

document.getElementById('btn-run-batch').addEventListener('click', async () => {
  showAlert('');
  const raw = document.getElementById('agent-batch-input').value.trim();
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    showAlert(`Invalid JSON: ${err.message}`);
    return;
  }
  const steps = Array.isArray(parsed) ? parsed : [parsed];
  document.getElementById('batch-meta').textContent = `Executing ${steps.length} step(s)...`;
  const res = await sendBg({
    type: 'RUN_AGENT_BATCH',
    steps,
    clientLabel: 'Agent Console Batch',
  });
  if (res.state) mergeSanitizedState(res.state);
  if (res.audit) currentAudit = res.audit;
  showJsonOutput(res);
  if (!res.ok) {
    const firstErr = res.results?.find((r) => !r.ok)?.error || res.error || 'Batch failed';
    showAlert(firstErr);
  }
  document.getElementById('batch-meta').textContent = res.ok
    ? `Batch succeeded (${steps.length} step(s))`
    : 'Batch stopped on error';
  render();
});

refreshAll();

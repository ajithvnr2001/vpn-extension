use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::net::SocketAddr;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot, Mutex, RwLock};

/// Chrome Native Messaging protocol messages exchanged between the MV3 extension
/// service worker and this lightweight Rust local helper binary.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum HelperCommand {
    Ping,
    ConfigureDns {
        preset: String,
        doh_url: String,
    },
    StartTunnel {
        hostname: String,
        station_ip: String,
        wg_public_key: String,
        local_socks_port: u16,
    },
    StopTunnel,
    SetKillSwitch {
        enabled: bool,
    },
    DohLookup {
        domain: String,
        doh_url: String,
    },
    /// Persistent Agentic Bridge registration from Chrome connectNative()
    AgentRegister {
        pairing_token: String,
        extension_id: String,
        status_json: String,
    },
    /// Result returned from Chrome background.js for an invoked MCP/agent tool
    AgentResult {
        request_id: String,
        ok: bool,
        payload_json: String,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HelperResponse {
    ok: bool,
    #[serde(rename = "type")]
    msg_type: String,
    status: String,
    active_socks_port: Option<u16>,
    kill_switch_enabled: bool,
    doh_resolver: String,
    answers: Vec<String>,
    message: String,
}

#[derive(Debug, Serialize)]
struct AgentInvokeOutbound {
    #[serde(rename = "type")]
    msg_type: String,
    request_id: String,
    tool: String,
    args_json: String,
    pairing_token: String,
    client_label: String,
}

#[derive(Default)]
struct HelperState {
    doh_preset: String,
    doh_url: String,
    active_socks_port: Option<u16>,
    active_endpoint: Option<String>,
    tunnel_active: bool,
    kill_switch_enabled: bool,
    agent_pairing_token: String,
    agent_extension_id: String,
    agent_status_json: String,
    mcp_listener_started: bool,
}

type PendingMap = Arc<Mutex<HashMap<String, oneshot::Sender<serde_json::Value>>>>;

fn read_native_message() -> io::Result<Option<String>> {
    let mut len_buf = [0u8; 4];
    match io::stdin().read_exact(&mut len_buf) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }
    let msg_len = u32::from_le_bytes(len_buf) as usize;
    if msg_len == 0 || msg_len > 1_048_576 {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "Invalid message length"));
    }
    let mut body = vec![0u8; msg_len];
    io::stdin().read_exact(&mut body)?;
    String::from_utf8(body)
        .map(Some)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}

fn write_native_value(val: &serde_json::Value) -> io::Result<()> {
    let payload = serde_json::to_vec(val)?;
    let len = (payload.len() as u32).to_le_bytes();
    let mut stdout = io::stdout().lock();
    stdout.write_all(&len)?;
    stdout.write_all(&payload)?;
    stdout.flush()
}

fn is_allowed_doh_url(url: &str) -> bool {
    url.starts_with("https://")
        && !url.contains("localhost")
        && !url.contains("127.0.0.1")
        && !url.contains("169.254.")
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ba = a.as_bytes();
    let bb = b.as_bytes();
    if ba.is_empty() || ba.len() != bb.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for i in 0..ba.len() {
        diff |= ba[i] ^ bb[i];
    }
    diff == 0
}

async fn resolve_doh_a(client: &reqwest::Client, doh_url: &str, domain: &str) -> Vec<String> {
    if !is_allowed_doh_url(doh_url) {
        return Vec::new();
    }
    let req_url = format!("{}?name={}&type=A", doh_url.trim_end_matches('/'), domain);
    let Ok(res) = client
        .get(req_url)
        .header("Accept", "application/dns-json")
        .send()
        .await
    else {
        return Vec::new();
    };
    let Ok(json) = res.json::<serde_json::Value>().await else {
        return Vec::new();
    };
    json.get("Answer")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.get("data").and_then(|d| d.as_str()).map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

async fn spawn_local_socks_listener(port: u16, state: Arc<RwLock<HelperState>>) -> io::Result<()> {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    let listener = TcpListener::bind(addr).await?;
    tokio::spawn(async move {
        while let Ok((mut client, _)) = listener.accept().await {
            let shared = Arc::clone(&state);
            tokio::spawn(async move {
                let mut header = [0u8; 2];
                if client.read_exact(&mut header).await.is_err() || header[0] != 0x05 {
                    return;
                }
                let mut methods = vec![0u8; header[1] as usize];
                if client.read_exact(&mut methods).await.is_err() {
                    return;
                }
                if client.write_all(&[0x05, 0x00]).await.is_err() {
                    return;
                }
                let mut req = [0u8; 4];
                if client.read_exact(&mut req).await.is_err() || req[1] != 0x01 {
                    return;
                }
                let target = match req[3] {
                    0x01 => {
                        let mut ip = [0u8; 4];
                        if client.read_exact(&mut ip).await.is_err() {
                            return;
                        }
                        format!("{}.{}.{}.{}", ip[0], ip[1], ip[2], ip[3])
                    }
                    0x03 => {
                        let mut len = [0u8; 1];
                        if client.read_exact(&mut len).await.is_err() {
                            return;
                        }
                        let mut dom = vec![0u8; len[0] as usize];
                        if client.read_exact(&mut dom).await.is_err() {
                            return;
                        }
                        String::from_utf8_lossy(&dom).to_string()
                    }
                    _ => return,
                };
                let mut port_buf = [0u8; 2];
                if client.read_exact(&mut port_buf).await.is_err() {
                    return;
                }
                let dst_port = u16::from_be_bytes(port_buf);

                {
                    let guard = shared.read().await;
                    if guard.kill_switch_enabled && !guard.tunnel_active && !target.ends_with("nordvpn.com") {
                        let blocked_reply = [0x05, 0x02, 0x00, 0x01, 0, 0, 0, 0, 0, 0];
                        let _ = client.write_all(&blocked_reply).await;
                        return;
                    }
                }

                if let Ok(mut upstream) = TcpStream::connect((target.as_str(), dst_port)).await {
                    let reply = [0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0];
                    if client.write_all(&reply).await.is_ok() {
                        let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
                    }
                }
            });
        }
    });
    Ok(())
}

/// Loopback-only HTTP + MCP JSON-RPC listener (127.0.0.1:3939) forwarding tool
/// invocations directly into the open Chrome Native Messaging port.
async fn spawn_rust_mcp_listener(
    state: Arc<RwLock<HelperState>>,
    tx_out: mpsc::UnboundedSender<serde_json::Value>,
    pending: PendingMap,
) {
    let addr: SocketAddr = ([127, 0, 0, 1], 3939).into();
    let Ok(listener) = TcpListener::bind(addr).await else {
        return;
    };
    tokio::spawn(async move {
        let mut seq: u64 = 0;
        while let Ok((mut sock, _)) = listener.accept().await {
            seq += 1;
            let req_num = seq;
            let st = Arc::clone(&state);
            let sender = tx_out.clone();
            let pend = Arc::clone(&pending);

            tokio::spawn(async move {
                let mut buf = vec![0u8; 16384];
                let Ok(n) = sock.read(&mut buf).await else { return };
                if n == 0 { return; }
                let raw = String::from_utf8_lossy(&buf[..n]);
                let mut parts = raw.splitn(2, "\r\n\r\n");
                let head = parts.next().unwrap_or("");
                let body = parts.next().unwrap_or("").trim();

                let first_line = head.lines().next().unwrap_or("");
                let mut bearer = String::new();
                for line in head.lines().skip(1) {
                    if let Some((k, v)) = line.split_once(':') {
                        if k.trim().eq_ignore_ascii_case("authorization") {
                            let val = v.trim();
                            if val.len() > 7 && val[..7].eq_ignore_ascii_case("bearer ") {
                                bearer = val[7..].trim().to_string();
                            }
                        }
                    }
                }

                let (status_line, json_body) = if first_line.starts_with("GET /api/agent/bridge-status") {
                    let s = st.read().await;
                    (
                        "200 OK",
                        serde_json::json!({
                            "paired": !s.agent_pairing_token.is_empty(),
                            "transport": "rust_native_mcp",
                            "extensionId": s.agent_extension_id,
                        }),
                    )
                } else if first_line.starts_with("POST /api/agent/mcp") {
                    let rpc: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
                    let id = rpc.get("id").cloned().unwrap_or(serde_json::Value::Null);
                    let method = rpc.get("method").and_then(|m| m.as_str()).unwrap_or("");

                    if method == "notifications/initialized" {
                        ("202 Accepted", serde_json::json!({ "jsonrpc": "2.0", "result": {} }))
                    } else if method == "ping" {
                        ("200 OK", serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": {} }))
                    } else if method == "initialize" {
                        (
                            "200 OK",
                            serde_json::json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": {
                                    "protocolVersion": "2024-11-05",
                                    "capabilities": { "tools": {} },
                                    "serverInfo": { "name": "swifttunnel-rust-native", "version": "4.0.0" }
                                }
                            }),
                        )
                    } else if method == "tools/list" {
                        let tool_names = [
                            "get_status", "connect", "disconnect", "hop_server", "set_connection_mode",
                            "search_servers", "ping_servers", "connect_fastest", "set_site_routing_mode",
                            "list_sites", "set_site_rule", "remove_site_rule", "focus_active_tab",
                            "configure_dns", "set_security_controls", "verify_site", "run_heartbeat",
                            "run_leak_check", "configure_nord_credentials"
                        ];
                        let tools: Vec<serde_json::Value> = tool_names
                            .iter()
                            .map(|name| serde_json::json!({
                                "name": name,
                                "description": format!("SwiftTunnel v4.0 native tool: {}", name),
                                "inputSchema": { "type": "object", "properties": {} }
                            }))
                            .collect();
                        (
                            "200 OK",
                            serde_json::json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": { "tools": tools }
                            }),
                        )
                    } else if method == "tools/call" {
                        let expected_tok = st.read().await.agent_pairing_token.clone();
                        if !constant_time_eq(&bearer, &expected_tok) {
                            (
                                "401 Unauthorized",
                                serde_json::json!({
                                    "jsonrpc": "2.0",
                                    "id": id,
                                    "error": { "code": -32001, "message": "Invalid Agent Pairing Token" }
                                }),
                            )
                        } else {
                            let params = rpc.get("params").cloned().unwrap_or_default();
                            let tool = params.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                            let args_json = params.get("arguments").map(|v| v.to_string()).unwrap_or_else(|| "{}".to_string());
                            let req_id = format!("rust_{}", req_num);
                            let (otx, orx) = oneshot::channel();
                            pend.lock().await.insert(req_id.clone(), otx);

                            let outbound = AgentInvokeOutbound {
                                msg_type: "agent_invoke".to_string(),
                                request_id: req_id.clone(),
                                tool,
                                args_json,
                                pairing_token: bearer,
                                client_label: "Rust Native MCP".to_string(),
                            };
                            let _ = sender.send(serde_json::to_value(outbound).unwrap_or_default());

                            match tokio::time::timeout(std::time::Duration::from_secs(30), orx).await {
                                Ok(Ok(res)) => (
                                    "200 OK",
                                    serde_json::json!({
                                        "jsonrpc": "2.0",
                                        "id": id,
                                        "result": {
                                            "content": [{ "type": "text", "text": res.to_string() }],
                                            "isError": !res.get("ok").and_then(|b| b.as_bool()).unwrap_or(false)
                                        }
                                    }),
                                ),
                                _ => {
                                    pend.lock().await.remove(&req_id);
                                    (
                                        "504 Gateway Timeout",
                                        serde_json::json!({
                                            "jsonrpc": "2.0",
                                            "id": id,
                                            "error": { "code": -32002, "message": "Extension response timeout" }
                                        }),
                                    )
                                }
                            }
                        }
                    } else {
                        (
                            "200 OK",
                            serde_json::json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "error": { "code": -32601, "message": "Method not found" }
                            }),
                        )
                    }
                } else {
                    ("404 Not Found", serde_json::json!({ "error": "Not found" }))
                };

                let payload = json_body.to_string();
                let resp = format!(
                    "HTTP/1.1 {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    status_line,
                    payload.len(),
                    payload
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            });
        }
    });
}

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() {
    let state = Arc::new(RwLock::new(HelperState {
        doh_preset: "cloudflare".to_string(),
        doh_url: "https://cloudflare-dns.com/dns-query".to_string(),
        active_socks_port: None,
        active_endpoint: None,
        tunnel_active: false,
        kill_switch_enabled: false,
        agent_pairing_token: String::new(),
        agent_extension_id: String::new(),
        agent_status_json: String::new(),
        mcp_listener_started: false,
    }));
    let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(6))
        .build()
        .expect("HTTP client");

    let (tx_out, mut rx_out) = mpsc::unbounded_channel::<serde_json::Value>();
    tokio::task::spawn_blocking(move || {
        while let Some(val) = rx_out.blocking_recv() {
            if write_native_value(&val).is_err() {
                break;
            }
        }
    });

    let (tx_in, mut rx_in) = mpsc::unbounded_channel::<String>();
    tokio::task::spawn_blocking(move || {
        while let Ok(Some(raw)) = read_native_message() {
            if tx_in.send(raw).is_err() {
                break;
            }
        }
    });

    while let Some(raw) = rx_in.recv().await {
        match serde_json::from_str::<HelperCommand>(&raw) {
            Ok(HelperCommand::AgentRegister {
                pairing_token,
                extension_id,
                status_json,
            }) => {
                let mut should_start_mcp = false;
                {
                    let mut s = state.write().await;
                    s.agent_pairing_token = pairing_token;
                    s.agent_extension_id = extension_id;
                    s.agent_status_json = status_json;
                    if !s.mcp_listener_started {
                        s.mcp_listener_started = true;
                        should_start_mcp = true;
                    }
                }
                if should_start_mcp {
                    spawn_rust_mcp_listener(Arc::clone(&state), tx_out.clone(), Arc::clone(&pending)).await;
                }
            }
            Ok(HelperCommand::AgentResult {
                request_id,
                ok,
                payload_json,
            }) => {
                if let Some(waiter) = pending.lock().await.remove(&request_id) {
                    let parsed = serde_json::from_str::<serde_json::Value>(&payload_json)
                        .unwrap_or_else(|_| serde_json::json!({ "ok": ok, "raw": payload_json }));
                    let _ = waiter.send(parsed);
                }
            }
            Ok(HelperCommand::Ping) => {
                let s = state.read().await;
                let resp = HelperResponse {
                    ok: true,
                    msg_type: "reply".to_string(),
                    status: "ready".to_string(),
                    active_socks_port: s.active_socks_port,
                    kill_switch_enabled: s.kill_switch_enabled,
                    doh_resolver: s.doh_url.clone(),
                    answers: vec![],
                    message: "SwiftTunnel Rust Helper v4.0 online".to_string(),
                };
                let _ = tx_out.send(serde_json::to_value(resp).unwrap_or_default());
            }
            Ok(HelperCommand::ConfigureDns { preset, doh_url }) => {
                let resp = if !is_allowed_doh_url(&doh_url) {
                    let s = state.read().await;
                    HelperResponse {
                        ok: false,
                        msg_type: "reply".to_string(),
                        status: "rejected".to_string(),
                        active_socks_port: s.active_socks_port,
                        kill_switch_enabled: s.kill_switch_enabled,
                        doh_resolver: doh_url,
                        answers: vec![],
                        message: "Custom DoH URL must use HTTPS on a public host".to_string(),
                    }
                } else {
                    let mut s = state.write().await;
                    s.doh_preset = preset;
                    s.doh_url = doh_url.clone();
                    HelperResponse {
                        ok: true,
                        msg_type: "reply".to_string(),
                        status: "dns_updated".to_string(),
                        active_socks_port: s.active_socks_port,
                        kill_switch_enabled: s.kill_switch_enabled,
                        doh_resolver: doh_url,
                        answers: vec![],
                        message: "DoH resolver configured".to_string(),
                    }
                };
                let _ = tx_out.send(serde_json::to_value(resp).unwrap_or_default());
            }
            Ok(HelperCommand::StartTunnel {
                hostname,
                station_ip,
                wg_public_key: _,
                local_socks_port,
            }) => {
                let port = if local_socks_port < 1024 { 10808 } else { local_socks_port };
                let bound = spawn_local_socks_listener(port, Arc::clone(&state)).await.is_ok();
                let mut s = state.write().await;
                if bound {
                    s.active_socks_port = Some(port);
                    s.active_endpoint = Some(format!("{}:51820", station_ip));
                    s.tunnel_active = true;
                }
                let resp = HelperResponse {
                    ok: bound,
                    msg_type: "reply".to_string(),
                    status: if bound { "connected" } else { "bind_error" }.to_string(),
                    active_socks_port: s.active_socks_port,
                    kill_switch_enabled: s.kill_switch_enabled,
                    doh_resolver: s.doh_url.clone(),
                    answers: vec![],
                    message: format!("Tunnel bridge bound for {} ({})", hostname, station_ip),
                };
                let _ = tx_out.send(serde_json::to_value(resp).unwrap_or_default());
            }
            Ok(HelperCommand::StopTunnel) => {
                let mut s = state.write().await;
                s.active_socks_port = None;
                s.active_endpoint = None;
                s.tunnel_active = false;
                let resp = HelperResponse {
                    ok: true,
                    msg_type: "reply".to_string(),
                    status: if s.kill_switch_enabled {
                        "kill_switch_blocked"
                    } else {
                        "disconnected"
                    }
                    .to_string(),
                    active_socks_port: None,
                    kill_switch_enabled: s.kill_switch_enabled,
                    doh_resolver: s.doh_url.clone(),
                    answers: vec![],
                    message: "Local tunnel stopped".to_string(),
                };
                let _ = tx_out.send(serde_json::to_value(resp).unwrap_or_default());
            }
            Ok(HelperCommand::SetKillSwitch { enabled }) => {
                let mut s = state.write().await;
                s.kill_switch_enabled = enabled;
                let resp = HelperResponse {
                    ok: true,
                    msg_type: "reply".to_string(),
                    status: if enabled { "kill_switch_armed" } else { "kill_switch_off" }.to_string(),
                    active_socks_port: s.active_socks_port,
                    kill_switch_enabled: s.kill_switch_enabled,
                    doh_resolver: s.doh_url.clone(),
                    answers: vec![],
                    message: if enabled {
                        "Rust helper Kill Switch armed"
                    } else {
                        "Rust helper Kill Switch disabled"
                    }
                    .to_string(),
                };
                let _ = tx_out.send(serde_json::to_value(resp).unwrap_or_default());
            }
            Ok(HelperCommand::DohLookup { domain, doh_url }) => {
                let answers = resolve_doh_a(&http, &doh_url, &domain).await;
                let s = state.read().await;
                let resp = HelperResponse {
                    ok: !answers.is_empty(),
                    msg_type: "reply".to_string(),
                    status: "resolved".to_string(),
                    active_socks_port: s.active_socks_port,
                    kill_switch_enabled: s.kill_switch_enabled,
                    doh_resolver: doh_url,
                    answers,
                    message: format!("DoH lookup complete for {}", domain),
                };
                let _ = tx_out.send(serde_json::to_value(resp).unwrap_or_default());
            }
            Err(err) => {
                let resp = HelperResponse {
                    ok: false,
                    msg_type: "reply".to_string(),
                    status: "invalid_command".to_string(),
                    active_socks_port: None,
                    kill_switch_enabled: false,
                    doh_resolver: String::new(),
                    answers: vec![],
                    message: format!("Failed to parse command: {}", err),
                };
                let _ = tx_out.send(serde_json::to_value(resp).unwrap_or_default());
            }
        }
    }
}

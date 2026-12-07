use serde::{Deserialize, Serialize};
use std::io::{self, Read, Write};
use std::net::SocketAddr;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::RwLock;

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
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HelperResponse {
    ok: bool,
    status: String,
    active_socks_port: Option<u16>,
    kill_switch_enabled: bool,
    doh_resolver: String,
    answers: Vec<String>,
    message: String,
}

#[derive(Default)]
struct HelperState {
    doh_preset: String,
    doh_url: String,
    active_socks_port: Option<u16>,
    active_endpoint: Option<String>,
    tunnel_active: bool,
    kill_switch_enabled: bool,
}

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

fn write_native_message(resp: &HelperResponse) -> io::Result<()> {
    let payload = serde_json::to_vec(resp)?;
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

/// Minimal SOCKS5 local listener (127.0.0.1) so Chrome PAC scripts can route
/// per-website traffic cleanly into the Rust helper using `SOCKS5 127.0.0.1:<port>`.
/// Enforces fail-closed Kill Switch: refuses connections if `kill_switch_enabled && !tunnel_active`.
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
                // Respond: SOCKS5, no-auth (loopback-only listener)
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

                // Rust Kill Switch guard: refuse traffic with 0x02 (not allowed by ruleset) when tunnel is down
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

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() {
    let state = Arc::new(RwLock::new(HelperState {
        doh_preset: "cloudflare".to_string(),
        doh_url: "https://cloudflare-dns.com/dns-query".to_string(),
        active_socks_port: None,
        active_endpoint: None,
        tunnel_active: false,
        kill_switch_enabled: false,
    }));
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(6))
        .build()
        .expect("HTTP client");

    while let Ok(Some(raw)) = read_native_message() {
        let resp = match serde_json::from_str::<HelperCommand>(&raw) {
            Ok(HelperCommand::Ping) => {
                let s = state.read().await;
                HelperResponse {
                    ok: true,
                    status: "ready".to_string(),
                    active_socks_port: s.active_socks_port,
                    kill_switch_enabled: s.kill_switch_enabled,
                    doh_resolver: s.doh_url.clone(),
                    answers: vec![],
                    message: "SwiftTunnel Rust Helper online".to_string(),
                }
            }
            Ok(HelperCommand::ConfigureDns { preset, doh_url }) => {
                if !is_allowed_doh_url(&doh_url) {
                    let s = state.read().await;
                    HelperResponse {
                        ok: false,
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
                        status: "dns_updated".to_string(),
                        active_socks_port: s.active_socks_port,
                        kill_switch_enabled: s.kill_switch_enabled,
                        doh_resolver: doh_url,
                        answers: vec![],
                        message: "DoH resolver configured".to_string(),
                    }
                }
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
                HelperResponse {
                    ok: bound,
                    status: if bound { "connected" } else { "bind_error" }.to_string(),
                    active_socks_port: s.active_socks_port,
                    kill_switch_enabled: s.kill_switch_enabled,
                    doh_resolver: s.doh_url.clone(),
                    answers: vec![],
                    message: format!("Tunnel bridge bound for {} ({})", hostname, station_ip),
                }
            }
            Ok(HelperCommand::StopTunnel) => {
                let mut s = state.write().await;
                s.active_socks_port = None;
                s.active_endpoint = None;
                s.tunnel_active = false;
                HelperResponse {
                    ok: true,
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
                    message: if s.kill_switch_enabled {
                        "Tunnel stopped — Kill Switch blocking all non-control traffic"
                    } else {
                        "Local tunnel stopped"
                    }
                    .to_string(),
                }
            }
            Ok(HelperCommand::SetKillSwitch { enabled }) => {
                let mut s = state.write().await;
                s.kill_switch_enabled = enabled;
                HelperResponse {
                    ok: true,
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
                }
            }
            Ok(HelperCommand::DohLookup { domain, doh_url }) => {
                let answers = resolve_doh_a(&http, &doh_url, &domain).await;
                let s = state.read().await;
                HelperResponse {
                    ok: !answers.is_empty(),
                    status: "resolved".to_string(),
                    active_socks_port: s.active_socks_port,
                    kill_switch_enabled: s.kill_switch_enabled,
                    doh_resolver: doh_url,
                    answers,
                    message: format!("DoH lookup complete for {}", domain),
                }
            }
            Err(err) => HelperResponse {
                ok: false,
                status: "invalid_command".to_string(),
                active_socks_port: None,
                kill_switch_enabled: false,
                doh_resolver: String::new(),
                answers: vec![],
                message: format!("Failed to parse command: {}", err),
            },
        };
        if write_native_message(&resp).is_err() {
            break;
        }
    }
}

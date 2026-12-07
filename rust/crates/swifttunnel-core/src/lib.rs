use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use wasm_bindgen::prelude::*;

const MAX_RANGE_EXPANSION: u32 = 50;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NordServerRecord {
    pub id: u64,
    pub name: String,
    pub hostname: String,
    pub proxy_hostname: String,
    pub station_ip: String,
    pub load_percent: u8,
    pub country_id: i32,
    pub country_name: String,
    pub country_code: String,
    pub city_name: String,
    pub supports_https_proxy: bool,
    pub supports_wireguard: bool,
    pub wg_public_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteRule {
    pub id: String,
    pub domain: String,
    pub enabled: bool,
    pub country_id: Option<i32>,
    pub country_code: Option<String>,
    pub country_name: Option<String>,
    pub city_name: Option<String>,
    pub pinned_hostname: Option<String>,
    pub pinned_proxy_hostname: Option<String>,
    pub pinned_server_code: Option<String>,
    pub local_socks_port: Option<u16>,
}

const KILL_SWITCH_DIRECTIVE: &str = "PROXY 127.0.0.1:1";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PacConfig {
    pub connected: bool,
    pub connection_mode: String, // vpn_only | cf_vpn | google_vpn | cf_only | google_only
    pub transport_mode: String,  // chrome_https_proxy | rust_wireguard_helper
    pub site_routing_mode: String, // focus_only | exclude | all_traffic
    pub default_hostname: String,
    pub default_proxy_hostname: Option<String>,
    pub default_local_socks_port: u16,
    pub lan_bypass_enabled: bool,
    #[serde(default)]
    pub kill_switch_enabled: bool,
    #[serde(default)]
    pub tunnel_healthy: Option<bool>,
    pub focus_rules: Vec<SiteRule>,
    pub excluded_domains: Vec<String>,
}

#[derive(Debug, Clone)]
struct ParsedServerQuery {
    numbers: BTreeSet<u32>,
    number_tokens: Vec<String>,
    country_hint: Option<String>,
    location_hint: Option<String>,
    raw_lower: String,
}

/// Converts a NordVPN server hostname (e.g. `us13599.nordvpn.com`) into its TLS-valid
/// SSL proxy hostname (`us13599.proxy.nordvpn.com`, matching cert SAN `*.proxy.nordvpn.com`).
pub fn to_nord_proxy_hostname(hostname: &str, explicit_proxy: Option<&str>) -> String {
    if let Some(p) = explicit_proxy {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    let h = hostname.trim();
    if h.ends_with(".proxy.nordvpn.com") {
        return h.to_string();
    }
    if let Some(prefix) = h.strip_suffix(".nordvpn.com") {
        return format!("{}.proxy.nordvpn.com", prefix);
    }
    h.to_string()
}

/// Normalizes a user-entered domain or URL into a clean lowercase hostname.
/// Strips a leading `www.` so focusing `www.netflix.com` covers both `netflix.com` and `*.netflix.com`.
pub fn normalize_domain(raw: &str) -> Option<String> {
    let trimmed = raw.trim().to_lowercase();
    if trimmed.is_empty() {
        return None;
    }
    let without_scheme = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(&trimmed);
    let host_part = without_scheme
        .split(&['/', '?', '#'][..])
        .next()
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("")
        .trim_end_matches('.');

    let (wildcard, core_raw) = match host_part.strip_prefix("*.") {
        Some(rest) => (true, rest),
        None => (false, host_part),
    };
    let core = core_raw.strip_prefix("www.").unwrap_or(core_raw);

    if core.len() < 3 || core.len() > 253 || !core.contains('.') {
        return None;
    }
    for label in core.split('.') {
        if label.is_empty() || label.len() > 63 || label.starts_with('-') || label.ends_with('-') {
            return None;
        }
        if !label.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') {
            return None;
        }
    }

    if wildcard {
        Some(format!("*.{}", core))
    } else {
        Some(core.to_string())
    }
}

pub fn extract_server_number(name: &str, hostname: &str) -> Option<u32> {
    if let Some(pos) = name.find('#') {
        let digits: String = name[pos + 1..]
            .chars()
            .take_while(|c| c.is_ascii_digit())
            .collect();
        if let Ok(num) = digits.parse::<u32>() {
            return Some(num);
        }
    }
    let prefix = hostname.split('.').next().unwrap_or(hostname);
    let digits: String = prefix
        .chars()
        .skip_while(|c| c.is_ascii_alphabetic())
        .take_while(|c| c.is_ascii_digit())
        .collect();
    digits.parse::<u32>().ok()
}

fn parse_server_query(raw: &str) -> Option<ParsedServerQuery> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || !trimmed.chars().any(|c| c.is_ascii_digit()) {
        return None;
    }

    let mut numbers = BTreeSet::new();
    let mut number_tokens = Vec::new();
    let mut country_hint: Option<String> = None;
    let mut location_words = Vec::new();

    for token in trimmed.split(|c: char| c.is_whitespace() || c == ',' || c == ';') {
        let clean = token.trim().trim_matches(|c| c == '(' || c == ')');
        if clean.is_empty() {
            continue;
        }
        let no_suffix = clean
            .trim_end_matches(".proxy.nordvpn.com")
            .trim_end_matches(".nordvpn.com");

        if let Some((a, b)) = no_suffix.split_once('-').or_else(|| no_suffix.split_once('–')) {
            let start_s = a.trim().trim_start_matches('#');
            let end_s = b.trim().trim_start_matches('#');
            if let (Ok(start), Ok(end)) = (start_s.parse::<u32>(), end_s.parse::<u32>()) {
                if start > 0 && end >= start {
                    let capped = end.min(start + MAX_RANGE_EXPANSION - 1);
                    for n in start..=capped {
                        numbers.insert(n);
                    }
                    number_tokens.push(start_s.to_string());
                    if end_s != start_s {
                        number_tokens.push(end_s.to_string());
                    }
                    continue;
                }
            }
        }

        let alpha_prefix: String = no_suffix
            .chars()
            .take_while(|c| c.is_ascii_alphabetic())
            .collect();
        let rest = no_suffix[alpha_prefix.len()..].trim_start_matches(&['#', '-'][..]);
        if alpha_prefix.len() == 2 && !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
            if let Ok(num) = rest.parse::<u32>() {
                if country_hint.is_none() {
                    country_hint = Some(alpha_prefix.to_uppercase());
                }
                numbers.insert(num);
                number_tokens.push(rest.to_string());
                continue;
            }
        }

        let stripped = no_suffix.trim_start_matches('#');
        if !stripped.is_empty() && stripped.chars().all(|c| c.is_ascii_digit()) {
            if let Ok(num) = stripped.parse::<u32>() {
                numbers.insert(num);
                number_tokens.push(stripped.to_string());
                continue;
            }
        }

        if clean.chars().all(|c| c.is_ascii_alphabetic()) && clean.len() >= 2 {
            location_words.push(clean.to_lowercase());
        }
    }

    if numbers.is_empty() {
        return None;
    }

    let location_hint = if location_words.is_empty() {
        None
    } else {
        Some(location_words.join(" "))
    };

    Some(ParsedServerQuery {
        numbers,
        number_tokens,
        country_hint,
        location_hint,
        raw_lower: trimmed.trim_start_matches('#').to_lowercase(),
    })
}

fn matches_country_hint(server: &NordServerRecord, hint: &Option<String>) -> bool {
    let Some(h) = hint else { return true };
    let iso = server.country_code.to_uppercase();
    if iso == *h {
        return true;
    }
    if (h == "UK" && iso == "GB") || (h == "GB" && iso == "UK") {
        return true;
    }
    server.hostname.to_lowercase().starts_with(&h.to_lowercase())
}

fn matches_location_hint(server: &NordServerRecord, hint: &Option<String>) -> bool {
    let Some(h) = hint else { return true };
    server.city_name.to_lowercase().contains(h)
        || server.country_name.to_lowercase().contains(h)
        || server.name.to_lowercase().contains(h)
}

pub fn search_servers_internal(
    servers: &[NordServerRecord],
    query: &str,
    max_results: usize,
) -> Vec<NordServerRecord> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        let mut out = servers.to_vec();
        out.sort_by_key(|s| s.load_percent);
        out.truncate(max_results);
        return out;
    }

    if let Some(parsed) = parse_server_query(trimmed) {
        let single_prefix = if parsed.numbers.len() == 1 && parsed.number_tokens.len() == 1 {
            parsed.number_tokens.first().filter(|t| t.len() >= 3).cloned()
        } else {
            None
        };

        let mut scored: Vec<(u8, u32, u8, &NordServerRecord)> = Vec::new();
        for srv in servers {
            let num = extract_server_number(&srv.name, &srv.hostname);
            let hints_ok = matches_country_hint(srv, &parsed.country_hint)
                && matches_location_hint(srv, &parsed.location_hint);

            let rank = match num {
                Some(n) if parsed.numbers.contains(&n) && hints_ok => Some(0),
                Some(n) if parsed.numbers.contains(&n) => Some(1),
                Some(n)
                    if single_prefix
                        .as_deref()
                        .map(|p| n.to_string().starts_with(p))
                        .unwrap_or(false)
                        && hints_ok =>
                {
                    Some(2)
                }
                Some(n)
                    if single_prefix
                        .as_deref()
                        .map(|p| n.to_string().starts_with(p))
                        .unwrap_or(false) =>
                {
                    Some(3)
                }
                _ if parsed.raw_lower.len() >= 4
                    && (srv.hostname.to_lowercase().contains(&parsed.raw_lower)
                        || srv.name.to_lowercase().contains(&parsed.raw_lower)) =>
                {
                    Some(4)
                }
                _ => None,
            };

            if let Some(r) = rank {
                scored.push((r, num.unwrap_or(u32::MAX), srv.load_percent, srv));
            }
        }

        let has_exact = scored.iter().any(|x| x.0 <= 1);
        if has_exact && parsed.numbers.len() > 1 {
            scored.retain(|x| x.0 <= 1);
        }
        scored.sort_by_key(|x| (x.0, x.1, x.2));
        return scored
            .into_iter()
            .take(max_results)
            .map(|x| x.3.clone())
            .collect();
    }

    let q = trimmed.to_lowercase();
    let mut matches: Vec<&NordServerRecord> = servers
        .iter()
        .filter(|s| {
            s.country_name.to_lowercase().contains(&q)
                || s.city_name.to_lowercase().contains(&q)
                || s.country_code.to_lowercase() == q
                || s.hostname.to_lowercase().contains(&q)
                || s.name.to_lowercase().contains(&q)
        })
        .collect();
    matches.sort_by_key(|s| s.load_percent);
    matches.into_iter().take(max_results).cloned().collect()
}

fn format_proxy_directive(
    transport_mode: &str,
    hostname: &str,
    explicit_proxy: Option<&str>,
    socks_port: u16,
    kill_switch_enabled: bool,
) -> String {
    if transport_mode == "rust_wireguard_helper" {
        if kill_switch_enabled {
            // Fail-closed: strip `; DIRECT` fallback so traffic drops if helper/tunnel stops
            format!("SOCKS5 127.0.0.1:{}", socks_port)
        } else {
            format!("SOCKS5 127.0.0.1:{}; DIRECT", socks_port)
        }
    } else {
        let proxy_host = to_nord_proxy_hostname(hostname, explicit_proxy);
        format!("HTTPS {}:89", proxy_host)
    }
}

/// Returns true when fail-closed Kill Switch must block all non-control-plane browser traffic.
pub fn is_kill_switch_tripped(cfg: &PacConfig) -> bool {
    let is_vpn = cfg.connection_mode == "vpn_only"
        || cfg.connection_mode == "cf_vpn"
        || cfg.connection_mode == "google_vpn";
    if !cfg.kill_switch_enabled || !is_vpn {
        return false;
    }
    let missing_node = cfg.default_hostname.trim().is_empty()
        && cfg
            .default_proxy_hostname
            .as_deref()
            .map(|s| s.trim().is_empty())
            .unwrap_or(true);
    let unhealthy = matches!(cfg.tunnel_healthy, Some(false));
    !cfg.connected || missing_node || unhealthy
}

/// Compiles a minimal, TLS-valid, injection-safe Chrome MV3 PAC script with Kill Switch support.
pub fn compile_pac_script_internal(cfg: &PacConfig) -> String {
    let is_vpn = cfg.connection_mode == "vpn_only"
        || cfg.connection_mode == "cf_vpn"
        || cfg.connection_mode == "google_vpn";

    // Fail-closed Kill Switch enforcement: block all traffic if VPN tunnel or proxy drops
    if is_kill_switch_tripped(cfg) {
        let mut lines = Vec::new();
        lines.push("function FindProxyForURL(url, host) {".to_string());
        lines.push("  var h = (host || \"\").toLowerCase();".to_string());
        lines.push("  function matchDomain(d) { return h === d || dnsDomainIs(h, \".\" + d); }".to_string());
        if cfg.lan_bypass_enabled {
            lines.push("  if (isPlainHostName(h) || h === \"localhost\" || shExpMatch(h, \"*.local\") || /^(127\\.|10\\.|192\\.168\\.|172\\.(1[6-9]|2\\d|3[0-1])\\.)/.test(h)) {".to_string());
            lines.push("    return \"DIRECT\";".to_string());
            lines.push("  }".to_string());
        }
        // Keep NordVPN API reachable so the user can re-establish the tunnel
        lines.push("  if (matchDomain(\"nordvpn.com\")) return \"DIRECT\";".to_string());
        lines.push(format!(
            "  // Kill Switch Engaged: fail-closed blackhole prevents unencrypted leaks\n  return \"{}\";",
            KILL_SWITCH_DIRECTIVE
        ));
        lines.push("}".to_string());
        return lines.join("\n");
    }

    if !cfg.connected || !is_vpn || cfg.default_hostname.trim().is_empty() {
        return "function FindProxyForURL(url, host) {\n  return \"DIRECT\";\n}\n".to_string();
    }

    let default_proxy = format_proxy_directive(
        &cfg.transport_mode,
        &cfg.default_hostname,
        cfg.default_proxy_hostname.as_deref(),
        cfg.default_local_socks_port,
        cfg.kill_switch_enabled,
    );

    let mut lines = Vec::new();
    lines.push("function FindProxyForURL(url, host) {".to_string());
    lines.push("  var h = (host || \"\").toLowerCase();".to_string());
    lines.push("  function matchDomain(d) { return h === d || dnsDomainIs(h, \".\" + d); }".to_string());

    if cfg.lan_bypass_enabled {
        lines.push("  if (isPlainHostName(h) || h === \"localhost\" || shExpMatch(h, \"*.local\") || /^(127\\.|10\\.|192\\.168\\.|172\\.(1[6-9]|2\\d|3[0-1])\\.)/.test(h)) {".to_string());
        lines.push("    return \"DIRECT\";".to_string());
        lines.push("  }".to_string());
    }

    // Never proxy NordVPN API or proxy hosts themselves
    lines.push("  if (matchDomain(\"nordvpn.com\")) return \"DIRECT\";".to_string());

    let active_rules: Vec<&SiteRule> = cfg.focus_rules.iter().filter(|r| r.enabled).collect();
    for rule in &active_rules {
        if let Some(norm) = normalize_domain(&rule.domain) {
            let clean = norm.trim_start_matches("*.");
            if let Some(pin_host) = rule.pinned_hostname.as_deref().filter(|s| !s.is_empty()) {
                let directive = format_proxy_directive(
                    &cfg.transport_mode,
                    pin_host,
                    rule.pinned_proxy_hostname.as_deref(),
                    rule.local_socks_port.unwrap_or(cfg.default_local_socks_port),
                    cfg.kill_switch_enabled,
                );
                lines.push(format!("  if (matchDomain(\"{}\")) return \"{}\";", clean, directive));
            } else if cfg.site_routing_mode == "focus_only" {
                lines.push(format!("  if (matchDomain(\"{}\")) return \"{}\";", clean, default_proxy));
            }
        }
    }

    if cfg.site_routing_mode == "focus_only" {
        lines.push("  return \"DIRECT\";".to_string());
    } else if cfg.site_routing_mode == "exclude" {
        for dom in &cfg.excluded_domains {
            if let Some(norm) = normalize_domain(dom) {
                let clean = norm.trim_start_matches("*.");
                lines.push(format!("  if (matchDomain(\"{}\")) return \"DIRECT\";", clean));
            }
        }
        lines.push(format!("  return \"{}\";", default_proxy));
    } else {
        lines.push(format!("  return \"{}\";", default_proxy));
    }

    lines.push("}".to_string());
    lines.join("\n")
}

#[wasm_bindgen]
pub fn search_servers_json(servers_json: &str, query: &str, max_results: usize) -> String {
    let servers: Vec<NordServerRecord> = serde_json::from_str(servers_json).unwrap_or_default();
    let matched = search_servers_internal(&servers, query, max_results);
    serde_json::to_string(&matched).unwrap_or_else(|_| "[]".to_string())
}

#[wasm_bindgen]
pub fn compile_pac_script_json(config_json: &str) -> String {
    match serde_json::from_str::<PacConfig>(config_json) {
        Ok(cfg) => compile_pac_script_internal(&cfg),
        Err(_) => "function FindProxyForURL(url, host) { return \"DIRECT\"; }".to_string(),
    }
}

#[wasm_bindgen]
pub fn validate_domain_wasm(raw: &str) -> String {
    normalize_domain(raw).unwrap_or_default()
}

#[wasm_bindgen]
pub fn is_kill_switch_blocking_wasm(
    connected: bool,
    kill_switch_enabled: bool,
    tunnel_healthy: bool,
) -> bool {
    kill_switch_enabled && (!connected || !tunnel_healthy)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kill_switch_blocks_all_traffic_when_tunnel_lost() {
        let cfg = PacConfig {
            connected: false,
            connection_mode: "vpn_only".to_string(),
            transport_mode: "chrome_https_proxy".to_string(),
            site_routing_mode: "focus_only".to_string(),
            default_hostname: "us13558.nordvpn.com".to_string(),
            default_proxy_hostname: Some("us13558.proxy.nordvpn.com".to_string()),
            default_local_socks_port: 10808,
            lan_bypass_enabled: true,
            kill_switch_enabled: true,
            tunnel_healthy: Some(false),
            focus_rules: vec![],
            excluded_domains: vec![],
        };
        let pac = compile_pac_script_internal(&cfg);
        assert!(pac.contains("PROXY 127.0.0.1:1"));
        assert!(is_kill_switch_tripped(&cfg));
    }

    #[test]
    fn kill_switch_strips_direct_fallback_from_socks5() {
        let dir = format_proxy_directive(
            "rust_wireguard_helper",
            "us13558.nordvpn.com",
            None,
            10808,
            true,
        );
        assert_eq!(dir, "SOCKS5 127.0.0.1:10808");
    }
}

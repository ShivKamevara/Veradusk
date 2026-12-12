use reqwest::{header::HeaderName, Client, Method, Url};
use serde::Serialize;
use std::{
    collections::HashMap,
    net::IpAddr,
    process::Command,
    time::Duration,
};
use sysinfo::System;

const MAX_PROXY_REQUEST_BYTES: usize = 4 * 1024 * 1024;
const MAX_PROXY_RESPONSE_BYTES: usize = 8 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HardwareProfile {
    total_memory_gb: f64,
    gpu_name: Option<String>,
    gpu_memory_gb: Option<f64>,
}

#[derive(Serialize)]
struct LocalProxyResponse {
    status: u16,
    headers: HashMap<String, String>,
    body: String,
}

fn is_private_or_loopback_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(address) => {
            address.is_loopback() || address.is_private() || address.is_link_local()
        }
        IpAddr::V6(address) => {
            address.is_loopback()
                || address.is_unique_local()
                || address.is_unicast_link_local()
                || address.to_ipv4_mapped().is_some_and(|mapped| {
                    mapped.is_loopback() || mapped.is_private() || mapped.is_link_local()
                })
        }
    }
}

fn is_allowed_local_url(raw_url: &str) -> Result<Url, String> {
    let url = Url::parse(raw_url).map_err(|_| "Invalid local endpoint URL.".to_string())?;
    if url.scheme() != "http" || !url.username().is_empty() || url.password().is_some() {
        return Err("The native local bridge only permits credential-free HTTP local endpoints.".to_string());
    }
    let host_is_local = match url.host().ok_or_else(|| "Local endpoint has no host.".to_string())? {
        url::Host::Ipv4(address) => is_private_or_loopback_ip(IpAddr::V4(address)),
        url::Host::Ipv6(address) => is_private_or_loopback_ip(IpAddr::V6(address)),
        url::Host::Domain(domain) => {
            domain.eq_ignore_ascii_case("localhost") || domain.to_ascii_lowercase().ends_with(".localhost")
        }
    };
    if !host_is_local {
        return Err("The native bridge is restricted to loopback and private LAN addresses.".to_string());
    }
    Ok(url)
}

fn local_client() -> Result<Client, String> {
    Client::builder()
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| format!("Unable to initialize the native local HTTP client: {error}"))
}

fn gpu_vram_from_nvidia_smi() -> Option<(String, f64)> {
    let output = Command::new("nvidia-smi")
        .args([
            "--query-gpu=name,memory.total",
            "--format=csv,noheader,nounits",
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let line = String::from_utf8_lossy(&output.stdout)
        .lines()
        .next()?
        .trim()
        .to_string();
    let (name, memory_mib) = line.rsplit_once(',')?;
    let memory_mib = memory_mib.trim().parse::<f64>().ok()?;
    Some((name.trim().to_string(), memory_mib / 1024.0))
}

#[cfg(target_os = "linux")]
fn gpu_vram_from_platform() -> Option<(String, f64)> {
    let devices = std::fs::read_dir("/sys/class/drm").ok()?;
    for device in devices.flatten() {
        let memory_path = device.path().join("device/mem_info_vram_total");
        let Ok(memory) = std::fs::read_to_string(memory_path) else {
            continue;
        };
        let Ok(memory_bytes) = memory.trim().parse::<f64>() else {
            continue;
        };
        if memory_bytes > 0.0 {
            return Some(("Linux DRM GPU".to_string(), memory_bytes / 1_073_741_824.0));
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn gpu_vram_from_platform() -> Option<(String, f64)> {
    let output = Command::new("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Get-CimInstance Win32_VideoController | Select-Object -First 1 Name,AdapterRAM | ConvertTo-Json -Compress",
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let value: serde_json::Value = serde_json::from_slice(&output.stdout).ok()?;
    let name = value.get("Name")?.as_str()?.trim().to_string();
    let memory = value.get("AdapterRAM")?.as_u64()?;
    if memory == u32::MAX as u64 || memory == 0 {
        return None;
    }
    Some((name, memory as f64 / 1_073_741_824.0))
}

#[cfg(target_os = "macos")]
fn gpu_vram_from_platform() -> Option<(String, f64)> {
    fn find_string<'a>(value: &'a serde_json::Value, keys: &[&str]) -> Option<&'a str> {
        match value {
            serde_json::Value::Object(object) => {
                for key in keys {
                    if let Some(value) = object.get(*key).and_then(serde_json::Value::as_str) {
                        return Some(value);
                    }
                }
                object.values().find_map(|child| find_string(child, keys))
            }
            serde_json::Value::Array(items) => items.iter().find_map(|item| find_string(item, keys)),
            _ => None,
        }
    }

    let output = Command::new("system_profiler")
        .args(["SPDisplaysDataType", "-json"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let value: serde_json::Value = serde_json::from_slice(&output.stdout).ok()?;
    let name = find_string(&value, &["_name", "sppci_model"])?;
    let memory = find_string(&value, &["spdisplays_vram", "spdisplays_vram_shared"])?;
    let number: f64 = memory
        .split_whitespace()
        .next()?
        .trim_end_matches(|character: char| !character.is_ascii_digit() && character != '.')
        .parse()
        .ok()?;
    let lower = memory.to_ascii_lowercase();
    let memory_gb = if lower.contains("gib") || lower.contains("gb") {
        number
    } else if lower.contains("mib") || lower.contains("mb") {
        number / 1024.0
    } else {
        return None;
    };
    Some((name.to_string(), memory_gb))
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
fn gpu_vram_from_platform() -> Option<(String, f64)> {
    None
}

fn gpu_hardware() -> (Option<String>, Option<f64>) {
    gpu_vram_from_nvidia_smi()
        .or_else(gpu_vram_from_platform)
        .map(|(name, memory)| (Some(name), Some(memory)))
        .unwrap_or((None, None))
}

#[tauri::command]
fn hardware_profile() -> HardwareProfile {
    let mut system = System::new();
    system.refresh_memory();
    let total_memory_gb = system.total_memory() as f64 / 1_073_741_824.0;
    let (gpu_name, gpu_memory_gb) = gpu_hardware();
    HardwareProfile {
        total_memory_gb,
        gpu_name,
        gpu_memory_gb,
    }
}

#[tauri::command]
async fn check_local_endpoint(url: String) -> Result<u16, String> {
    let url = is_allowed_local_url(&url)?;
    let response = local_client()?
        .get(url)
        .send()
        .await
        .map_err(|error| format!("Local endpoint check failed: {error}"))?;
    Ok(response.status().as_u16())
}

#[tauri::command]
async fn proxy_local_request(
    url: String,
    method: String,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
) -> Result<LocalProxyResponse, String> {
    let url = is_allowed_local_url(&url)?;
    let method = Method::from_bytes(method.as_bytes())
        .map_err(|_| "Invalid HTTP method.".to_string())?;
    if method != Method::GET && method != Method::POST {
        return Err("The native local bridge permits GET and POST only.".to_string());
    }
    if body.as_ref().is_some_and(|value| value.len() > MAX_PROXY_REQUEST_BYTES) {
        return Err("Local proxy request exceeds the 4 MB size limit.".to_string());
    }
    let client = local_client()?;
    let mut request = client.request(method, url);
    if let Some(headers) = headers {
        for (name, value) in headers {
            let normalized = name.to_ascii_lowercase();
            if !matches!(normalized.as_str(), "accept" | "authorization" | "content-type") {
                continue;
            }
            let header_name = HeaderName::from_bytes(normalized.as_bytes())
                .map_err(|_| "Invalid HTTP header name.".to_string())?;
            request = request.header(header_name, value);
        }
    }
    if let Some(body) = body {
        request = request.body(body);
    }
    let mut response = request
        .send()
        .await
        .map_err(|error| format!("Native local request failed: {error}"))?;
    if response.content_length().is_some_and(|length| length > MAX_PROXY_RESPONSE_BYTES as u64) {
        return Err("Local proxy response exceeds the 8 MB size limit.".to_string());
    }
    let status = response.status().as_u16();
    let mut response_headers = HashMap::new();
    for (name, value) in response.headers() {
        if matches!(name.as_str(), "content-type" | "cache-control" | "etag") {
            if let Ok(value) = value.to_str() {
                response_headers.insert(name.to_string(), value.to_string());
            }
        }
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("Unable to read local response: {error}"))?
    {
        if bytes.len() + chunk.len() > MAX_PROXY_RESPONSE_BYTES {
            return Err("Local proxy response exceeds the 8 MB size limit.".to_string());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(LocalProxyResponse {
        status,
        headers: response_headers,
        body: String::from_utf8_lossy(&bytes).into_owned(),
    })
}

#[tauri::command]
async fn is_ollama_running() -> bool {
    let url = match Url::parse("http://127.0.0.1:11434/api/tags") {
        Ok(url) => url,
        Err(_) => return false,
    };
    let Ok(client) = local_client() else {
        return false;
    };
    client
        .get(url)
        .send()
        .await
        .is_ok_and(|response| response.status().is_success())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .invoke_handler(tauri::generate_handler![
            hardware_profile,
            check_local_endpoint,
            proxy_local_request,
            is_ollama_running
        ])
        .run(tauri::generate_context!())
        .expect("error while running Veradusk");
}

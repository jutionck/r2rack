//! Reachability probe. WKWebView's `navigator.onLine` does not track Wi-Fi changes
//! reliably, so the frontend asks Rust instead. A plain TCP connect to Cloudflare's
//! anycast IPs: no DNS, no HTTP, no R2 request (costs no Class A/B ops).

use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

const TARGETS: [&str; 2] = ["1.1.1.1:443", "1.0.0.1:443"];
const TIMEOUT: Duration = Duration::from_secs(3);

fn reachable() -> bool {
    TARGETS.iter().any(|t| {
        t.parse::<SocketAddr>()
            .map(|addr| TcpStream::connect_timeout(&addr, TIMEOUT).is_ok())
            .unwrap_or(false)
    })
}

#[tauri::command]
pub async fn check_network() -> bool {
    tauri::async_runtime::spawn_blocking(reachable).await.unwrap_or(false)
}

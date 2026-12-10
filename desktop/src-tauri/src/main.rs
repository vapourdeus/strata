#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::Command;
use std::time::Duration;
use tauri::menu::{Menu, MenuItemBuilder, SubmenuBuilder};
use tauri::webview::NewWindowResponse;
use tauri::window::Color;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

/// The bundled connect page. Remote servers never get IPC: only this local page can call check_server.
const CONNECT_PAGE: &str = if cfg!(windows) { "http://tauri.localhost/?change=1" } else { "tauri://localhost/?change=1" };

/// Open an external http(s) URL in the user's default browser.
fn open_in_browser(url: &str) {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return;
    }
    #[cfg(target_os = "macos")]
    let _ = Command::new("open").arg(url).spawn();
    #[cfg(target_os = "windows")]
    let _ = Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let _ = Command::new("xdg-open").arg(url).spawn();
}

/// Checks the URL answers like a Strata server. Done in Rust so it is not blocked by CORS or mixed content.
#[tauri::command]
async fn check_server(url: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(6)).build();
        let body: serde_json::Value = agent
            .get(&format!("{}/api/health", url.trim_end_matches('/')))
            .call()
            .map_err(|e| format!("Could not reach the server: {e}"))?
            .into_json()
            .map_err(|_| "That address answered, but it is not a Strata server.".to_string())?;
        if body.get("ok") == Some(&serde_json::Value::Bool(true)) {
            Ok(())
        } else {
            Err("That address answered, but it is not a Strata server.".to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![check_server])
        .setup(|app| {
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Strata")
                .inner_size(1280.0, 820.0)
                .min_inner_size(800.0, 560.0)
                .background_color(Color(0x0a, 0x0a, 0x0b, 0xff))
                .on_new_window(|url, _features| {
                    open_in_browser(url.as_str());
                    NewWindowResponse::Deny
                })
                .build()?;

            let menu = Menu::default(app.handle())?;
            let change = MenuItemBuilder::with_id("change-server", "Change server").accelerator("CmdOrCtrl+Shift+K").build(app)?;
            // The webview has no built-in reload shortcut, so the app gives one to pick up server updates.
            let reload = MenuItemBuilder::with_id("reload", "Reload").accelerator("CmdOrCtrl+R").build(app)?;
            menu.append(&SubmenuBuilder::new(app, "Server").item(&reload).item(&change).build()?)?;
            app.set_menu(menu)?;
            app.on_menu_event(|app, event| {
                let Some(w) = app.get_webview_window("main") else { return };
                match event.id().as_ref() {
                    "change-server" => {
                        let _ = w.navigate(CONNECT_PAGE.parse().unwrap());
                    }
                    "reload" => {
                        let _ = w.eval("location.reload()");
                    }
                    _ => {}
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Strata");
}

mod accounts;
mod browse;
mod bucket_settings;
mod buckets;
mod db;
mod error;
mod mcp;
mod mcp_clients;
mod net;
mod objects;
mod r2_client;
mod s3_source;
mod search;
mod secrets;
mod servers;
mod time;
mod transfer;
mod usage;

use std::sync::Mutex;

use tauri::{Emitter, Manager};

/// `r2rack mcp`: run the read-only MCP server on stdio instead of the app.
pub fn run_mcp() -> i32 {
    mcp::run()
}

/// The material the system draws behind the window, if any: the webview makes the
/// sidebar translucent only when this says something is really there. Windows
/// applies its own from the webview (it depends on the Windows version).
#[tauri::command]
fn window_material() -> Option<&'static str> {
    cfg!(target_os = "macos").then_some("vibrancy")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(transfer::Transfers::default())
        .manage(s3_source::S3Sources::default())
        .manage(search::SearchIndexes::default())
        .manage(servers::Servers::default())
        .register_asynchronous_uri_scheme_protocol(servers::PREVIEW_SCHEME, |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(servers::serve_preview(app, request).await);
            });
        })
        .setup(|app| {
            #[cfg(desktop)]
            {
                app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
                app.handle().plugin(tauri_plugin_process::init())?;
            }
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let conn = db::open(&dir.join("r2rack.db"))?;
            let mcp_on = db::get_setting(&conn, db::MCP_ENABLED)?.as_deref() == Some("1");
            app.manage(accounts::AppState {
                db: Mutex::new(conn),
                clients: Default::default(),
                usage: Default::default(),
            });
            if mcp_on {
                std::thread::spawn(mcp_clients::refresh_outdated);
            }
            transfer::restore(app.handle())?;
            transfer::spawn_ticker(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Files dropped on the window become an upload source. The paths stay in
            // Rust; the webview only gets a token and the names.
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event
                && !paths.is_empty()
            {
                let app = window.app_handle();
                let set = app.state::<transfer::Transfers>().add_sources(paths.clone());
                let _ = app.emit("files-dropped", set);
            }
        })
        .invoke_handler(tauri::generate_handler![
            window_material,
            servers::list_servers,
            servers::create_server,
            servers::update_server,
            servers::delete_server,
            servers::test_server,
            servers::list_ssh_keys,
            servers::pick_ssh_key,
            servers::list_server_dir,
            servers::server_file_info,
            servers::server_text,
            servers::server_preview_link,
            transfer::enqueue_server_download,
            accounts::list_accounts,
            accounts::create_account,
            accounts::update_account,
            accounts::delete_account,
            accounts::test_connection,
            accounts::test_account,
            browse::list_buckets,
            browse::list_objects,
            objects::head_object,
            objects::presign_object,
            objects::preview_text,
            objects::create_share_link,
            buckets::create_bucket,
            bucket_settings::get_bucket_settings,
            bucket_settings::save_bucket_cors,
            bucket_settings::save_bucket_lifecycle,
            bucket_settings::create_upload_link,
            bucket_settings::allow_upload_page,
            search::search_objects,
            search::forget_search,
            transfer::plan_empty_bucket,
            s3_source::check_s3_source,
            transfer::pick_destination,
            transfer::enqueue_download,
            transfer::list_transfers,
            transfer::cancel_transfer,
            transfer::pause_transfer,
            transfer::resume_transfer,
            transfer::clear_transfers,
            transfer::pick_upload_sources,
            transfer::plan_upload,
            transfer::plan_copy,
            transfer::plan_server_upload,
            transfer::plan_delete,
            transfer::plan_metadata,
            transfer::plan_rename,
            transfer::start_plan,
            transfer::discard_plan,
            net::check_network,
            usage::get_usage,
            mcp::get_mcp_settings,
            mcp::set_mcp_enabled,
            mcp_clients::list_mcp_clients,
            mcp_clients::connect_mcp_client,
            mcp_clients::disconnect_mcp_client,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

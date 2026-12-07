mod accounts;
mod browse;
mod db;
mod error;
mod net;
mod objects;
mod r2_client;
mod secrets;
mod transfer;

use std::sync::Mutex;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(transfer::Transfers::default())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let conn = db::open(&dir.join("r2rack.db"))?;
            app.manage(accounts::AppState {
                db: Mutex::new(conn),
                clients: Default::default(),
            });
            transfer::spawn_ticker(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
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
            transfer::pick_destination,
            transfer::enqueue_download,
            transfer::list_transfers,
            transfer::cancel_transfer,
            transfer::clear_transfers,
            net::check_network,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

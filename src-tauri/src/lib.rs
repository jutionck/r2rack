mod accounts;
mod browse;
mod db;
mod error;
mod objects;
mod r2_client;
mod secrets;

use std::sync::Mutex;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(objects::Downloads::default())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let conn = db::open(&dir.join("r2desk.db"))?;
            app.manage(accounts::AppState {
                db: Mutex::new(conn),
                clients: Default::default(),
            });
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
            objects::download_object,
            objects::cancel_download,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

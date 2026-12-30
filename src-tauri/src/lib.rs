pub mod commands;
pub mod config;
pub mod logging;
pub mod state;
pub mod worker;
pub mod worker_event;

use tauri::Manager;

use crate::state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .manage(AppState::default())
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      commands::get_stations,
      commands::get_status,
      commands::start_search,
      commands::stop_search
    ])
    .on_window_event(|window, event| {
      if let tauri::WindowEvent::Destroyed = event {
        let app = window.app_handle();
        let state = app.state::<AppState>();
        let handle = {
          let mut inner = state.lock();
          inner.snapshot.finish_stopped();
          inner.worker.take()
        };
        if let Some(handle) = handle {
          // 워커에 stop을 보내고 stdin을 닫아 Chrome/임시 프로필 정리를 기다린다(최대 2.5초, 이후 강제 종료).
          crate::worker::terminate_worker(handle, 2500);
        }
      }
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}

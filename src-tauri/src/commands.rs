use std::io::Write;
use std::path::PathBuf;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::config::{validate_start_config, StartConfig};
use crate::logging::append_line;
use crate::state::{AppState, ConfigSummary, Snapshot};
use crate::worker::{
    node_from_login_shell, resolve_node_path, resolve_stations_path, resolve_worker_script_for_build,
    spawn_worker, terminate_worker,
};
use crate::worker_event::WorkerEvent;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Station {
    pub code: String,
    pub name: String,
}

fn dev_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..")
}

#[tauri::command]
pub fn get_stations(app: AppHandle) -> Result<Vec<Station>, String> {
    let resource_dir = app.path().resource_dir().ok();
    let dev_data = dev_root().join("data").join("stations.json");
    let path = resolve_stations_path(&dev_data, resource_dir.as_deref())
        .ok_or_else(|| "역 목록 파일을 찾을 수 없습니다.".to_string())?;
    let raw = std::fs::read_to_string(&path).map_err(|e| format!("역 목록을 읽지 못했습니다: {e}"))?;
    serde_json::from_str::<Vec<Station>>(&raw).map_err(|e| format!("역 목록 형식이 올바르지 않습니다: {e}"))
}

#[tauri::command]
pub fn get_status(state: State<'_, AppState>) -> Snapshot {
    state.lock().snapshot.clone()
}

#[tauri::command]
pub fn start_search(app: AppHandle, state: State<'_, AppState>, config: StartConfig) -> Result<(), String> {
    validate_start_config(&config, chrono::Local::now().date_naive())?;

    let env_node = std::env::var("LETSTRAIN_NODE").ok();
    let login_shell_node = node_from_login_shell();
    let common = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"];
    let node = resolve_node_path(env_node, login_shell_node, &common)
        .ok_or_else(|| "Node.js를 찾을 수 없습니다. Node.js 20 이상을 설치하세요.".to_string())?;

    let resource_dir = app.path().resource_dir().ok();
    let env_worker = std::env::var("LETSTRAIN_WORKER").ok();
    let dev_worker = dev_root().join("worker").join("main.mjs");
    let script = resolve_worker_script_for_build(cfg!(debug_assertions), &dev_worker, resource_dir.as_deref(), env_worker)
        .ok_or_else(|| "자동화 워커 스크립트를 찾을 수 없습니다.".to_string())?;

    let data_dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("letstrain"));
    let diagnostics_dir = data_dir.join("diagnostics");
    let _ = std::fs::create_dir_all(&diagnostics_dir);
    let log_file = data_dir
        .join("logs")
        .join(format!("app-{}.log", chrono::Local::now().format("%Y%m%d")));
    if let Some(parent) = log_file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    let mut inner = state.lock();
    if inner.snapshot.running {
        return Err("이미 작업이 진행 중입니다.".to_string());
    }

    let need_spawn = match inner.worker.as_mut() {
        Some(handle) => matches!(handle.child.try_wait(), Ok(Some(_)) | Err(_)),
        None => true,
    };
    if need_spawn {
        inner.worker = None;
        inner.worker_gen += 1;
        let generation = inner.worker_gen;
        let handle = spawn_worker(app.clone(), &node, &script, generation)?;
        inner.worker = Some(handle);
    }
    inner.log_file = Some(log_file.clone());
    inner.job_seq += 1;
    inner.snapshot.begin(ConfigSummary::from(&config));

    let start_msg = serde_json::json!({
        "type": "start",
        "config": config,
        "paths": { "diagnosticsDir": diagnostics_dir.to_string_lossy() }
    });
    let line = format!("{}\n", start_msg);
    let write_result = match inner.worker.as_mut() {
        Some(handle) => handle
            .stdin
            .write_all(line.as_bytes())
            .and_then(|_| handle.stdin.flush()),
        None => Err(std::io::Error::new(std::io::ErrorKind::BrokenPipe, "worker missing")),
    };
    if let Err(err) = write_result {
        if let Some(mut handle) = inner.worker.take() {
            let _ = handle.child.kill();
            let _ = handle.child.wait();
        }
        let message = format!("워커에 명령을 전달하지 못했습니다: {err}");
        inner.snapshot.fail("WORKER_EXITED", &message);
        drop(inner);
        let _ = app.emit("worker-event", &WorkerEvent::Error { code: "WORKER_EXITED".to_string(), message: message.clone() });
        let _ = app.emit(
            "worker-event",
            &WorkerEvent::State { state: "error".into(), detail: Some(message.clone()) },
        );
        return Err(message);
    }
    append_line(
        &log_file,
        &format!(
            "[app] start_search from={} to={} date={} time={}-{} groups={:?} seatPref={} passengers={} interval={} maxMinutes={} dryRun={}",
            config.from.trim(), config.to.trim(), config.date, config.time_from, config.time_to,
            config.train_groups, config.seat_pref, config.passengers, config.interval_sec, config.max_minutes, config.dry_run
        ),
    );
    Ok(())
}

#[tauri::command]
pub fn stop_search(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let mut inner = state.lock();
    if let Some(handle) = inner.worker.as_mut() {
        let _ = handle.stdin.write_all(b"{\"type\":\"stop\"}\n");
        let _ = handle.stdin.flush();
    }
    let should_watch = inner.snapshot.running;
    let seq = inner.job_seq;
    drop(inner);

    if should_watch {
        let app2 = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(5));
            let state = app2.state::<AppState>();
            let handle = {
                let mut inner = state.lock();
                if inner.snapshot.running && inner.job_seq == seq {
                    inner.worker.take()
                } else {
                    None
                }
            };
            if let Some(handle) = handle {
                terminate_worker(handle, 1500);
                let message = "워커가 응답하지 않아 종료했습니다.".to_string();
                {
                    let mut inner = state.lock();
                    inner.worker = None;
                    inner.snapshot.fail("WORKER_EXITED", &message);
                }
                let _ = app2.emit("worker-event", &WorkerEvent::Error { code: "WORKER_EXITED".to_string(), message: message.clone() });
                let _ = app2.emit(
                    "worker-event",
                    &WorkerEvent::State { state: "error".into(), detail: Some(message) },
                );
            }
        });
    }
    Ok(())
}

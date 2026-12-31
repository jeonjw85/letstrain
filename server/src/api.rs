use std::convert::Infallible;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::rejection::JsonRejection;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::Json;
use axum::routing::{get, post};
use axum::Router;
use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use tokio_stream::wrappers::BroadcastStream;
use tower_http::services::{ServeDir, ServeFile};

use crate::config::{validate_start_config, StartConfig};
use crate::logging::append_line;
use crate::state::{AppState, Snapshot};
use crate::worker::{
    node_from_login_shell, resolve_node_path, resolve_stations_path, resolve_worker_script,
    spawn_worker, terminate_worker,
};
use crate::worker_event::WorkerEvent;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Station {
    pub code: String,
    pub name: String,
}

type ApiError = (StatusCode, Json<serde_json::Value>);

fn api_error(status: StatusCode, message: String) -> ApiError {
    (status, Json(serde_json::json!({ "error": message })))
}

pub fn data_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("LETSTRAIN_DATA_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
    PathBuf::from(home).join(".letstrain")
}

fn dev_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..")
}

pub fn snapshot_payload(snapshot: &Snapshot) -> String {
    let snapshot_json = serde_json::to_string(snapshot).unwrap_or_else(|_| "null".to_string());
    format!("{{\"type\":\"snapshot\",\"snapshot\":{snapshot_json}}}")
}

pub fn router(state: Arc<AppState>, dist_dir: PathBuf) -> Router {
    let index = dist_dir.join("index.html");
    Router::new()
        .route("/api/stations", get(get_stations))
        .route("/api/status", get(get_status))
        .route("/api/start", post(start_job))
        .route("/api/stop", post(stop_job))
        .route("/api/events", get(events))
        .with_state(state)
        .fallback_service(ServeDir::new(&dist_dir).not_found_service(ServeFile::new(index)))
}

async fn get_stations() -> Result<Json<Vec<Station>>, ApiError> {
    let env_override = std::env::var("LETSTRAIN_STATIONS").ok();
    let path = resolve_stations_path(&dev_root().join("data").join("stations.json"), env_override)
        .ok_or_else(|| api_error(StatusCode::INTERNAL_SERVER_ERROR, "역 목록 파일을 찾을 수 없습니다.".to_string()))?;
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("역 목록을 읽지 못했습니다: {e}")))?;
    let stations: Vec<Station> = serde_json::from_str(&raw)
        .map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("역 목록 형식이 올바르지 않습니다: {e}")))?;
    Ok(Json(stations))
}

async fn get_status(State(state): State<Arc<AppState>>) -> Json<Snapshot> {
    Json(state.lock().snapshot.clone())
}

async fn start_job(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<StartConfig>, JsonRejection>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let Json(cfg) = payload.map_err(|rejection| {
        api_error(StatusCode::BAD_REQUEST, format!("요청 본문이 올바르지 않습니다: {}", rejection.body_text()))
    })?;
    validate_start_config(&cfg, chrono::Local::now().date_naive())
        .map_err(|msg| api_error(StatusCode::BAD_REQUEST, msg))?;

    let env_node = std::env::var("LETSTRAIN_NODE").ok();
    let login_shell_node = node_from_login_shell();
    let common = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"];
    let node = resolve_node_path(env_node, login_shell_node, &common).ok_or_else(|| {
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "Node.js를 찾을 수 없습니다. Node.js 20 이상을 설치하세요.".to_string())
    })?;

    let env_worker = std::env::var("LETSTRAIN_WORKER").ok();
    let script = resolve_worker_script(&dev_root().join("worker").join("main.mjs"), env_worker).ok_or_else(|| {
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "자동화 워커 스크립트를 찾을 수 없습니다.".to_string())
    })?;

    let data_dir = data_dir();
    let diagnostics_dir = data_dir.join("diagnostics");
    let _ = std::fs::create_dir_all(&diagnostics_dir);
    let log_file = data_dir.join("logs").join(format!("app-{}.log", chrono::Local::now().format("%Y%m%d")));
    if let Some(parent) = log_file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    let mut inner = state.lock();
    if inner.snapshot.running {
        return Err(api_error(StatusCode::CONFLICT, "이미 작업이 진행 중입니다.".to_string()));
    }

    let need_spawn = match inner.worker.as_mut() {
        Some(handle) => matches!(handle.child.try_wait(), Ok(Some(_)) | Err(_)),
        None => true,
    };
    if need_spawn {
        inner.worker = None;
        inner.worker_gen += 1;
        let generation = inner.worker_gen;
        let handle = spawn_worker(state.clone(), &node, &script, generation)
            .map_err(|msg| api_error(StatusCode::INTERNAL_SERVER_ERROR, msg))?;
        inner.worker = Some(handle);
    }
    inner.log_file = Some(log_file.clone());
    inner.job_seq += 1;
    inner.snapshot.begin(&cfg);

    let start_msg = serde_json::json!({
        "type": "start",
        "config": cfg,
        "paths": { "diagnosticsDir": diagnostics_dir.to_string_lossy() }
    });
    let line = format!("{}\n", start_msg);
    let write_result = match inner.worker.as_mut() {
        Some(handle) => handle.stdin.write_all(line.as_bytes()).and_then(|_| handle.stdin.flush()),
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
        let _ = state.events.send(WorkerEvent::Error { code: "WORKER_EXITED".to_string(), message: message.clone() });
        let _ = state.events.send(WorkerEvent::State { state: "error".to_string(), detail: Some(message.clone()) });
        return Err(api_error(StatusCode::INTERNAL_SERVER_ERROR, message));
    }
    append_line(
        &log_file,
        &format!(
            "[app] start conditions={} interval={} maxMinutes={} dryRun={}",
            cfg.conditions.len(), cfg.interval_sec, cfg.max_minutes, cfg.dry_run
        ),
    );
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn stop_job(State(state): State<Arc<AppState>>) -> Json<serde_json::Value> {
    let mut inner = state.lock();
    if let Some(handle) = inner.worker.as_mut() {
        let _ = handle.stdin.write_all(b"{\"type\":\"stop\"}\n");
        let _ = handle.stdin.flush();
    }
    let should_watch = inner.snapshot.running;
    let seq = inner.job_seq;
    drop(inner);

    if should_watch {
        let state2 = state.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(5));
            let handle = {
                let mut inner = state2.lock();
                if inner.snapshot.running && inner.job_seq == seq {
                    inner.worker.take()
                } else {
                    None
                }
            };
            if let Some(handle) = handle {
                terminate_worker(handle, 2500);
                let message = "워커가 응답하지 않아 종료했습니다.";
                if fail_if_still_running(&state2, seq, message) {
                    let _ = state2.events.send(WorkerEvent::Error { code: "WORKER_EXITED".to_string(), message: message.to_string() });
                    let _ = state2.events.send(WorkerEvent::State { state: "error".to_string(), detail: Some(message.to_string()) });
                }
            }
        });
    }
    Json(serde_json::json!({ "ok": true }))
}

// 강제 종료 후에도 작업이 여전히 실행 중일 때만 오류로 마감한다.
// (그 사이 워커가 정상 stopped/error를 냈으면 그 상태를 덮어쓰지 않는다.)
fn fail_if_still_running(state: &AppState, seq: u64, message: &str) -> bool {
    let mut inner = state.lock();
    inner.worker = None;
    if inner.snapshot.running && inner.job_seq == seq {
        inner.snapshot.fail("WORKER_EXITED", message);
        true
    } else {
        false
    }
}

async fn events(
    State(state): State<Arc<AppState>>,
) -> Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>> {
    // 구독과 초기 스냅샷을 같은 잠금 안에서 처리해 이벤트 중복/누락을 막는다.
    let (rx, initial_snapshot) = {
        let inner = state.lock();
        let rx = state.events.subscribe();
        let snapshot = inner.snapshot.clone();
        (rx, snapshot)
    };
    let initial = stream::once(async move { Ok(Event::default().data(snapshot_payload(&initial_snapshot))) });
    let state_live = state.clone();
    let live = BroadcastStream::new(rx).filter_map(move |item| {
        let state_live = state_live.clone();
        async move {
            match item {
                Ok(ev) => match serde_json::to_string(&ev) {
                    Ok(data) => Some(Ok(Event::default().data(data))),
                    Err(_) => None,
                },
                Err(_lagged) => {
                    let snapshot = state_live.lock().snapshot.clone();
                    Some(Ok(Event::default().data(snapshot_payload(&snapshot))))
                }
            }
        }
    });
    Sse::new(initial.chain(live)).keep_alive(KeepAlive::default())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    fn app() -> Router {
        router(Arc::new(AppState::default()), dev_root().join("dist"))
    }

    fn post(uri: &str, body: &str) -> Request<Body> {
        Request::builder()
            .method("POST")
            .uri(uri)
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    }

    fn valid_json() -> String {
        serde_json::json!({
            "loginId": "hong@example.com", "password": "pw", "passengers": 1,
            "intervalSec": 10, "maxMinutes": 120, "dryRun": true,
            "conditions": [{ "id": "c1", "from": "서울", "to": "부산", "date": "2099-01-01",
                "timeFrom": "0900", "timeTo": "1800", "trainGroups": ["ktx"], "seatPref": "general_first" }]
        })
        .to_string()
    }

    #[tokio::test]
    async fn status_returns_idle_snapshot() {
        let res = app().oneshot(Request::builder().uri("/api/status").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        let text = String::from_utf8(body.to_vec()).unwrap();
        assert!(text.contains("\"state\":\"idle\""), "{text}");
    }

    #[tokio::test]
    async fn stations_include_seoul() {
        let res = app().oneshot(Request::builder().uri("/api/stations").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        let text = String::from_utf8(body.to_vec()).unwrap();
        assert!(text.contains("서울"));
    }

    #[tokio::test]
    async fn start_rejects_invalid_config_with_400() {
        let body = r#"{"loginId":"a","password":"b","passengers":1,"intervalSec":10,"maxMinutes":10,"conditions":[]}"#;
        let res = app().oneshot(post("/api/start", body)).await.unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn start_rejects_malformed_json_with_400_error_body() {
        let res = app().oneshot(post("/api/start", r#"{"loginId": 123}"#)).await.unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);
        let body = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        let text = String::from_utf8(body.to_vec()).unwrap();
        assert!(text.contains("\"error\""), "{text}");
    }

    #[tokio::test]
    async fn start_returns_409_while_running() {
        let state = Arc::new(AppState::default());
        {
            let mut inner = state.lock();
            inner.snapshot.apply(WorkerEvent::State { state: "running".into(), detail: None });
        }
        let app = router(state, dev_root().join("dist"));
        let res = app.oneshot(post("/api/start", &valid_json())).await.unwrap();
        assert_eq!(res.status(), StatusCode::CONFLICT);
    }

    #[tokio::test]
    async fn stop_is_idempotent_when_idle() {
        let res = app().oneshot(post("/api/stop", "")).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }

    #[test]
    fn watchdog_fail_only_when_still_running() {
        let state = AppState::default();
        {
            let mut inner = state.lock();
            inner.job_seq = 1;
            inner.snapshot.apply(WorkerEvent::State { state: "running".into(), detail: None });
        }
        assert!(fail_if_still_running(&state, 1, "워커가 응답하지 않아 종료했습니다."));
        assert_eq!(state.lock().snapshot.state, "error");
        assert_eq!(state.lock().snapshot.error.as_ref().unwrap().code, "WORKER_EXITED");

        let state2 = AppState::default();
        {
            let mut inner = state2.lock();
            inner.job_seq = 1;
            inner.snapshot.apply(WorkerEvent::State { state: "running".into(), detail: None });
            inner.snapshot.apply(WorkerEvent::State { state: "stopped".into(), detail: None });
        }
        assert!(!fail_if_still_running(&state2, 1, "워커가 응답하지 않아 종료했습니다."));
        assert_eq!(state2.lock().snapshot.state, "stopped");
        assert!(state2.lock().snapshot.error.is_none());
    }

    #[test]
    fn snapshot_payload_wraps_snapshot() {
        let payload = snapshot_payload(&Snapshot::idle());
        assert!(payload.starts_with("{\"type\":\"snapshot\",\"snapshot\":{"), "{payload}");
        assert!(payload.contains("\"state\":\"idle\""));
    }
}

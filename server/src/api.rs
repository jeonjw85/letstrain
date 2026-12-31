use std::convert::Infallible;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::Json;
use axum::routing::{delete, get, post};
use axum::Router;
use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use tokio_stream::wrappers::BroadcastStream;
use tower_http::services::{ServeDir, ServeFile};

use crate::config::{validate_start_config, StartConfig};
use crate::logging::append_line;
use crate::state::{AppState, JobSnapshot, ServerEvent};
use crate::worker::{
    node_from_login_shell, resolve_node_path, resolve_stations_path, resolve_worker_script,
    spawn_worker, terminate_worker,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Station {
    pub code: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Credentials {
    #[serde(default)]
    pub login_id: String,
    #[serde(default)]
    pub password: String,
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

fn job_log_file(job_id: &str) -> PathBuf {
    let dir = data_dir().join("logs");
    let _ = std::fs::create_dir_all(&dir);
    dir.join(format!("job-{job_id}-{}.log", chrono::Local::now().format("%Y%m%d")))
}

fn diagnostics_dir() -> PathBuf {
    let dir = data_dir().join("diagnostics");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn credentials_path_in(dir: &std::path::Path) -> PathBuf {
    dir.join("credentials.json")
}

fn load_credentials_from(dir: &std::path::Path) -> Vec<Credentials> {
    let Ok(raw) = std::fs::read_to_string(credentials_path_in(dir)) else {
        return Vec::new();
    };
    if let Ok(list) = serde_json::from_str::<Vec<Credentials>>(&raw) {
        return list;
    }
    if let Ok(one) = serde_json::from_str::<Credentials>(&raw) {
        if !one.login_id.is_empty() {
            return vec![one];
        }
    }
    Vec::new()
}

fn save_credentials_to(dir: &std::path::Path, list: &[Credentials]) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("저장 폴더를 만들지 못했습니다: {e}"))?;
    let path = credentials_path_in(dir);
    let data = serde_json::to_string(list).map_err(|e| e.to_string())?;
    std::fs::write(&path, data).map_err(|e| format!("저장하지 못했습니다: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn resolve_runtime() -> Result<(PathBuf, PathBuf), ApiError> {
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
    Ok((node, script))
}

pub fn snapshot_payload(jobs: &[JobSnapshot]) -> String {
    serde_json::to_string(&ServerEvent::Snapshot { jobs: jobs.to_vec() })
        .unwrap_or_else(|_| "{\"type\":\"snapshot\",\"jobs\":[]}".to_string())
}

pub fn router(state: Arc<AppState>, dist_dir: PathBuf) -> Router {
    let index = dist_dir.join("index.html");
    Router::new()
        .route("/api/stations", get(get_stations))
        .route("/api/status", get(get_status))
        .route("/api/jobs", post(create_job))
        .route("/api/jobs/{id}/start", post(start_job))
        .route("/api/jobs/{id}/stop", post(stop_job))
        .route("/api/jobs/{id}", delete(delete_job))
        .route("/api/credentials", get(get_credentials).put(save_credentials))
        .route("/api/credentials/{login_id}", delete(delete_credential))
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

async fn get_status(State(state): State<Arc<AppState>>) -> Json<serde_json::Value> {
    let jobs = state.lock().snapshots();
    Json(serde_json::json!({ "jobs": jobs }))
}

async fn get_credentials() -> Json<serde_json::Value> {
    let credentials = load_credentials_from(&data_dir());
    Json(serde_json::json!({ "credentials": credentials }))
}

async fn save_credentials(payload: Result<Json<Credentials>, JsonRejection>) -> Result<Json<serde_json::Value>, ApiError> {
    let Json(raw) = payload.map_err(|rejection| {
        api_error(StatusCode::BAD_REQUEST, format!("요청 본문이 올바르지 않습니다: {}", rejection.body_text()))
    })?;
    let creds = Credentials { login_id: raw.login_id.trim().to_string(), password: raw.password };
    if creds.login_id.is_empty() || creds.password.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "아이디와 비밀번호를 입력하세요.".to_string()));
    }
    let dir = data_dir();
    let mut list = load_credentials_from(&dir);
    match list.iter_mut().find(|item| item.login_id == creds.login_id) {
        Some(existing) => existing.password = creds.password.clone(),
        None => list.push(creds),
    }
    save_credentials_to(&dir, &list).map_err(|msg| api_error(StatusCode::INTERNAL_SERVER_ERROR, msg))?;
    Ok(Json(serde_json::json!({ "ok": true, "credentials": list })))
}

async fn delete_credential(Path(login_id): Path<String>) -> Result<Json<serde_json::Value>, ApiError> {
    let dir = data_dir();
    let mut list = load_credentials_from(&dir);
    list.retain(|item| item.login_id != login_id);
    save_credentials_to(&dir, &list).map_err(|msg| api_error(StatusCode::INTERNAL_SERVER_ERROR, msg))?;
    Ok(Json(serde_json::json!({ "ok": true, "credentials": list })))
}

async fn create_job(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<StartConfig>, JsonRejection>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let Json(cfg) = payload.map_err(|rejection| {
        api_error(StatusCode::BAD_REQUEST, format!("요청 본문이 올바르지 않습니다: {}", rejection.body_text()))
    })?;
    validate_start_config(&cfg, chrono::Local::now().date_naive())
        .map_err(|msg| api_error(StatusCode::BAD_REQUEST, msg))?;

    let mut st = state.lock();
    let snapshot = st
        .create_job(cfg)
        .map_err(|msg| api_error(StatusCode::BAD_REQUEST, msg))?;
    let _ = state.events.send(ServerEvent::Job { job: snapshot.clone() });
    Ok(Json(serde_json::json!({ "job": snapshot })))
}

async fn start_job(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Result<Json<serde_json::Value>, ApiError> {
    let (node, script) = resolve_runtime()?;
    let diagnostics = diagnostics_dir();

    let mut st = state.lock();
    let Some(job) = st.find_mut(&id) else {
        return Err(api_error(StatusCode::NOT_FOUND, "작업을 찾을 수 없습니다.".to_string()));
    };
    if job.snapshot.running {
        return Err(api_error(StatusCode::CONFLICT, "이 작업은 이미 실행 중입니다.".to_string()));
    }

    let need_spawn = match job.worker.as_mut() {
        Some(handle) => matches!(handle.child.try_wait(), Ok(Some(_)) | Err(_)),
        None => true,
    };
    if need_spawn {
        job.worker = None;
        job.worker_gen += 1;
        let generation = job.worker_gen;
        let log_file = job_log_file(&id);
        let handle = spawn_worker(state.clone(), id.clone(), log_file, &node, &script, generation)
            .map_err(|msg| api_error(StatusCode::INTERNAL_SERVER_ERROR, msg))?;
        job.worker = Some(handle);
    }

    let log_file = job_log_file(&id);
    job.log_file = Some(log_file.clone());
    job.job_seq += 1;
    job.snapshot.begin(&job.config);

    let start_msg = serde_json::json!({
        "type": "start",
        "config": &job.config,
        "paths": { "diagnosticsDir": diagnostics.to_string_lossy() }
    });
    let line = format!("{}\n", start_msg);
    let write_result = match job.worker.as_mut() {
        Some(handle) => handle.stdin.write_all(line.as_bytes()).and_then(|_| handle.stdin.flush()),
        None => Err(std::io::Error::new(std::io::ErrorKind::BrokenPipe, "worker missing")),
    };
    if let Err(err) = write_result {
        if let Some(mut handle) = job.worker.take() {
            let _ = handle.child.kill();
            let _ = handle.child.wait();
        }
        let message = format!("워커에 명령을 전달하지 못했습니다: {err}");
        job.snapshot.fail("WORKER_EXITED", &message);
        let _ = state.events.send(ServerEvent::Job { job: job.snapshot.clone() });
        return Err(api_error(StatusCode::INTERNAL_SERVER_ERROR, message));
    }

    append_line(
        &log_file,
        &format!(
            "[app:{id}] start conditions={} interval={} maxMinutes={} dryRun={}",
            job.config.conditions.len(), job.config.interval_sec, job.config.max_minutes, job.config.dry_run
        ),
    );
    let _ = state.events.send(ServerEvent::Job { job: job.snapshot.clone() });
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn stop_job(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Result<Json<serde_json::Value>, ApiError> {
    let mut st = state.lock();
    let Some(job) = st.find_mut(&id) else {
        return Err(api_error(StatusCode::NOT_FOUND, "작업을 찾을 수 없습니다.".to_string()));
    };
    if let Some(handle) = job.worker.as_mut() {
        let _ = handle.stdin.write_all(b"{\"type\":\"stop\"}\n");
        let _ = handle.stdin.flush();
    }
    let should_watch = job.snapshot.running;
    let seq = job.job_seq;
    let generation = job.worker_gen;
    drop(st);

    if should_watch {
        let state2 = state.clone();
        let id2 = id.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(5));
            let handle = {
                let mut st = state2.lock();
                match st.find_mut(&id2) {
                    Some(job) if job.snapshot.running && job.job_seq == seq && job.worker_gen == generation => job.worker.take(),
                    _ => None,
                }
            };
            let Some(handle) = handle else { return; };
            terminate_worker(handle, 2500);
            let snapshot = {
                let mut st = state2.lock();
                match st.find_mut(&id2) {
                    Some(job) if job.snapshot.running && job.job_seq == seq => {
                        job.worker = None;
                        job.snapshot.fail("WORKER_EXITED", "워커가 응답하지 않아 종료했습니다.");
                        Some(job.snapshot.clone())
                    }
                    _ => None,
                }
            };
            if let Some(snapshot) = snapshot {
                let _ = state2.events.send(ServerEvent::Job { job: snapshot });
            }
        });
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn delete_job(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Result<Json<serde_json::Value>, ApiError> {
    let removed = {
        let mut st = state.lock();
        let Some(job) = st.remove(&id) else {
            return Err(api_error(StatusCode::NOT_FOUND, "작업을 찾을 수 없습니다.".to_string()));
        };
        let _ = state.events.send(ServerEvent::JobRemoved { job_id: id.clone() });
        job
    };
    if let Some(handle) = removed.worker {
        std::thread::spawn(move || terminate_worker(handle, 2500));
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn events(
    State(state): State<Arc<AppState>>,
) -> Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>> {
    // 구독과 초기 스냅샷을 같은 잠금 안에서 처리해 이벤트 중복/누락을 막는다.
    let (rx, initial_jobs) = {
        let st = state.lock();
        let rx = state.events.subscribe();
        let jobs = st.snapshots();
        (rx, jobs)
    };
    let initial = stream::once(async move { Ok(Event::default().data(snapshot_payload(&initial_jobs))) });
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
                    let jobs = state_live.lock().snapshots();
                    Some(Ok(Event::default().data(snapshot_payload(&jobs))))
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

    fn post_json(uri: &str, body: &str) -> Request<Body> {
        Request::builder()
            .method("POST")
            .uri(uri)
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    }

    fn request(method: &str, uri: &str) -> Request<Body> {
        Request::builder().method(method).uri(uri).body(Body::empty()).unwrap()
    }

    async fn body_json(res: axum::response::Response) -> serde_json::Value {
        let body = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    fn valid_config() -> StartConfig {
        serde_json::from_str(&valid_json()).unwrap()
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
    async fn status_returns_empty_jobs_list() {
        let res = app().oneshot(request("GET", "/api/status")).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(body_json(res).await, serde_json::json!({ "jobs": [] }));
    }

    #[tokio::test]
    async fn stations_include_seoul() {
        let res = app().oneshot(request("GET", "/api/stations")).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        let text = String::from_utf8(body.to_vec()).unwrap();
        assert!(text.contains("서울"));
    }

    #[tokio::test]
    async fn create_job_adds_idle_job() {
        let app = app();
        let res = app.clone().oneshot(post_json("/api/jobs", &valid_json())).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let json = body_json(res).await;
        assert_eq!(json["job"]["id"], "j1");
        assert_eq!(json["job"]["state"], "idle");
        assert_eq!(json["job"]["configSummary"]["passengers"], 1);
        let status = app.oneshot(request("GET", "/api/status")).await.unwrap();
        let jobs = body_json(status).await["jobs"].as_array().unwrap().len();
        assert_eq!(jobs, 1);
    }

    #[tokio::test]
    async fn create_job_rejects_invalid_and_malformed() {
        let bad = r#"{"loginId":"a","password":"b","passengers":1,"intervalSec":10,"maxMinutes":10,"conditions":[]}"#;
        assert_eq!(app().oneshot(post_json("/api/jobs", bad)).await.unwrap().status(), StatusCode::BAD_REQUEST);
        let malformed = app().oneshot(post_json("/api/jobs", r#"{"loginId": 123}"#)).await.unwrap();
        assert_eq!(malformed.status(), StatusCode::BAD_REQUEST);
        assert!(body_json(malformed).await.get("error").is_some());
    }

    #[tokio::test]
    async fn create_job_limits_to_max() {
        let state = Arc::new(AppState::default());
        {
            let mut st = state.lock();
            for _ in 0..crate::state::MAX_JOBS {
                st.create_job(valid_config()).unwrap();
            }
        }
        let app2 = router(state, dev_root().join("dist"));
        let res = app2.oneshot(post_json("/api/jobs", &valid_json())).await.unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);
        let json = body_json(res).await;
        assert!(json["error"].as_str().unwrap().contains("최대"));
    }

    #[tokio::test]
    async fn missing_job_actions_return_404() {
        assert_eq!(app().oneshot(request("POST", "/api/jobs/j9/start")).await.unwrap().status(), StatusCode::NOT_FOUND);
        assert_eq!(app().oneshot(request("POST", "/api/jobs/j9/stop")).await.unwrap().status(), StatusCode::NOT_FOUND);
        assert_eq!(app().oneshot(request("DELETE", "/api/jobs/j9")).await.unwrap().status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn start_rejects_running_job_with_409() {
        let state = Arc::new(AppState::default());
        {
            let mut st = state.lock();
            let snap = st.create_job(valid_config()).unwrap();
            let job = st.find_mut(&snap.id).unwrap();
            job.snapshot.apply(crate::worker_event::WorkerEvent::State { state: "running".into(), detail: None });
        }
        let app2 = router(state, dev_root().join("dist"));
        let res = app2.oneshot(request("POST", "/api/jobs/j1/start")).await.unwrap();
        assert_eq!(res.status(), StatusCode::CONFLICT);
    }

    #[tokio::test]
    async fn delete_job_removes_it() {
        let state = Arc::new(AppState::default());
        {
            let mut st = state.lock();
            st.create_job(valid_config()).unwrap();
        }
        let app2 = router(state, dev_root().join("dist"));
        let res = app2.clone().oneshot(request("DELETE", "/api/jobs/j1")).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let status = app2.oneshot(request("GET", "/api/status")).await.unwrap();
        assert_eq!(body_json(status).await, serde_json::json!({ "jobs": [] }));
    }

    #[test]
    fn snapshot_payload_wraps_jobs() {
        assert_eq!(snapshot_payload(&[]), "{\"type\":\"snapshot\",\"jobs\":[]}");
    }

    fn put_json(uri: &str, body: &str) -> Request<Body> {
        Request::builder()
            .method("PUT")
            .uri(uri)
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    }

    #[tokio::test]
    async fn credentials_roundtrip_via_api() {
        let dir = std::env::temp_dir().join(format!("letstrain-cred-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::env::set_var("LETSTRAIN_DATA_DIR", &dir);
        let app = router(Arc::new(AppState::default()), dev_root().join("dist"));
        let res = app.clone().oneshot(put_json("/api/credentials", r#"{"loginId":" hong@example.com ","password":"secret"}"#)).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let res = app.clone().oneshot(put_json("/api/credentials", r#"{"loginId":"kim@example.com","password":"pw2"}"#)).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let res = app.clone().oneshot(put_json("/api/credentials", r#"{"loginId":"hong@example.com","password":"secret2"}"#)).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let res = app.clone().oneshot(request("GET", "/api/credentials")).await.unwrap();
        let json = body_json(res).await;
        let list = json["credentials"].as_array().unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0]["loginId"], "hong@example.com");
        assert_eq!(list[0]["password"], "secret2");
        assert_eq!(list[1]["loginId"], "kim@example.com");
        let res = app.clone().oneshot(request("DELETE", "/api/credentials/kim%40example.com")).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let json = body_json(res).await;
        assert_eq!(json["credentials"].as_array().unwrap().len(), 1);
        assert_eq!(json["credentials"][0]["loginId"], "hong@example.com");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.join("credentials.json")).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        let _ = std::fs::remove_dir_all(&dir);
        std::env::remove_var("LETSTRAIN_DATA_DIR");
    }

    #[tokio::test]
    async fn save_credentials_rejects_empty() {
        let put = Request::builder()
            .method("PUT")
            .uri("/api/credentials")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"loginId":" ","password":""}"#))
            .unwrap();
        let res = app().oneshot(put).await.unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    }
}

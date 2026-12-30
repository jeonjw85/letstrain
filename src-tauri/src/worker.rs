use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};

use tauri::{AppHandle, Emitter, Manager};

use crate::state::AppState;
use crate::worker_event::{parse_worker_line, WorkerEvent};

pub struct WorkerHandle {
    pub child: Child,
    pub stdin: ChildStdin,
}

pub fn resolve_node_path(env_override: Option<String>, login_shell: Option<String>, common: &[&str]) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(p) = env_override {
        candidates.push(PathBuf::from(p.trim()));
    }
    if let Some(p) = login_shell {
        candidates.push(PathBuf::from(p.trim()));
    }
    for c in common {
        candidates.push(PathBuf::from(c.trim()));
    }
    candidates
        .into_iter()
        .filter(|p| !p.as_os_str().is_empty())
        .find(|p| p.is_file())
}

pub fn resolve_worker_script(dev_worker: &Path, resource_dir: Option<&Path>, env_override: Option<String>) -> Option<PathBuf> {
    if let Some(p) = env_override {
        let path = PathBuf::from(p.trim());
        if path.is_file() {
            return Some(path);
        }
    }
    if let Some(dir) = resource_dir {
        let bundled = dir.join("worker-runtime").join("worker").join("main.mjs");
        if bundled.is_file() {
            return Some(bundled);
        }
    }
    if dev_worker.is_file() {
        Some(dev_worker.to_path_buf())
    } else {
        None
    }
}

// 디버그(개발) 빌드에서는 리소스로 복사된(스테일 가능성이 있는) 워커보다 저장소의 최신 워커를 우선 사용한다.
pub fn resolve_worker_script_for_build(
    is_debug: bool,
    dev_worker: &Path,
    resource_dir: Option<&Path>,
    env_override: Option<String>,
) -> Option<PathBuf> {
    if let Some(p) = env_override {
        let path = PathBuf::from(p.trim());
        if path.is_file() {
            return Some(path);
        }
    }
    if is_debug && dev_worker.is_file() {
        return Some(dev_worker.to_path_buf());
    }
    resolve_worker_script(dev_worker, resource_dir, None)
}

// 워커 프로세스에 stop을 보내고 stdin을 닫아 정상 종료를 기다린다. grace 안에 끝나지 않으면 강제 종료한다.
pub fn terminate_worker(mut handle: WorkerHandle, grace_ms: u64) {
    use std::io::Write;
    let _ = handle.stdin.write_all(b"{\"type\":\"stop\"}\n");
    let _ = handle.stdin.flush();
    drop(handle.stdin);
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(grace_ms);
    loop {
        match handle.child.try_wait() {
            Ok(Some(_)) => return,
            _ => {
                if std::time::Instant::now() >= deadline {
                    let _ = handle.child.kill();
                    let _ = handle.child.wait();
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        }
    }
}

pub fn resolve_stations_path(dev_data: &Path, resource_dir: Option<&Path>) -> Option<PathBuf> {
    if let Some(dir) = resource_dir {
        let bundled = dir.join("stations.json");
        if bundled.is_file() {
            return Some(bundled);
        }
    }
    if dev_data.is_file() {
        Some(dev_data.to_path_buf())
    } else {
        None
    }
}

pub fn node_from_login_shell() -> Option<String> {
    let output = Command::new("zsh")
        .args(["-lc", "command -v node"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let line = stdout.lines().rev().map(|l| l.trim()).find(|l| !l.is_empty())?;
    if line.is_empty() {
        None
    } else {
        Some(line.to_string())
    }
}

pub fn spawn_worker(app: AppHandle, node: &Path, script: &Path, worker_gen: u64) -> Result<WorkerHandle, String> {
    let mut child = Command::new(node)
        .arg(script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("워커 프로세스를 시작하지 못했습니다: {e}"))?;
    let stdin = child.stdin.take().ok_or_else(|| "워커 stdin을 열지 못했습니다.".to_string())?;
    let stdout = child.stdout.take().ok_or_else(|| "워커 stdout을 열지 못했습니다.".to_string())?;
    let stderr = child.stderr.take().ok_or_else(|| "워커 stderr를 열지 못했습니다.".to_string())?;

    // stdout: 프로토콜 이벤트 JSON lines
    let app_out = app.clone();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            match parse_worker_line(trimmed) {
                Ok(ev) => {
                    let state = app_out.state::<AppState>();
                    {
                        let mut inner = state.lock();
                        inner.snapshot.apply(ev.clone());
                        if let Some(log_file) = inner.log_file.clone() {
                            crate::logging::append_line(&log_file, &format!("[worker] {trimmed}"));
                        }
                    }
                    let _ = app_out.emit("worker-event", &ev);
                }
                Err(_) => {
                    let state = app_out.state::<AppState>();
                    let inner = state.lock();
                    if let Some(log_file) = inner.log_file.clone() {
                        crate::logging::append_line(&log_file, &format!("[worker:raw] {trimmed}"));
                    }
                }
            }
        }
        // EOF: 워커 프로세스 종료. 현재 살아 있는 워커가 이 워커일 때만 정리한다.
        let crash_event = {
            let state = app_out.state::<AppState>();
            let mut inner = state.lock();
            if inner.worker_gen == worker_gen {
                inner.worker = None;
                if inner.snapshot.running {
                    let ev = WorkerEvent::Error {
                        code: "WORKER_EXITED".to_string(),
                        message: "워커 프로세스가 예기치 않게 종료되었습니다.".to_string(),
                    };
                    inner.snapshot.apply(ev.clone());
                    inner.snapshot.apply(WorkerEvent::State {
                        state: "error".to_string(),
                        detail: Some("워커 프로세스가 종료되었습니다.".to_string()),
                    });
                    Some(ev)
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some(ev) = crash_event {
            let _ = app_out.emit("worker-event", &ev);
            let _ = app_out.emit(
                "worker-event",
                &WorkerEvent::State {
                    state: "error".to_string(),
                    detail: Some("워커 프로세스가 종료되었습니다.".to_string()),
                },
            );
        }
    });

    // stderr: 진단 로그
    let app_err = app.clone();
    std::thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines().map_while(Result::ok) {
            if line.trim().is_empty() {
                continue;
            }
            let state = app_err.state::<AppState>();
            let inner = state.lock();
            if let Some(log_file) = inner.log_file.clone() {
                crate::logging::append_line(&log_file, &format!("[worker:stderr] {line}"));
            }
        }
    });

    Ok(WorkerHandle { child, stdin })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_env_override() {
        let dir = std::env::temp_dir().join(format!("letstrain-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let env_node = dir.join("node-env");
        std::fs::write(&env_node, "").unwrap();
        let common_node = dir.join("node-common");
        std::fs::write(&common_node, "").unwrap();
        let common = common_node.to_str().unwrap().to_string();
        let got = resolve_node_path(Some(env_node.to_str().unwrap().into()), None, &[common.as_str()]);
        assert_eq!(got, Some(env_node));
        let got2 = resolve_node_path(None, None, &[common.as_str()]);
        assert_eq!(got2, Some(common_node));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolves_worker_script_precedence() {
        let dir = std::env::temp_dir().join(format!("letstrain-test-w-{}", std::process::id()));
        let dev = dir.join("dev-main.mjs");
        let res = dir.join("res");
        let bundled = res.join("worker-runtime/worker/main.mjs");
        std::fs::create_dir_all(bundled.parent().unwrap()).unwrap();
        std::fs::write(&dev, "").unwrap();
        std::fs::write(&bundled, "").unwrap();
        assert_eq!(resolve_worker_script(&dev, Some(&res), None), Some(bundled.clone()));
        assert_eq!(resolve_worker_script(&dev, None, None), Some(dev.clone()));
        let env_override = dir.join("override.mjs");
        std::fs::write(&env_override, "").unwrap();
        assert_eq!(
            resolve_worker_script(&dev, Some(&res), Some(env_override.to_str().unwrap().into())),
            Some(env_override)
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolves_stations_precedence() {
        let dir = std::env::temp_dir().join(format!("letstrain-test-s-{}", std::process::id()));
        let dev = dir.join("dev.json");
        let res = dir.join("res");
        let bundled = res.join("stations.json");
        std::fs::create_dir_all(&res).unwrap();
        std::fs::write(&dev, "[]").unwrap();
        std::fs::write(&bundled, "[]").unwrap();
        assert_eq!(resolve_stations_path(&dev, Some(&res)), Some(bundled));
        assert_eq!(resolve_stations_path(&dev, None), Some(dev));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn debug_build_prefers_dev_worker_over_bundled() {
        let dir = std::env::temp_dir().join(format!("letstrain-test-b-{}", std::process::id()));
        let dev = dir.join("dev-main.mjs");
        let res = dir.join("res");
        let bundled = res.join("worker-runtime/worker/main.mjs");
        std::fs::create_dir_all(bundled.parent().unwrap()).unwrap();
        std::fs::write(&dev, "").unwrap();
        std::fs::write(&bundled, "").unwrap();
        assert_eq!(resolve_worker_script_for_build(true, &dev, Some(&res), None), Some(dev.clone()));
        assert_eq!(resolve_worker_script_for_build(false, &dev, Some(&res), None), Some(bundled.clone()));
        let env_override = dir.join("override.mjs");
        std::fs::write(&env_override, "").unwrap();
        assert_eq!(
            resolve_worker_script_for_build(false, &dev, Some(&res), Some(env_override.to_str().unwrap().into())),
            Some(env_override)
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}

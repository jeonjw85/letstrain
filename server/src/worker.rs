use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Arc;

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

pub fn resolve_worker_script(dev_worker: &Path, env_override: Option<String>) -> Option<PathBuf> {
    if let Some(p) = env_override {
        let path = PathBuf::from(p.trim());
        if path.is_file() {
            return Some(path);
        }
    }
    if dev_worker.is_file() {
        Some(dev_worker.to_path_buf())
    } else {
        None
    }
}

pub fn resolve_stations_path(dev_data: &Path, env_override: Option<String>) -> Option<PathBuf> {
    if let Some(p) = env_override {
        let path = PathBuf::from(p.trim());
        if path.is_file() {
            return Some(path);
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

pub fn spawn_worker(state: Arc<AppState>, node: &Path, script: &Path, worker_gen: u64) -> Result<WorkerHandle, String> {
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

    let state_out = state.clone();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            match parse_worker_line(trimmed) {
                Ok(ev) => {
                    // 스냅샷 반영과 브로드캐스트를 같은 잠금 안에서 처리해 SSE 구독/스냅샷과의 순서를 보장한다.
                    let mut inner = state_out.lock();
                    if inner.worker_gen != worker_gen {
                        return;
                    }
                    inner.snapshot.apply(ev.clone());
                    if let Some(log_file) = inner.log_file.clone() {
                        crate::logging::append_line(&log_file, &format!("[worker] {trimmed}"));
                    }
                    let _ = state_out.events.send(ev);
                }
                Err(_) => {
                    let inner = state_out.lock();
                    if let Some(log_file) = inner.log_file.clone() {
                        crate::logging::append_line(&log_file, &format!("[worker:raw] {trimmed}"));
                    }
                }
            }
        }
        let crash = {
            let mut inner = state_out.lock();
            if inner.worker_gen == worker_gen {
                inner.worker = None;
                if inner.snapshot.running {
                    let ev = WorkerEvent::Error {
                        code: "WORKER_EXITED".to_string(),
                        message: "워커 프로세스가 예기치 않게 종료되었습니다.".to_string(),
                    };
                    let st = WorkerEvent::State {
                        state: "error".to_string(),
                        detail: Some("워커 프로세스가 종료되었습니다.".to_string()),
                    };
                    inner.snapshot.apply(ev.clone());
                    inner.snapshot.apply(st.clone());
                    Some((ev, st))
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some((ev, st)) = crash {
            let _ = state_out.events.send(ev);
            let _ = state_out.events.send(st);
        }
    });

    let state_err = state.clone();
    std::thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines().map_while(Result::ok) {
            if line.trim().is_empty() {
                continue;
            }
            let inner = state_err.lock();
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

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("letstrain-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn prefers_env_override() {
        let dir = temp_dir("node");
        let env_node = dir.join("node-env");
        std::fs::write(&env_node, "").unwrap();
        let common_node = dir.join("node-common");
        std::fs::write(&common_node, "").unwrap();
        let common = common_node.to_str().unwrap().to_string();
        assert_eq!(resolve_node_path(Some(env_node.to_str().unwrap().into()), None, &[common.as_str()]), Some(env_node));
        assert_eq!(resolve_node_path(None, None, &[common.as_str()]), Some(common_node));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolves_worker_script_env_then_dev() {
        let dir = temp_dir("worker");
        let dev = dir.join("dev-main.mjs");
        std::fs::write(&dev, "").unwrap();
        assert_eq!(resolve_worker_script(&dev, None), Some(dev.clone()));
        let env_override = dir.join("override.mjs");
        std::fs::write(&env_override, "").unwrap();
        assert_eq!(resolve_worker_script(&dev, Some(env_override.to_str().unwrap().into())), Some(env_override));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolves_stations_env_then_dev() {
        let dir = temp_dir("stations");
        let dev = dir.join("dev.json");
        std::fs::write(&dev, "[]").unwrap();
        assert_eq!(resolve_stations_path(&dev, None), Some(dev.clone()));
        let env_override = dir.join("override.json");
        std::fs::write(&env_override, "[]").unwrap();
        assert_eq!(resolve_stations_path(&dev, Some(env_override.to_str().unwrap().into())), Some(env_override));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;

use crate::config::StartConfig;
use crate::worker::WorkerHandle;
use crate::worker_event::WorkerEvent;

pub struct AppInner {
    pub snapshot: Snapshot,
    pub worker: Option<WorkerHandle>,
    pub log_file: Option<PathBuf>,
    pub job_seq: u64,
    pub worker_gen: u64,
}

pub struct AppState {
    pub inner: Mutex<AppInner>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(AppInner {
                snapshot: Snapshot::idle(),
                worker: None,
                log_file: None,
                job_seq: 0,
                worker_gen: 0,
            }),
        }
    }
}

impl AppState {
    pub fn lock(&self) -> MutexGuard<'_, AppInner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct LogEntry {
    pub time: String,
    pub level: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ErrorInfo {
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConfigSummary {
    pub from: String,
    pub to: String,
    pub date: String,
    pub time_from: String,
    pub time_to: String,
    pub train_groups: Vec<String>,
    pub seat_pref: String,
    pub passengers: u8,
    pub interval_sec: u32,
    pub max_minutes: u32,
    pub dry_run: bool,
}

impl From<&StartConfig> for ConfigSummary {
    fn from(c: &StartConfig) -> Self {
        Self {
            from: c.from.trim().to_string(),
            to: c.to.trim().to_string(),
            date: c.date.clone(),
            time_from: c.time_from.clone(),
            time_to: c.time_to.clone(),
            train_groups: c.train_groups.clone(),
            seat_pref: c.seat_pref.clone(),
            passengers: c.passengers,
            interval_sec: c.interval_sec,
            max_minutes: c.max_minutes,
            dry_run: c.dry_run,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub state: String,
    pub detail: Option<String>,
    pub running: bool,
    pub logs: Vec<LogEntry>,
    pub result: Option<serde_json::Value>,
    pub error: Option<ErrorInfo>,
    pub config_summary: Option<ConfigSummary>,
}

impl Default for Snapshot {
    fn default() -> Self {
        Self::idle()
    }
}

impl Snapshot {
    pub fn idle() -> Self {
        Self {
            state: "idle".into(),
            detail: None,
            running: false,
            logs: Vec::new(),
            result: None,
            error: None,
            config_summary: None,
        }
    }

    pub fn begin(&mut self, summary: ConfigSummary) {
        self.state = "launching".into();
        self.detail = None;
        self.running = true;
        self.logs.clear();
        self.result = None;
        self.error = None;
        self.config_summary = Some(summary);
    }

    pub fn apply(&mut self, ev: WorkerEvent) {
        match ev {
            WorkerEvent::State { state, detail } => {
                self.running = matches!(
                    state.as_str(),
                    "launching" | "logging_in" | "searching" | "polling" | "waiting_queue" | "reserving"
                );
                self.state = state;
                self.detail = detail;
            }
            WorkerEvent::Log { level, message } => {
                self.logs.push(LogEntry {
                    time: chrono::Local::now().format("%H:%M:%S").to_string(),
                    level,
                    message,
                });
                if self.logs.len() > 500 {
                    let overflow = self.logs.len() - 500;
                    self.logs.drain(0..overflow);
                }
            }
            WorkerEvent::Result { reservation } => {
                self.result = Some(reservation);
            }
            WorkerEvent::Error { code, message } => {
                self.error = Some(ErrorInfo { code, message });
            }
        }
    }

    pub fn finish_stopped(&mut self) {
        self.state = "stopped".into();
        self.running = false;
        self.detail = None;
    }

    pub fn fail(&mut self, code: &str, message: &str) {
        let ev = WorkerEvent::Error { code: code.to_string(), message: message.to_string() };
        let st = WorkerEvent::State { state: "error".to_string(), detail: Some(message.to_string()) };
        self.apply(ev);
        self.apply(st);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> StartConfig {
        StartConfig {
            login_id: "hong@example.com".into(), password: "secret-pw".into(),
            from: "서울".into(), to: "부산".into(), date: "2026-12-31".into(),
            time_from: "0900".into(), time_to: "1800".into(),
            train_groups: vec!["ktx".into()], seat_pref: "general_first".into(),
            passengers: 1, interval_sec: 10, max_minutes: 120, dry_run: false,
        }
    }

    #[test]
    fn begin_marks_running_and_clears() {
        let mut s = Snapshot::idle();
        s.logs.push(LogEntry { time: "t".into(), level: "info".into(), message: "old".into() });
        s.begin(ConfigSummary::from(&cfg()));
        assert!(s.running);
        assert_eq!(s.state, "launching");
        assert!(s.logs.is_empty());
        assert!(s.result.is_none());
        assert!(s.error.is_none());
    }

    #[test]
    fn busy_states_keep_running_true() {
        let mut s = Snapshot::idle();
        for st in ["launching", "logging_in", "searching", "polling", "waiting_queue", "reserving"] {
            s.apply(WorkerEvent::State { state: st.into(), detail: None });
            assert!(s.running, "state {st} should be running");
        }
    }

    #[test]
    fn terminal_states_stop_running() {
        let mut s = Snapshot::idle();
        s.apply(WorkerEvent::State { state: "searching".into(), detail: None });
        s.apply(WorkerEvent::State { state: "reserved".into(), detail: None });
        assert!(!s.running);
        s.apply(WorkerEvent::State { state: "error".into(), detail: Some("x".into()) });
        assert!(!s.running);
        assert_eq!(s.detail.as_deref(), Some("x"));
    }

    #[test]
    fn logs_are_capped_at_500() {
        let mut s = Snapshot::idle();
        for i in 0..510 {
            s.apply(WorkerEvent::Log { level: "info".into(), message: format!("m{i}") });
        }
        assert_eq!(s.logs.len(), 500);
        assert_eq!(s.logs.first().unwrap().message, "m10");
        assert_eq!(s.logs.last().unwrap().message, "m509");
    }

    #[test]
    fn result_and_error_are_recorded() {
        let mut s = Snapshot::idle();
        s.apply(WorkerEvent::Result { reservation: serde_json::json!({"reservationNo":"1234567890"}) });
        assert_eq!(s.result.as_ref().unwrap()["reservationNo"], "1234567890");
        s.apply(WorkerEvent::Error { code: "TIMEOUT".into(), message: "시간 초과".into() });
        assert_eq!(s.error.as_ref().unwrap().code, "TIMEOUT");
    }

    #[test]
    fn summary_never_contains_credentials() {
        let summary = ConfigSummary::from(&cfg());
        let json = serde_json::to_string(&summary).unwrap();
        assert!(!json.contains("password"));
        assert!(!json.contains("secret-pw"));
        assert!(!json.contains("loginId"));
        assert!(!json.contains("hong@example.com"));
        assert!(json.contains("\"from\":\"서울\""));
    }

    #[test]
    fn finish_stopped_sets_terminal_state() {
        let mut s = Snapshot::idle();
        s.begin(ConfigSummary::from(&cfg()));
        s.finish_stopped();
        assert_eq!(s.state, "stopped");
        assert!(!s.running);
    }

    #[test]
    fn fail_sets_error_and_stops_running() {
        let mut s = Snapshot::idle();
        s.begin(ConfigSummary::from(&cfg()));
        s.fail("WORKER_EXITED", "워커가 종료되었습니다");
        assert_eq!(s.state, "error");
        assert!(!s.running);
        assert_eq!(s.error.as_ref().unwrap().code, "WORKER_EXITED");
        assert_eq!(s.detail.as_deref(), Some("워커가 종료되었습니다"));
    }
}

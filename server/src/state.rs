use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;
use tokio::sync::broadcast;

use crate::config::{ConditionConfig, StartConfig};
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
    pub events: broadcast::Sender<WorkerEvent>,
}

impl Default for AppState {
    fn default() -> Self {
        let (events, _) = broadcast::channel(256);
        Self {
            inner: Mutex::new(AppInner {
                snapshot: Snapshot::idle(),
                worker: None,
                log_file: None,
                job_seq: 0,
                worker_gen: 0,
            }),
            events,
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
pub struct ConditionSummary {
    pub from: String,
    pub to: String,
    pub date: String,
    pub time_from: String,
    pub time_to: String,
    pub train_groups: Vec<String>,
    pub seat_pref: String,
}

impl From<&ConditionConfig> for ConditionSummary {
    fn from(c: &ConditionConfig) -> Self {
        Self {
            from: c.from.trim().to_string(),
            to: c.to.trim().to_string(),
            date: c.date.clone(),
            time_from: c.time_from.clone(),
            time_to: c.time_to.clone(),
            train_groups: c.train_groups.clone(),
            seat_pref: c.seat_pref.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConditionSnapshot {
    pub id: String,
    pub summary: ConditionSummary,
    pub state: String,
    pub detail: Option<String>,
    pub result: Option<serde_json::Value>,
    pub error: Option<ErrorInfo>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConfigSummary {
    pub passengers: u8,
    pub interval_sec: u32,
    pub max_minutes: u32,
    pub dry_run: bool,
    pub conditions: Vec<ConditionSummary>,
}

impl From<&StartConfig> for ConfigSummary {
    fn from(c: &StartConfig) -> Self {
        Self {
            passengers: c.passengers,
            interval_sec: c.interval_sec,
            max_minutes: c.max_minutes,
            dry_run: c.dry_run,
            conditions: c.conditions.iter().map(ConditionSummary::from).collect(),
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
    pub conditions: Vec<ConditionSnapshot>,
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
            conditions: Vec::new(),
            error: None,
            config_summary: None,
        }
    }

    pub fn begin(&mut self, cfg: &StartConfig) {
        self.state = "launching".into();
        self.detail = None;
        self.running = true;
        self.logs.clear();
        self.error = None;
        self.conditions = cfg
            .conditions
            .iter()
            .map(|cond| ConditionSnapshot {
                id: cond.id.trim().to_string(),
                summary: ConditionSummary::from(cond),
                state: "pending".into(),
                detail: None,
                result: None,
                error: None,
            })
            .collect();
        self.config_summary = Some(ConfigSummary::from(cfg));
    }

    pub fn apply(&mut self, ev: WorkerEvent) {
        match ev {
            WorkerEvent::State { state, detail } => {
                self.running = matches!(
                    state.as_str(),
                    "launching" | "logging_in" | "searching" | "waiting_queue" | "running"
                );
                self.state = state;
                self.detail = detail;
            }
            WorkerEvent::Condition { condition_id, state, detail } => {
                if let Some(cond) = self.conditions.iter_mut().find(|c| c.id == condition_id) {
                    if state == "error" {
                        let message = detail
                            .clone()
                            .unwrap_or_else(|| "조건 처리 중 오류가 발생했습니다.".to_string());
                        cond.error = Some(ErrorInfo { code: "CONDITION_ERROR".to_string(), message });
                    }
                    cond.state = state;
                    cond.detail = detail;
                }
            }
            WorkerEvent::Result { condition_id, reservation } => {
                if let Some(cond) = self.conditions.iter_mut().find(|c| c.id == condition_id) {
                    cond.result = Some(reservation);
                }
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
    use crate::config::ConditionConfig;

    fn cond(id: &str, to: &str) -> ConditionConfig {
        ConditionConfig {
            id: id.into(), from: "서울".into(), to: to.into(), date: "2026-12-31".into(),
            time_from: "0900".into(), time_to: "1800".into(),
            train_groups: vec!["ktx".into()], seat_pref: "general_first".into(),
        }
    }
    fn cfg() -> StartConfig {
        StartConfig {
            login_id: "hong@example.com".into(), password: "secret-pw".into(),
            passengers: 1, interval_sec: 10, max_minutes: 120, dry_run: false,
            conditions: vec![cond("c1", "부산"), cond("c2", "대전")],
        }
    }

    #[test]
    fn begin_initializes_conditions_pending() {
        let mut s = Snapshot::idle();
        s.logs.push(LogEntry { time: "t".into(), level: "info".into(), message: "old".into() });
        s.begin(&cfg());
        assert_eq!(s.state, "launching");
        assert!(s.running);
        assert!(s.logs.is_empty());
        assert!(s.result_none());
        assert!(s.error.is_none());
        let ids: Vec<_> = s.conditions.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, vec!["c1", "c2"]);
        assert!(s.conditions.iter().all(|c| c.state == "pending" && c.result.is_none() && c.error.is_none()));
        assert_eq!(s.conditions[1].summary.to, "대전");
        let summary = s.config_summary.as_ref().unwrap();
        assert_eq!(summary.conditions.len(), 2);
        assert_eq!(summary.passengers, 1);
    }

    #[test]
    fn summary_and_snapshot_never_contain_credentials() {
        let mut s = Snapshot::idle();
        s.begin(&cfg());
        let json = serde_json::to_string(&s.config_summary).unwrap();
        assert!(!json.contains("password"));
        assert!(!json.contains("secret-pw"));
        assert!(!json.contains("loginId"));
        assert!(!json.contains("hong@example.com"));
        assert!(json.contains("\"from\":\"서울\""));
        let full = serde_json::to_string(&s).unwrap();
        assert!(full.contains("\"configSummary\""));
        assert!(full.contains("\"conditions\""));
        assert!(!full.contains("secret-pw"));
    }

    #[test]
    fn condition_event_updates_only_matching_condition() {
        let mut s = Snapshot::idle();
        s.begin(&cfg());
        s.apply(WorkerEvent::Condition { condition_id: "c2".into(), state: "polling".into(), detail: Some("재조회".into()) });
        assert_eq!(s.conditions[0].state, "pending");
        assert_eq!(s.conditions[1].state, "polling");
        assert_eq!(s.conditions[1].detail.as_deref(), Some("재조회"));
        assert!(s.conditions[1].error.is_none());
        s.apply(WorkerEvent::Condition { condition_id: "c2".into(), state: "error".into(), detail: Some("boom".into()) });
        assert_eq!(s.conditions[1].state, "error");
        assert_eq!(s.conditions[1].error.as_ref().unwrap().message, "boom");
    }

    #[test]
    fn result_event_sets_only_matching_condition_result() {
        let mut s = Snapshot::idle();
        s.begin(&cfg());
        s.apply(WorkerEvent::Result { condition_id: "c1".into(), reservation: serde_json::json!({"reservationNo":"111"}) });
        assert_eq!(s.conditions[0].result.as_ref().unwrap()["reservationNo"], "111");
        assert!(s.conditions[1].result.is_none());
        s.apply(WorkerEvent::Result { condition_id: "c2".into(), reservation: serde_json::json!({"reservationNo":"222"}) });
        assert_eq!(s.conditions[0].result.as_ref().unwrap()["reservationNo"], "111");
        assert_eq!(s.conditions[1].result.as_ref().unwrap()["reservationNo"], "222");
    }

    #[test]
    fn running_states_set_running_true_others_false() {
        for st in ["launching", "logging_in", "searching", "waiting_queue", "running"] {
            let mut s = Snapshot::idle();
            s.apply(WorkerEvent::State { state: st.into(), detail: None });
            assert!(s.running, "state {st} should be running");
        }
        for st in ["completed", "stopped", "error"] {
            let mut s = Snapshot::idle();
            s.begin(&cfg());
            s.apply(WorkerEvent::State { state: st.into(), detail: None });
            assert!(!s.running, "state {st} should not be running");
            assert_eq!(s.state, st);
        }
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
    fn global_error_event_sets_error() {
        let mut s = Snapshot::idle();
        s.apply(WorkerEvent::Error { code: "TIMEOUT".into(), message: "시간 초과".into() });
        assert_eq!(s.error.as_ref().unwrap().code, "TIMEOUT");
    }

    #[test]
    fn fail_sets_error_and_stops_running() {
        let mut s = Snapshot::idle();
        s.begin(&cfg());
        s.fail("WORKER_EXITED", "워커가 종료되었습니다");
        assert_eq!(s.state, "error");
        assert!(!s.running);
        assert_eq!(s.error.as_ref().unwrap().code, "WORKER_EXITED");
        assert_eq!(s.detail.as_deref(), Some("워커가 종료되었습니다"));
    }

    #[test]
    fn finish_stopped_sets_terminal_state() {
        let mut s = Snapshot::idle();
        s.begin(&cfg());
        s.finish_stopped();
        assert_eq!(s.state, "stopped");
        assert!(!s.running);
    }
}

impl Snapshot {
    #[cfg(test)]
    fn result_none(&self) -> bool {
        self.conditions.iter().all(|c| c.result.is_none())
    }
}

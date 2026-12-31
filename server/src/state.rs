use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;
use tokio::sync::broadcast;

use crate::config::{ConditionConfig, StartConfig};
use crate::worker::WorkerHandle;
use crate::worker_event::WorkerEvent;

pub const MAX_JOBS: usize = 10;

pub struct Job {
    pub id: String,
    pub config: StartConfig,
    pub snapshot: JobSnapshot,
    pub worker: Option<WorkerHandle>,
    pub log_file: Option<PathBuf>,
    pub worker_gen: u64,
    pub job_seq: u64,
}

pub struct JobsState {
    pub jobs: Vec<Job>,
    pub next_seq: u64,
}

impl Default for JobsState {
    fn default() -> Self {
        Self { jobs: Vec::new(), next_seq: 0 }
    }
}

impl JobsState {
    pub fn create_job(&mut self, cfg: StartConfig) -> Result<JobSnapshot, String> {
        if self.jobs.len() >= MAX_JOBS {
            return Err(format!("작업은 최대 {MAX_JOBS}개까지 추가할 수 있습니다."));
        }
        self.next_seq += 1;
        let id = format!("j{}", self.next_seq);
        let mut snapshot = JobSnapshot::new_idle(&cfg);
        snapshot.id = id.clone();
        self.jobs.push(Job {
            id,
            config: cfg,
            snapshot: snapshot.clone(),
            worker: None,
            log_file: None,
            worker_gen: 0,
            job_seq: 0,
        });
        Ok(snapshot)
    }

    pub fn find(&self, id: &str) -> Option<&Job> {
        self.jobs.iter().find(|job| job.id == id)
    }

    pub fn find_mut(&mut self, id: &str) -> Option<&mut Job> {
        self.jobs.iter_mut().find(|job| job.id == id)
    }

    pub fn remove(&mut self, id: &str) -> Option<Job> {
        let index = self.jobs.iter().position(|job| job.id == id)?;
        Some(self.jobs.remove(index))
    }

    pub fn snapshots(&self) -> Vec<JobSnapshot> {
        self.jobs.iter().map(|job| job.snapshot.clone()).collect()
    }
}

pub struct AppState {
    pub inner: Mutex<JobsState>,
    pub events: broadcast::Sender<ServerEvent>,
}

impl Default for AppState {
    fn default() -> Self {
        let (events, _) = broadcast::channel(256);
        Self { inner: Mutex::new(JobsState::default()), events }
    }
}

impl AppState {
    pub fn lock(&self) -> MutexGuard<'_, JobsState> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }
}

// SSE로 나가는 메시지. 작업 스냅샷 전체를 보내 프론트가 그대로 그리게 한다.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum ServerEvent {
    Job { job: JobSnapshot },
    JobRemoved { job_id: String },
    Snapshot { jobs: Vec<JobSnapshot> },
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
pub struct JobSnapshot {
    pub id: String,
    pub state: String,
    pub detail: Option<String>,
    pub running: bool,
    pub logs: Vec<LogEntry>,
    pub conditions: Vec<ConditionSnapshot>,
    pub error: Option<ErrorInfo>,
    pub config_summary: Option<ConfigSummary>,
}

fn pending_conditions(cfg: &StartConfig) -> Vec<ConditionSnapshot> {
    cfg.conditions
        .iter()
        .map(|cond| ConditionSnapshot {
            id: cond.id.trim().to_string(),
            summary: ConditionSummary::from(cond),
            state: "pending".into(),
            detail: None,
            result: None,
            error: None,
        })
        .collect()
}

impl JobSnapshot {
    pub fn new_idle(cfg: &StartConfig) -> Self {
        Self {
            id: String::new(),
            state: "idle".into(),
            detail: None,
            running: false,
            logs: Vec::new(),
            conditions: pending_conditions(cfg),
            error: None,
            config_summary: Some(ConfigSummary::from(cfg)),
        }
    }

    pub fn begin(&mut self, cfg: &StartConfig) {
        self.state = "launching".into();
        self.detail = None;
        self.running = true;
        self.logs.clear();
        self.error = None;
        self.conditions = pending_conditions(cfg);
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
    fn jobs_state_creates_sequential_ids() {
        let mut st = JobsState::default();
        let j1 = st.create_job(cfg()).unwrap();
        let j2 = st.create_job(cfg()).unwrap();
        assert_eq!(j1.id, "j1");
        assert_eq!(j2.id, "j2");
        assert_eq!(st.jobs.len(), 2);
        assert_eq!(j1.state, "idle");
        assert!(!j1.running);
        assert_eq!(j1.conditions.len(), 2);
        assert!(j1.conditions.iter().all(|c| c.state == "pending"));
        assert!(j1.config_summary.is_some());
    }

    #[test]
    fn jobs_state_limits_total_jobs() {
        let mut st = JobsState::default();
        for _ in 0..MAX_JOBS {
            st.create_job(cfg()).unwrap();
        }
        let err = st.create_job(cfg()).unwrap_err();
        assert!(err.contains("최대"), "{err}");
        assert_eq!(st.jobs.len(), MAX_JOBS);
    }

    #[test]
    fn jobs_state_remove_and_find() {
        let mut st = JobsState::default();
        st.create_job(cfg()).unwrap();
        assert!(st.find("j1").is_some());
        assert!(st.find("j9").is_none());
        let removed = st.remove("j1").unwrap();
        assert_eq!(removed.id, "j1");
        assert!(st.find("j1").is_none());
        assert!(st.remove("j1").is_none());
        assert_eq!(st.create_job(cfg()).unwrap().id, "j2");
    }

    #[test]
    fn server_event_serialization_shapes() {
        let job = JobSnapshot::new_idle(&cfg());
        let s = serde_json::to_string(&ServerEvent::Job { job: job.clone() }).unwrap();
        assert!(s.starts_with("{\"type\":\"job\",\"job\":{"), "{s}");
        let s2 = serde_json::to_string(&ServerEvent::JobRemoved { job_id: "j1".into() }).unwrap();
        assert_eq!(s2, "{\"type\":\"job-removed\",\"jobId\":\"j1\"}");
        let s3 = serde_json::to_string(&ServerEvent::Snapshot { jobs: vec![job] }).unwrap();
        assert!(s3.starts_with("{\"type\":\"snapshot\",\"jobs\":["), "{s3}");
    }

    #[test]
    fn begin_initializes_conditions_pending() {
        let mut s = JobSnapshot::new_idle(&cfg());
        s.id = "j1".into();
        s.logs.push(LogEntry { time: "t".into(), level: "info".into(), message: "old".into() });
        s.begin(&cfg());
        assert_eq!(s.id, "j1");
        assert_eq!(s.state, "launching");
        assert!(s.running);
        assert!(s.logs.is_empty());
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
        let mut s = JobSnapshot::new_idle(&cfg());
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
        let mut s = JobSnapshot::new_idle(&cfg());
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
        let mut s = JobSnapshot::new_idle(&cfg());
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
            let mut s = JobSnapshot::new_idle(&cfg());
            s.apply(WorkerEvent::State { state: st.into(), detail: None });
            assert!(s.running, "state {st} should be running");
        }
        for st in ["completed", "stopped", "error"] {
            let mut s = JobSnapshot::new_idle(&cfg());
            s.begin(&cfg());
            s.apply(WorkerEvent::State { state: st.into(), detail: None });
            assert!(!s.running, "state {st} should not be running");
            assert_eq!(s.state, st);
        }
    }

    #[test]
    fn logs_are_capped_at_500() {
        let mut s = JobSnapshot::new_idle(&cfg());
        for i in 0..510 {
            s.apply(WorkerEvent::Log { level: "info".into(), message: format!("m{i}") });
        }
        assert_eq!(s.logs.len(), 500);
        assert_eq!(s.logs.first().unwrap().message, "m10");
        assert_eq!(s.logs.last().unwrap().message, "m509");
    }

    #[test]
    fn global_error_event_sets_error() {
        let mut s = JobSnapshot::new_idle(&cfg());
        s.apply(WorkerEvent::Error { code: "TIMEOUT".into(), message: "시간 초과".into() });
        assert_eq!(s.error.as_ref().unwrap().code, "TIMEOUT");
    }

    #[test]
    fn fail_sets_error_and_stops_running() {
        let mut s = JobSnapshot::new_idle(&cfg());
        s.begin(&cfg());
        s.fail("WORKER_EXITED", "워커가 종료되었습니다");
        assert_eq!(s.state, "error");
        assert!(!s.running);
        assert_eq!(s.error.as_ref().unwrap().code, "WORKER_EXITED");
        assert_eq!(s.detail.as_deref(), Some("워커가 종료되었습니다"));
    }

    #[test]
    fn finish_stopped_sets_terminal_state() {
        let mut s = JobSnapshot::new_idle(&cfg());
        s.begin(&cfg());
        s.finish_stopped();
        assert_eq!(s.state, "stopped");
        assert!(!s.running);
    }
}

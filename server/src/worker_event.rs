use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum WorkerEvent {
    State {
        state: String,
        #[serde(default)]
        detail: Option<String>,
    },
    Condition {
        condition_id: String,
        state: String,
        #[serde(default)]
        detail: Option<String>,
    },
    Log {
        level: String,
        message: String,
    },
    Result {
        condition_id: String,
        reservation: serde_json::Value,
    },
    Error {
        code: String,
        message: String,
    },
}

pub fn parse_worker_line(line: &str) -> Result<WorkerEvent, serde_json::Error> {
    serde_json::from_str(line)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_state_event() {
        let ev = parse_worker_line(r#"{"type":"state","state":"running","detail":"감시"}"#).unwrap();
        assert_eq!(ev, WorkerEvent::State { state: "running".into(), detail: Some("감시".into()) });
    }
    #[test]
    fn parses_condition_event() {
        let ev = parse_worker_line(r#"{"type":"condition","conditionId":"c1","state":"polling","detail":"재조회"}"#).unwrap();
        assert_eq!(ev, WorkerEvent::Condition { condition_id: "c1".into(), state: "polling".into(), detail: Some("재조회".into()) });
        let ev2 = parse_worker_line(r#"{"type":"condition","conditionId":"c2","state":"reserved"}"#).unwrap();
        assert_eq!(ev2, WorkerEvent::Condition { condition_id: "c2".into(), state: "reserved".into(), detail: None });
    }
    #[test]
    fn parses_log_event() {
        let ev = parse_worker_line(r#"{"type":"log","level":"info","message":"hi"}"#).unwrap();
        assert_eq!(ev, WorkerEvent::Log { level: "info".into(), message: "hi".into() });
    }
    #[test]
    fn parses_result_event_with_condition_id() {
        let ev = parse_worker_line(r#"{"type":"result","conditionId":"c1","reservation":{"trainNo":"101"}}"#).unwrap();
        assert_eq!(ev, WorkerEvent::Result { condition_id: "c1".into(), reservation: serde_json::json!({"trainNo": "101"}) });
    }
    #[test]
    fn parses_error_event() {
        let ev = parse_worker_line(r#"{"type":"error","code":"TIMEOUT","message":"m"}"#).unwrap();
        assert_eq!(ev, WorkerEvent::Error { code: "TIMEOUT".into(), message: "m".into() });
    }
    #[test]
    fn serializes_camel_case_condition_id() {
        let ev = WorkerEvent::Result { condition_id: "c1".into(), reservation: serde_json::json!({}) };
        let s = serde_json::to_string(&ev).unwrap();
        assert!(s.contains("\"type\":\"result\""), "{s}");
        assert!(s.contains("\"conditionId\":\"c1\""), "{s}");
    }
    #[test]
    fn rejects_unknown_type_or_missing_fields() {
        assert!(parse_worker_line(r#"{"type":"bogus"}"#).is_err());
        assert!(parse_worker_line(r#"{"type":"log","level":"info"}"#).is_err());
        assert!(parse_worker_line(r#"{"type":"condition","state":"polling"}"#).is_err());
        assert!(parse_worker_line("not json").is_err());
    }
}

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum WorkerEvent {
    State {
        state: String,
        #[serde(default)]
        detail: Option<String>,
    },
    Log {
        level: String,
        message: String,
    },
    Result {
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
        let ev = parse_worker_line(r#"{"type":"state","state":"polling","detail":"재조회"}"#).unwrap();
        assert_eq!(ev, WorkerEvent::State { state: "polling".into(), detail: Some("재조회".into()) });
    }
    #[test]
    fn parses_log_event() {
        let ev = parse_worker_line(r#"{"type":"log","level":"info","message":"hi"}"#).unwrap();
        assert_eq!(ev, WorkerEvent::Log { level: "info".into(), message: "hi".into() });
    }
    #[test]
    fn parses_result_event() {
        let ev = parse_worker_line(r#"{"type":"result","reservation":{"trainNo":"101"}}"#).unwrap();
        match ev {
            WorkerEvent::Result { reservation } => assert_eq!(reservation["trainNo"], "101"),
            _ => panic!("wrong variant"),
        }
    }
    #[test]
    fn parses_error_event() {
        let ev = parse_worker_line(r#"{"type":"error","code":"TIMEOUT","message":"m"}"#).unwrap();
        assert_eq!(ev, WorkerEvent::Error { code: "TIMEOUT".into(), message: "m".into() });
    }
    #[test]
    fn rejects_unknown_type_or_missing_fields() {
        assert!(parse_worker_line(r#"{"type":"bogus"}"#).is_err());
        assert!(parse_worker_line(r#"{"type":"log","level":"info"}"#).is_err());
        assert!(parse_worker_line("not json").is_err());
    }
}

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StartConfig {
    pub login_id: String,
    pub password: String,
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
    #[serde(default)]
    pub dry_run: bool,
}

const TRAIN_GROUPS: [&str; 4] = ["ktx", "itx_saemaeul", "mugunghwa", "itx_cheongchun"];
const SEAT_PREFS: [&str; 3] = ["general_first", "general_only", "special_only"];

fn valid_hhmm(value: &str, allow_2400: bool) -> bool {
    if value.len() != 4 || !value.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let hour: u32 = match value[0..2].parse() {
        Ok(v) => v,
        Err(_) => return false,
    };
    let minute: u32 = match value[2..4].parse() {
        Ok(v) => v,
        Err(_) => return false,
    };
    if minute > 59 {
        return false;
    }
    if hour == 24 {
        return allow_2400 && minute == 0;
    }
    hour <= 23
}

pub fn validate_start_config(cfg: &StartConfig, today: NaiveDate) -> Result<(), String> {
    let login_id = cfg.login_id.trim();
    let from = cfg.from.trim();
    let to = cfg.to.trim();
    if login_id.is_empty() {
        return Err("코레일 아이디를 입력하세요.".into());
    }
    if cfg.password.is_empty() {
        return Err("비밀번호를 입력하세요.".into());
    }
    if from.is_empty() || to.is_empty() {
        return Err("출발역과 도착역을 입력하세요.".into());
    }
    if from == to {
        return Err("출발역과 도착역이 같습니다.".into());
    }
    let date = NaiveDate::parse_from_str(&cfg.date, "%Y-%m-%d")
        .map_err(|_| "날짜가 올바르지 않습니다.".to_string())?;
    if date < today {
        return Err("날짜는 오늘 이후여야 합니다.".into());
    }
    if !valid_hhmm(&cfg.time_from, false) || !valid_hhmm(&cfg.time_to, true) {
        return Err("시간이 올바르지 않습니다.".into());
    }
    let from_min: u32 = cfg.time_from.parse().unwrap_or(0);
    let to_min: u32 = cfg.time_to.parse().unwrap_or(0);
    if from_min >= to_min {
        return Err("종료 시간은 시작 시간보다 늦어야 합니다.".into());
    }
    if cfg.train_groups.is_empty() {
        return Err("열차 종류를 하나 이상 선택하세요.".into());
    }
    for group in &cfg.train_groups {
        if !TRAIN_GROUPS.contains(&group.as_str()) {
            return Err(format!("알 수 없는 열차 종류입니다: {group}"));
        }
    }
    if !SEAT_PREFS.contains(&cfg.seat_pref.as_str()) {
        return Err("좌석 선호가 올바르지 않습니다.".into());
    }
    if !(1..=9).contains(&cfg.passengers) {
        return Err("인원은 1~9명이어야 합니다.".into());
    }
    if cfg.interval_sec < 5 {
        return Err("조회 간격은 5초 이상이어야 합니다.".into());
    }
    if cfg.max_minutes < 1 {
        return Err("최대 실행 시간은 1분 이상이어야 합니다.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    fn valid() -> StartConfig {
        StartConfig {
            login_id: "hong@example.com".into(), password: "pw".into(),
            from: "서울".into(), to: "부산".into(), date: "2026-12-31".into(),
            time_from: "0900".into(), time_to: "1800".into(),
            train_groups: vec!["ktx".into()], seat_pref: "general_first".into(),
            passengers: 1, interval_sec: 10, max_minutes: 120, dry_run: false,
        }
    }
    fn today() -> NaiveDate { NaiveDate::from_ymd_opt(2026, 12, 27).unwrap() }

    #[test] fn accepts_valid_config() { assert!(validate_start_config(&valid(), today()).is_ok()); }
    #[test] fn rejects_same_station() { let mut c = valid(); c.to = "서울".into(); assert!(validate_start_config(&c, today()).is_err()); }
    #[test] fn rejects_invalid_date() { let mut c = valid(); c.date = "2026-02-30".into(); assert!(validate_start_config(&c, today()).is_err()); }
    #[test] fn rejects_past_date() { let mut c = valid(); c.date = "2026-12-26".into(); assert!(validate_start_config(&c, today()).is_err()); }
    #[test] fn rejects_inverted_time_range() { let mut c = valid(); c.time_from = "1800".into(); c.time_to = "0900".into(); assert!(validate_start_config(&c, today()).is_err()); }
    #[test] fn rejects_bad_time() { let mut c = valid(); c.time_to = "2401".into(); assert!(validate_start_config(&c, today()).is_err()); }
    #[test] fn rejects_unknown_train_group() { let mut c = valid(); c.train_groups = vec!["srt".into()]; assert!(validate_start_config(&c, today()).is_err()); }
    #[test] fn rejects_empty_train_groups() { let mut c = valid(); c.train_groups.clear(); assert!(validate_start_config(&c, today()).is_err()); }
    #[test] fn rejects_bad_passengers() { for p in [0u8, 10] { let mut c = valid(); c.passengers = p; assert!(validate_start_config(&c, today()).is_err()); } }
    #[test] fn rejects_short_interval() { let mut c = valid(); c.interval_sec = 4; assert!(validate_start_config(&c, today()).is_err()); }
    #[test] fn rejects_zero_max_minutes() { let mut c = valid(); c.max_minutes = 0; assert!(validate_start_config(&c, today()).is_err()); }
    #[test] fn rejects_unknown_seat_pref() { let mut c = valid(); c.seat_pref = "any".into(); assert!(validate_start_config(&c, today()).is_err()); }
    #[test] fn rejects_empty_password() { let mut c = valid(); c.password = "".into(); assert!(validate_start_config(&c, today()).is_err()); }
}

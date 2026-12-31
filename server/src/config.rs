use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

pub const MAX_CONDITIONS: usize = 5;
const TRAIN_GROUPS: [&str; 4] = ["ktx", "itx_saemaeul", "mugunghwa", "itx_cheongchun"];
const SEAT_PREFS: [&str; 3] = ["general_first", "general_only", "special_only"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConditionConfig {
    pub id: String,
    pub from: String,
    pub to: String,
    pub date: String,
    pub time_from: String,
    pub time_to: String,
    pub train_groups: Vec<String>,
    pub seat_pref: String,
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StartConfig {
    pub login_id: String,
    pub password: String,
    pub passengers: u8,
    pub interval_sec: u32,
    pub max_minutes: u32,
    #[serde(default)]
    pub dry_run: bool,
    pub conditions: Vec<ConditionConfig>,
}

impl std::fmt::Debug for StartConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StartConfig")
            .field("login_id", &self.login_id)
            .field("password", &"<redacted>")
            .field("passengers", &self.passengers)
            .field("interval_sec", &self.interval_sec)
            .field("max_minutes", &self.max_minutes)
            .field("dry_run", &self.dry_run)
            .field("conditions", &self.conditions)
            .finish()
    }
}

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

fn validate_condition(cond: &ConditionConfig, today: NaiveDate) -> Result<(), String> {
    let id = cond.id.trim();
    let from = cond.from.trim();
    let to = cond.to.trim();
    if id.is_empty() {
        return Err("조건 id가 비어 있습니다.".into());
    }
    if id.chars().count() > 32 {
        return Err("조건 id는 32자 이하여야 합니다.".into());
    }
    if from.is_empty() || to.is_empty() {
        return Err("출발역과 도착역을 입력하세요.".into());
    }
    if from == to {
        return Err("출발역과 도착역이 같습니다.".into());
    }
    let date = NaiveDate::parse_from_str(cond.date.trim(), "%Y-%m-%d")
        .map_err(|_| "날짜가 올바르지 않습니다.".to_string())?;
    if date < today {
        return Err("날짜는 오늘 이후여야 합니다.".into());
    }
    let time_from = cond.time_from.trim();
    let time_to = cond.time_to.trim();
    let seat_pref = cond.seat_pref.trim();
    if !valid_hhmm(time_from, false) || !valid_hhmm(time_to, true) {
        return Err("시간이 올바르지 않습니다.".into());
    }
    let from_min: u32 = time_from.parse().unwrap_or(0);
    let to_min: u32 = time_to.parse().unwrap_or(0);
    if from_min >= to_min {
        return Err("종료 시간은 시작 시간보다 늦어야 합니다.".into());
    }
    if cond.train_groups.is_empty() {
        return Err("열차 종류를 하나 이상 선택하세요.".into());
    }
    for group in &cond.train_groups {
        if !TRAIN_GROUPS.contains(&group.as_str()) {
            return Err(format!("알 수 없는 열차 종류입니다: {group}"));
        }
    }
    if !SEAT_PREFS.contains(&seat_pref) {
        return Err("좌석 선호가 올바르지 않습니다.".into());
    }
    Ok(())
}

pub fn validate_start_config(cfg: &StartConfig, today: NaiveDate) -> Result<(), String> {
    if cfg.login_id.trim().is_empty() {
        return Err("코레일 아이디를 입력하세요.".into());
    }
    if cfg.password.is_empty() {
        return Err("비밀번호를 입력하세요.".into());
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
    if cfg.conditions.is_empty() {
        return Err("감시할 조건을 하나 이상 추가하세요.".into());
    }
    if cfg.conditions.len() > MAX_CONDITIONS {
        return Err(format!("조건은 최대 {MAX_CONDITIONS}개까지 설정할 수 있습니다."));
    }
    let mut ids = std::collections::HashSet::new();
    for (index, cond) in cfg.conditions.iter().enumerate() {
        let id = cond.id.trim();
        if !id.is_empty() && !ids.insert(id.to_string()) {
            return Err(format!("조건 {}: 조건 id가 중복되었습니다.", index + 1));
        }
        validate_condition(cond, today).map_err(|msg| format!("조건 {}: {msg}", index + 1))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    fn cond(id: &str) -> ConditionConfig {
        ConditionConfig {
            id: id.into(), from: "서울".into(), to: "부산".into(), date: "2026-12-31".into(),
            time_from: "0900".into(), time_to: "1800".into(),
            train_groups: vec!["ktx".into()], seat_pref: "general_first".into(),
        }
    }
    fn valid() -> StartConfig {
        StartConfig {
            login_id: "hong@example.com".into(), password: "secret-pw".into(),
            passengers: 1, interval_sec: 10, max_minutes: 120, dry_run: false,
            conditions: vec![cond("c1")],
        }
    }
    fn today() -> NaiveDate { NaiveDate::from_ymd_opt(2026, 12, 27).unwrap() }

    #[test] fn accepts_valid_config() { assert!(validate_start_config(&valid(), today()).is_ok()); }
    #[test] fn debug_redacts_password() {
        let s = format!("{:?}", valid());
        assert!(!s.contains("secret-pw"), "{s}");
        assert!(s.contains("<redacted>"), "{s}");
    }
    #[test] fn rejects_no_conditions() { let mut c = valid(); c.conditions.clear(); assert!(validate_start_config(&c, today()).is_err()); }
    #[test] fn rejects_too_many_conditions() {
        let mut c = valid();
        c.conditions = (0..=MAX_CONDITIONS).map(|i| cond(&format!("c{i}"))).collect();
        assert!(validate_start_config(&c, today()).is_err());
    }
    #[test] fn rejects_duplicate_condition_ids() { let mut c = valid(); c.conditions.push(cond("c1")); assert!(validate_start_config(&c, today()).is_err()); }
    #[test] fn rejects_blank_or_long_id() {
        for id in ["  ", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"] {
            let mut c = valid();
            c.conditions[0].id = id.into();
            assert!(validate_start_config(&c, today()).is_err());
        }
    }
    #[test] fn accepts_trimmed_times_and_seat_pref() {
        let mut c = valid();
        c.conditions[0].time_from = " 0900 ".into();
        c.conditions[0].time_to = " 1800 ".into();
        c.conditions[0].seat_pref = " general_first ".into();
        assert!(validate_start_config(&c, today()).is_ok());
    }
    #[test] fn counts_id_by_unicode_code_points() {
        let mut c = valid();
        c.conditions[0].id = "😀".repeat(17);
        assert!(validate_start_config(&c, today()).is_ok());
        c.conditions[0].id = "😀".repeat(33);
        assert!(validate_start_config(&c, today()).is_err());
    }
    #[test] fn rejects_condition_errors_with_index_prefix() {
        let mut c = valid();
        c.conditions[0].to = "서울".into();
        let err = validate_start_config(&c, today()).unwrap_err();
        assert!(err.starts_with("조건 1:"), "{err}");
    }
    #[test] fn rejects_condition_rule_violations() {
        let cases: Vec<Box<dyn Fn(&mut ConditionConfig)>> = vec![
            Box::new(|c| c.date = "2026-02-30".into()),
            Box::new(|c| c.date = "2026-12-26".into()),
            Box::new(|c| { c.time_from = "1800".into(); c.time_to = "0900".into(); }),
            Box::new(|c| c.time_to = "2401".into()),
            Box::new(|c| c.train_groups = vec!["srt".into()]),
            Box::new(|c| c.train_groups.clear()),
            Box::new(|c| c.seat_pref = "any".into()),
        ];
        for patch in cases {
            let mut c = valid();
            patch(&mut c.conditions[0]);
            assert!(validate_start_config(&c, today()).is_err());
        }
    }
    #[test] fn rejects_common_rule_violations() {
        let patches: Vec<Box<dyn Fn(&mut StartConfig)>> = vec![
            Box::new(|c| c.passengers = 0),
            Box::new(|c| c.passengers = 10),
            Box::new(|c| c.interval_sec = 4),
            Box::new(|c| c.max_minutes = 0),
            Box::new(|c| c.password = "".into()),
            Box::new(|c| c.login_id = " ".into()),
        ];
        for patch in patches {
            let mut c = valid();
            patch(&mut c);
            assert!(validate_start_config(&c, today()).is_err());
        }
    }
}

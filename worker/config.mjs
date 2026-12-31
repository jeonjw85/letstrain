import { ConfigError } from './errors.mjs';

export const TRAIN_GROUPS = [
  { id: 'ktx', label: 'KTX/KTX-산천' },
  { id: 'itx_saemaeul', label: '새마을호/ITX-새마을' },
  { id: 'mugunghwa', label: '무궁화호/누리로' },
  { id: 'itx_cheongchun', label: 'ITX-청춘' },
];
export const SEAT_PREFS = ['general_first', 'general_only', 'special_only'];
export const MIN_INTERVAL_SEC = 5;
export const MAX_CONDITIONS = 5;

const TRAIN_GROUP_IDS = new Set(TRAIN_GROUPS.map((g) => g.id));
const SEAT_PREF_SET = new Set(SEAT_PREFS);

export function isValidCalendarDate(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

function isValidTime(value, allow2400) {
  const m = /^(\d{2})(\d{2})$/.exec(value);
  if (!m) return false;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (minute > 59) return false;
  if (hour === 24) return allow2400 && minute === 0;
  return hour >= 0 && hour <= 23;
}

export function normalizeCondition(raw) {
  if (!raw || typeof raw !== 'object') throw new ConfigError('조건이 올바르지 않습니다.');
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const id = str(raw.id);
  const from = str(raw.from);
  const to = str(raw.to);
  const date = str(raw.date);
  const timeFrom = str(raw.timeFrom);
  const timeTo = str(raw.timeTo);
  const seatPref = str(raw.seatPref);

  if (!id) throw new ConfigError('조건 id가 비어 있습니다.');
  if ([...id].length > 32) throw new ConfigError('조건 id는 32자 이하여야 합니다.');
  if (!from || !to) throw new ConfigError('출발역과 도착역을 입력하세요.');
  if (from === to) throw new ConfigError('출발역과 도착역이 같습니다.');
  if (!isValidCalendarDate(date)) throw new ConfigError('날짜가 올바르지 않습니다.');
  if (!isValidTime(timeFrom, false) || !isValidTime(timeTo, true)) throw new ConfigError('시간이 올바르지 않습니다.');
  if (Number(timeFrom) >= Number(timeTo)) throw new ConfigError('종료 시간은 시작 시간보다 늦어야 합니다.');
  if (!Array.isArray(raw.trainGroups) || raw.trainGroups.length === 0) throw new ConfigError('열차 종류를 하나 이상 선택하세요.');
  for (const group of raw.trainGroups) {
    if (!TRAIN_GROUP_IDS.has(group)) throw new ConfigError(`알 수 없는 열차 종류입니다: ${group}`);
  }
  if (!SEAT_PREF_SET.has(seatPref)) throw new ConfigError('좌석 선호가 올바르지 않습니다.');

  return {
    id, from, to, date, timeFrom, timeTo,
    trainGroups: [...raw.trainGroups], seatPref,
  };
}

export function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object') throw new ConfigError('설정이 올바르지 않습니다.');
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const loginId = str(raw.loginId);
  const password = typeof raw.password === 'string' ? raw.password : '';

  if (!loginId) throw new ConfigError('코레일 아이디를 입력하세요.');
  if (!password) throw new ConfigError('비밀번호를 입력하세요.');
  if (!Number.isInteger(raw.passengers) || raw.passengers < 1 || raw.passengers > 9) throw new ConfigError('인원은 1~9명이어야 합니다.');
  if (!Number.isInteger(raw.intervalSec) || raw.intervalSec < MIN_INTERVAL_SEC) throw new ConfigError(`조회 간격은 ${MIN_INTERVAL_SEC}초 이상이어야 합니다.`);
  if (!Number.isInteger(raw.maxMinutes) || raw.maxMinutes < 1) throw new ConfigError('최대 실행 시간은 1분 이상이어야 합니다.');
  const dryRun = raw.dryRun === undefined ? false : raw.dryRun;
  if (typeof dryRun !== 'boolean') throw new ConfigError('조회만 테스트 값이 올바르지 않습니다.');

  if (!Array.isArray(raw.conditions) || raw.conditions.length === 0) {
    throw new ConfigError('감시할 조건을 하나 이상 추가하세요.');
  }
  if (raw.conditions.length > MAX_CONDITIONS) {
    throw new ConfigError(`조건은 최대 ${MAX_CONDITIONS}개까지 설정할 수 있습니다.`);
  }
  const conditions = raw.conditions.map((c, index) => {
    try {
      return normalizeCondition(c);
    } catch (err) {
      throw new ConfigError(`조건 ${index + 1}: ${err.message}`);
    }
  });
  const ids = new Set(conditions.map((c) => c.id));
  if (ids.size !== conditions.length) throw new ConfigError('조건 id가 중복되었습니다.');

  return {
    loginId, password,
    passengers: raw.passengers, intervalSec: raw.intervalSec, maxMinutes: raw.maxMinutes, dryRun,
    conditions,
  };
}

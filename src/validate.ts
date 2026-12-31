export type SeatPref = 'general_first' | 'general_only' | 'special_only';

export interface ConditionFormValues {
  id: string;
  from: string;
  to: string;
  date: string;
  timeFrom: string;
  timeTo: string;
  trainGroups: string[];
  seatPref: SeatPref;
}

export interface FormValues {
  loginId: string;
  password: string;
  passengers: string;
  intervalSec: string;
  maxMinutes: string;
  dryRun: boolean;
  conditions: ConditionFormValues[];
}

export interface ConditionConfig {
  id: string;
  from: string;
  to: string;
  date: string;
  timeFrom: string;
  timeTo: string;
  trainGroups: string[];
  seatPref: SeatPref;
}

export interface StartConfig {
  loginId: string;
  password: string;
  passengers: number;
  intervalSec: number;
  maxMinutes: number;
  dryRun: boolean;
  conditions: ConditionConfig[];
}

export type ValidationResult =
  | { ok: true; config: StartConfig }
  | { ok: false; errors: Record<string, string> };

export const MIN_INTERVAL_SEC = 5;
export const MAX_CONDITIONS = 5;

export const TRAIN_GROUP_OPTIONS: { id: string; label: string }[] = [
  { id: 'ktx', label: 'KTX/KTX-산천' },
  { id: 'itx_saemaeul', label: '새마을호/ITX-새마을' },
  { id: 'mugunghwa', label: '무궁화호/누리로' },
  { id: 'itx_cheongchun', label: 'ITX-청춘' },
];

export const SEAT_PREF_OPTIONS: { id: SeatPref; label: string }[] = [
  { id: 'general_first', label: '일반실 우선 (없으면 특실)' },
  { id: 'general_only', label: '일반실만' },
  { id: 'special_only', label: '특실만' },
];

export function toHHMM(input: string, allow2400 = true): string | null {
  const m = /^(\d{2}):?(\d{2})$/.exec(input.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (minute > 59) return null;
  if (hour === 24) return allow2400 && minute === 0 ? '2400' : null;
  if (hour > 23) return null;
  return `${m[1]}${m[2]}`;
}

function isValidCalendarDate(date: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

function validateCondition(
  v: ConditionFormValues,
  index: number,
  todayISO: string,
  errors: Record<string, string>,
): ConditionConfig | null {
  const prefix = `c${index}.`;
  const before = Object.keys(errors).length;
  const id = (v.id ?? '').trim();
  const from = v.from.trim();
  const to = v.to.trim();
  const date = v.date.trim();

  if (!from) errors[`${prefix}from`] = '출발역을 입력하세요.';
  if (!to) errors[`${prefix}to`] = '도착역을 입력하세요.';
  if (from && to && from === to) errors[`${prefix}to`] = '출발역과 도착역이 같습니다.';
  if (!isValidCalendarDate(date)) errors[`${prefix}date`] = '날짜가 올바르지 않습니다.';
  else if (date < todayISO) errors[`${prefix}date`] = '날짜는 오늘 이후여야 합니다.';

  const timeFrom = toHHMM(v.timeFrom, false);
  const timeTo = toHHMM(v.timeTo, true);
  if (!timeFrom) errors[`${prefix}timeFrom`] = '시작 시각을 HH:MM 형식으로 입력하세요. (24:00 불가)';
  if (!timeTo) errors[`${prefix}timeTo`] = '종료 시각을 HH:MM 형식으로 입력하세요.';
  if (timeFrom && timeTo && Number(timeFrom) >= Number(timeTo)) {
    errors[`${prefix}timeTo`] = '종료 시각은 시작 시각보다 늦어야 합니다.';
  }
  if (!Array.isArray(v.trainGroups) || v.trainGroups.length === 0) {
    errors[`${prefix}trainGroups`] = '열차 종류를 하나 이상 선택하세요.';
  }
  if (Object.keys(errors).length !== before) return null;
  return {
    id, from, to, date,
    timeFrom: timeFrom as string,
    timeTo: timeTo as string,
    trainGroups: [...v.trainGroups],
    seatPref: v.seatPref,
  };
}

export function validateForm(v: FormValues, todayISO: string): ValidationResult {
  const errors: Record<string, string> = {};
  const loginId = v.loginId.trim();
  const password = v.password;

  if (!loginId) errors.loginId = '코레일 아이디를 입력하세요.';
  if (!password) errors.password = '비밀번호를 입력하세요.';
  const passengers = Number(v.passengers);
  if (!Number.isInteger(passengers) || passengers < 1 || passengers > 9) {
    errors.passengers = '인원은 1~9명이어야 합니다.';
  }
  const intervalSec = Number(v.intervalSec);
  if (!Number.isInteger(intervalSec) || intervalSec < MIN_INTERVAL_SEC) {
    errors.intervalSec = `조회 간격은 ${MIN_INTERVAL_SEC}초 이상이어야 합니다.`;
  }
  const maxMinutes = Number(v.maxMinutes);
  if (!Number.isInteger(maxMinutes) || maxMinutes < 1) {
    errors.maxMinutes = '최대 실행 시간은 1분 이상이어야 합니다.';
  }

  const conditions: ConditionConfig[] = [];
  if (!Array.isArray(v.conditions) || v.conditions.length === 0) {
    errors.conditions = '감시할 조건을 하나 이상 추가하세요.';
  } else if (v.conditions.length > MAX_CONDITIONS) {
    errors.conditions = `조건은 최대 ${MAX_CONDITIONS}개까지 설정할 수 있습니다.`;
  } else {
    const ids = new Set<string>();
    v.conditions.forEach((cond, index) => {
      const id = (cond.id ?? '').trim();
      if (!id || [...id].length > 32) errors.conditions = '조건 id가 올바르지 않습니다.';
      else if (ids.has(id)) errors.conditions = '조건 id가 중복되었습니다.';
      ids.add(id);
      const built = validateCondition(cond, index, todayISO, errors);
      if (built) conditions.push(built);
    });
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    config: { loginId, password, passengers, intervalSec, maxMinutes, dryRun: Boolean(v.dryRun), conditions },
  };
}

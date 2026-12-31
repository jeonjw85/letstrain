export const STATUS_LABELS: Record<string, string> = {
  idle: '대기',
  launching: 'Chrome 실행 중',
  logging_in: '로그인 중',
  searching: '열차 조회 중',
  waiting_queue: '접속 대기 중',
  running: '감시 중',
  completed: '완료',
  stopped: '중지됨',
  error: '오류',
};

export const CONDITION_LABELS: Record<string, string> = {
  pending: '대기',
  searching: '조회 중',
  polling: '재조회 중',
  reserving: '예매 중',
  reserved: '예약 완료',
  completed: '조회 완료',
  timeout: '시간 초과',
  error: '오류',
  stopped: '중지됨',
};

export function statusLabel(state: string): string {
  return STATUS_LABELS[state] ?? state;
}

export function conditionStatusLabel(state: string): string {
  return CONDITION_LABELS[state] ?? state;
}

export function formatElapsed(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return minutes > 0 ? `${minutes}분 ${rest}초` : `${rest}초`;
}

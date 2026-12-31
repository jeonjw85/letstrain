export class AppError extends Error {
  constructor(code, message) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
  }
}

export class ConfigError extends AppError {
  constructor(message = '설정이 올바르지 않습니다.') { super('INVALID_CONFIG', message); }
}
export class LoginFailedError extends AppError {
  constructor(message = '아이디 또는 비밀번호가 일치하지 않습니다.') { super('LOGIN_FAILED', message); }
}
export class LoginCommError extends AppError {
  constructor(message = '로그인 중 통신 오류가 반복되었습니다.') { super('LOGIN_COMM_ERROR', message); }
}
export class AutoBlockedError extends AppError {
  constructor(message = '코레일이 자동화를 감지했습니다. 잠시 후 다시 시도하세요.') { super('ANTIBOT_BLOCKED', message); }
}
export class NetfunnelTimeoutError extends AppError {
  constructor(message = '접속 대기열이 제한 시간 내에 풀리지 않았습니다.') { super('NETFUNNEL_TIMEOUT', message); }
}
export class SeatSoldOutError extends AppError {
  constructor(message = '다른 사람이 먼저 예매했습니다.') { super('SEAT_TAKEN', message); }
}
export class UnexpectedStateError extends AppError {
  constructor(message = '예상치 못한 상태입니다.') { super('UNEXPECTED_STATE', message); }
}
export class TimeoutError extends AppError {
  constructor(message = '최대 실행 시간이 지났습니다.') { super('TIMEOUT', message); }
}
export class StoppedError extends AppError {
  constructor(message = '사용자가 중지했습니다.') { super('STOPPED', message); }
}
export class ChromeNotFoundError extends AppError {
  constructor(message = 'Google Chrome이 설치되어 있지 않은 것 같습니다.') { super('CHROME_NOT_FOUND', message); }
}
export class BrowserClosedError extends AppError {
  constructor(message = '브라우저 창이 닫혀서 중단되었습니다.') { super('BROWSER_CLOSED', message); }
}

const FATAL_CODES = new Set(['ANTIBOT_BLOCKED', 'NETFUNNEL_TIMEOUT', 'BROWSER_CLOSED', 'STOPPED', 'TIMEOUT']);

export function isFatalError(err) {
  return Boolean(err) && typeof err.code === 'string' && FATAL_CODES.has(err.code);
}

// 전역 치명 오류: 하나의 조건에서 발생하면 전체 작업(모든 조건)을 중지해야 하는 오류.
// (조건별로 처리되는 TIMEOUT, STOPPED, 조건 내부 UNEXPECTED_STATE 등은 제외)
export const GLOBAL_FATAL_CODES = new Set([
  'LOGIN_FAILED', 'LOGIN_COMM_ERROR', 'ANTIBOT_BLOCKED', 'NETFUNNEL_TIMEOUT',
  'BROWSER_CLOSED', 'CHROME_NOT_FOUND', 'WORKER_EXITED', 'INVALID_CONFIG',
]);

export function isGlobalFatal(err) {
  return Boolean(err) && typeof err.code === 'string' && GLOBAL_FATAL_CODES.has(err.code);
}

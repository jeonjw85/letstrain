import { describe, it, expect } from 'vitest';
import {
  SeatSoldOutError, ChromeNotFoundError, AutoBlockedError, isFatalError, isGlobalFatal,
  LoginFailedError, TimeoutError, StoppedError,
} from '../../worker/errors.mjs';

describe('errors', () => {
  it('오류 코드가 클래스마다 고정되어 있다', () => {
    expect(new SeatSoldOutError().code).toBe('SEAT_TAKEN');
    expect(new ChromeNotFoundError().code).toBe('CHROME_NOT_FOUND');
    expect(new AutoBlockedError().code).toBe('ANTIBOT_BLOCKED');
    expect(new LoginFailedError().code).toBe('LOGIN_FAILED');
  });
  it('치명 오류만 isFatalError가 true다', () => {
    expect(isFatalError(new AutoBlockedError())).toBe(true);
    expect(isFatalError(new SeatSoldOutError())).toBe(false);
    expect(isFatalError(new Error('x'))).toBe(false);
  });
  it('전역 치명 오류는 isGlobalFatal로 구분한다', () => {
    expect(isGlobalFatal(new AutoBlockedError())).toBe(true);
    expect(isGlobalFatal(new LoginFailedError())).toBe(true);
    expect(isGlobalFatal(new TimeoutError())).toBe(false);
    expect(isGlobalFatal(new StoppedError())).toBe(false);
    expect(isGlobalFatal(new SeatSoldOutError())).toBe(false);
  });
});

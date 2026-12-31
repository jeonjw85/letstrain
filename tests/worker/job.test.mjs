import { describe, it, expect } from 'vitest';
import { mapError, createWaitingTracker } from '../../worker/job.mjs';
import { AutoBlockedError, LoginFailedError, SeatSoldOutError, TimeoutError } from '../../worker/errors.mjs';

describe('mapError', () => {
  it.each([
    [new LoginFailedError(), 'LOGIN_FAILED'],
    [new AutoBlockedError(), 'ANTIBOT_BLOCKED'],
    [new SeatSoldOutError(), 'SEAT_TAKEN'],
    [new TimeoutError(), 'TIMEOUT'],
  ])('%s → %s', (err, code) => expect(mapError(err).code).toBe(code));
  it('브라우저가 닫힌 오류는 BROWSER_CLOSED', () => {
    const err = new Error('Target page, context or browser has been closed');
    expect(mapError(err).code).toBe('BROWSER_CLOSED');
    expect(mapError(err).message).toBe('브라우저 창이 닫혀서 중단되었습니다.');
  });
  it('알 수 없는 오류는 UNEXPECTED_STATE', () => {
    expect(mapError(new Error('boom'))).toEqual({ code: 'UNEXPECTED_STATE', message: 'boom' });
  });
});

describe('createWaitingTracker', () => {
  it('여러 키가 겹쳐 대기하면 모두 끝나야 한 번만 재개한다', () => {
    const events = [];
    const tracker = createWaitingTracker({
      onStart: () => events.push('start'),
      onIdle: () => events.push('idle'),
    });
    tracker.start('a');
    tracker.start('b');
    tracker.end('a');
    expect(events).toEqual(['start']);
    tracker.end('b');
    expect(events).toEqual(['start', 'idle']);
    tracker.start('a');
    expect(events).toEqual(['start', 'idle', 'start']);
  });
});

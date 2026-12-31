import { describe, it, expect } from 'vitest';
import { nextDelayMs, pollForSeat } from '../../worker/poll.mjs';
import { SeatSoldOutError, AutoBlockedError } from '../../worker/errors.mjs';

const base = {
  intervalSec: 10, maxMinutes: 1, stopSignal: { aborted: false },
  sleep: async () => {}, rng: () => 0.5, log: () => {},
};
const sel = { train: { trainNo: '101' }, seatClass: '일반석' };

describe('nextDelayMs', () => {
  it('최소 5초, rng=0.5면 기준값', () => {
    expect(nextDelayMs(10, () => 0.5)).toBe(10000);
    expect(nextDelayMs(5, () => 0)).toBe(5000); // 5 * 0.7 = 3.5s → 하한 5초
    expect(nextDelayMs(10, () => 0)).toBe(7000);
    expect(nextDelayMs(10, () => 1)).toBe(13000);
  });
});

describe('pollForSeat', () => {
  it('첫 조회에 좌석이 있으면 예약 결과를 반환한다', async () => {
    const res = await pollForSeat({ ...base, checkOnce: async () => sel, reserveOnce: async () => ({ reservationNo: '123' }) });
    expect(res.reservationNo).toBe('123');
  });
  it('좌석이 없다가 나오면 예약한다', async () => {
    let i = 0;
    const res = await pollForSeat({ ...base, checkOnce: async () => (++i < 3 ? null : sel), reserveOnce: async () => ({ reservationNo: '9' }) });
    expect(i).toBe(3);
    expect(res.reservationNo).toBe('9');
  });
  it('예약 시도 중 좌석을 놓치면(SEAT_TAKEN) 다시 폴링한다', async () => {
    let reserveCalls = 0;
    const res = await pollForSeat({
      ...base, checkOnce: async () => sel,
      reserveOnce: async () => {
        reserveCalls += 1;
        if (reserveCalls === 1) throw new SeatSoldOutError();
        return { reservationNo: '77' };
      },
    });
    expect(reserveCalls).toBe(2);
    expect(res.reservationNo).toBe('77');
  });
  it('차단 오류는 즉시 전파한다', async () => {
    let calls = 0;
    await expect(pollForSeat({ ...base, checkOnce: async () => { calls += 1; throw new AutoBlockedError(); }, reserveOnce: async () => ({}) }))
      .rejects.toMatchObject({ code: 'ANTIBOT_BLOCKED' });
    expect(calls).toBe(1);
  });
  it('예상 밖 오류 3회 연속이면 UNEXPECTED_STATE', async () => {
    let calls = 0;
    await expect(pollForSeat({ ...base, checkOnce: async () => { calls += 1; throw new Error('boom'); }, reserveOnce: async () => ({}) }))
      .rejects.toMatchObject({ code: 'UNEXPECTED_STATE' });
    expect(calls).toBe(3);
  });
  it('최대 실행 시간을 넘기면 TIMEOUT', async () => {
    let calls = 0;
    const now = () => (++calls === 1 ? 0 : 61 * 60_000);
    await expect(pollForSeat({ ...base, now, checkOnce: async () => null, reserveOnce: async () => ({}) }))
      .rejects.toMatchObject({ code: 'TIMEOUT' });
  });
  it('정지 신호가 켜지면 STOPPED', async () => {
    const stopSignal = { aborted: false };
    const sleep = async () => { stopSignal.aborted = true; };
    await expect(pollForSeat({ ...base, stopSignal, sleep, checkOnce: async () => null, reserveOnce: async () => ({}) }))
      .rejects.toMatchObject({ code: 'STOPPED' });
  });
  it('초기 선택이 있으면 checkOnce 없이 바로 예약한다', async () => {
    let checkCalls = 0;
    const res = await pollForSeat({
      ...base, initialSelection: sel,
      checkOnce: async () => { checkCalls += 1; return null; },
      reserveOnce: async () => ({ reservationNo: '11' }),
    });
    expect(checkCalls).toBe(0);
    expect(res.reservationNo).toBe('11');
  });
  it('초기 선택에서 좌석을 놓치면(SEAT_TAKEN) 조회를 계속한다', async () => {
    let reserveCalls = 0;
    let checkCalls = 0;
    const res = await pollForSeat({
      ...base, initialSelection: sel,
      checkOnce: async () => { checkCalls += 1; return sel; },
      reserveOnce: async () => {
        reserveCalls += 1;
        if (reserveCalls === 1) throw new SeatSoldOutError();
        return { reservationNo: '55' };
      },
    });
    expect(checkCalls).toBe(1);
    expect(reserveCalls).toBe(2);
    expect(res.reservationNo).toBe('55');
  });
  it('예매 단계 예상 밖 오류가 3회 연속이면 UNEXPECTED_STATE', async () => {
    let reserveCalls = 0;
    await expect(pollForSeat({
      ...base,
      checkOnce: async () => sel,
      reserveOnce: async () => { reserveCalls += 1; throw new Error('reserve boom'); },
    })).rejects.toMatchObject({ code: 'UNEXPECTED_STATE' });
    expect(reserveCalls).toBe(3);
  });
  it('deadline(절대 시각)이 maxMinutes보다 우선한다', async () => {
    let t = 1_000_000;
    let calls = 0;
    await expect(pollForSeat({
      ...base, maxMinutes: 120, deadline: t + 10_000,
      now: () => t, sleep: async (ms) => { t += ms; },
      checkOnce: async () => { calls += 1; return null; },
      reserveOnce: async () => ({}),
    })).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(calls).toBe(2);
  });
});

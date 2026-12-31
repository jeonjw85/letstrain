import { describe, it, expect } from 'vitest';
import { runConditionGroup } from '../../worker/conditions.mjs';
import { TimeoutError, UnexpectedStateError, AutoBlockedError, StoppedError } from '../../worker/errors.mjs';

const conds = [{ id: 'c1' }, { id: 'c2' }];
const collect = () => { const events = []; return { events, emit: (e) => events.push(e) }; };

describe('runConditionGroup', () => {
  it('모든 조건이 예약되면 result 2건과 completed, reservedCount 2를 반환한다', async () => {
    const { events, emit } = collect();
    const res = await runConditionGroup({
      conditions: conds,
      runCondition: async (c) => ({ reservationNo: c.id === 'c1' ? '111' : '222' }),
      emit,
      stopSignal: { aborted: false },
    });
    expect(res).toEqual({ outcome: 'completed', fatal: null, reservedCount: 2 });
    expect(events.filter((e) => e.type === 'result').map((e) => [e.conditionId, e.reservation.reservationNo]).sort())
      .toEqual([['c1', '111'], ['c2', '222']]);
    expect(events.filter((e) => e.type === 'condition' && e.state === 'reserved').map((e) => e.conditionId).sort())
      .toEqual(['c1', 'c2']);
  });

  it('한 조건의 예상 밖 오류는 그 조건만 error로 하고 나머지는 계속한다', async () => {
    const { events, emit } = collect();
    const res = await runConditionGroup({
      conditions: conds,
      runCondition: async (c) => {
        if (c.id === 'c1') throw new UnexpectedStateError('boom');
        return { reservationNo: '222' };
      },
      emit,
      stopSignal: { aborted: false },
    });
    expect(res).toEqual({ outcome: 'completed', fatal: null, reservedCount: 1 });
    expect(events).toContainEqual({ type: 'condition', conditionId: 'c1', state: 'error', detail: 'boom' });
    expect(events).toContainEqual({ type: 'result', conditionId: 'c2', reservation: { reservationNo: '222' } });
  });

  it('한 조건의 시간 초과는 timeout으로 하고 나머지는 계속한다', async () => {
    const { events, emit } = collect();
    const res = await runConditionGroup({
      conditions: conds,
      runCondition: async (c) => {
        if (c.id === 'c1') throw new TimeoutError();
        return { reservationNo: '222' };
      },
      emit,
      stopSignal: { aborted: false },
    });
    expect(res).toEqual({ outcome: 'completed', fatal: null, reservedCount: 1 });
    expect(events.some((e) => e.type === 'condition' && e.conditionId === 'c1' && e.state === 'timeout')).toBe(true);
  });

  it('전역 치명 오류가 나면 다른 조건을 abort시키고 error를 반환한다', async () => {
    const { events, emit } = collect();
    const res = await runConditionGroup({
      conditions: conds,
      runCondition: (c, { signal }) => {
        if (c.id === 'c1') return Promise.reject(new AutoBlockedError());
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new StoppedError())));
      },
      emit,
      stopSignal: { aborted: false },
    });
    expect(res.outcome).toBe('error');
    expect(res.fatal?.code).toBe('ANTIBOT_BLOCKED');
    expect(res.reservedCount).toBe(0);
    expect(events).toContainEqual({ type: 'condition', conditionId: 'c2', state: 'stopped' });
    expect(events.some((e) => e.type === 'condition' && e.conditionId === 'c1' && e.state === 'error')).toBe(true);
    expect(events.filter((e) => e.type === 'condition' && e.conditionId === 'c1').every((e) => ['error', 'stopped'].includes(e.state))).toBe(true);
  });

  it('예약 성공 후 다른 조건이 치명 오류를 내도 예약 결과는 유지된다', async () => {
    const { events, emit } = collect();
    const res = await runConditionGroup({
      conditions: conds,
      runCondition: async (c) => {
        if (c.id === 'c1') return { reservationNo: '111' };
        await new Promise((r) => setTimeout(r, 20));
        throw new AutoBlockedError();
      },
      emit,
      stopSignal: { aborted: false },
    });
    expect(res).toMatchObject({ outcome: 'error', reservedCount: 1 });
    expect(res.fatal?.code).toBe('ANTIBOT_BLOCKED');
    expect(events).toContainEqual({ type: 'result', conditionId: 'c1', reservation: { reservationNo: '111' } });
    expect(events.some((e) => e.type === 'condition' && e.conditionId === 'c2' && e.state === 'error')).toBe(true);
  });

  it('모든 조건이 시간 초과면 completed, reservedCount 0', async () => {
    const { emit } = collect();
    const res = await runConditionGroup({
      conditions: conds,
      runCondition: async () => { throw new TimeoutError(); },
      emit,
      stopSignal: { aborted: false },
    });
    expect(res).toEqual({ outcome: 'completed', fatal: null, reservedCount: 0 });
  });

  it('사용자 정지 시 실행 중 조건을 stopped 처리하고 stopped를 반환한다', async () => {
    const { events, emit } = collect();
    const controller = new AbortController();
    const promise = runConditionGroup({
      conditions: conds,
      runCondition: (_c, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new StoppedError()))),
      emit,
      stopSignal: controller.signal,
    });
    setTimeout(() => controller.abort(), 10);
    const res = await promise;
    expect(res).toEqual({ outcome: 'stopped', fatal: null, reservedCount: 0 });
    expect(events.filter((e) => e.type === 'condition' && e.state === 'stopped').map((e) => e.conditionId).sort())
      .toEqual(['c1', 'c2']);
  });

  it('정지 신호가 이미 켜져 있으면 실행기를 호출하지 않고 모두 stopped', async () => {
    const { events, emit } = collect();
    let calls = 0;
    const res = await runConditionGroup({
      conditions: conds,
      runCondition: async () => { calls += 1; return {}; },
      emit,
      stopSignal: { aborted: true },
    });
    expect(calls).toBe(0);
    expect(res).toEqual({ outcome: 'stopped', fatal: null, reservedCount: 0 });
    expect(events.filter((e) => e.type === 'condition' && e.state === 'stopped')).toHaveLength(2);
  });
});

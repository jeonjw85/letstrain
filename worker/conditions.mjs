import { eventCondition, eventResult } from './protocol.mjs';
import { isGlobalFatal } from './errors.mjs';

// 조건 그룹 오케스트레이터.
// runCondition(condition, { signal })이 예약 결과(reservation)를 반환하면 result/reserved 이벤트를 내보내고,
// 조건별 오류(timeout/error)는 그 조건만 종료하며, 전역 치명 오류는 나머지 조건을 abort시킨다.
export async function runConditionGroup({ conditions, runCondition, emit, log = () => {}, stopSignal }) {
  if (stopSignal?.aborted) {
    for (const cond of conditions) emit(eventCondition(cond.id, 'stopped'));
    return { outcome: 'stopped', fatal: null, reservedCount: 0 };
  }

  const controllers = new Map();
  for (const cond of conditions) controllers.set(cond.id, new AbortController());
  const abortAll = () => {
    for (const controller of controllers.values()) controller.abort();
  };
  const onStop = () => abortAll();
  stopSignal?.addEventListener?.('abort', onStop);

  let fatal = null;
  let reservedCount = 0;

  try {
    const tasks = conditions.map(async (cond) => {
      const controller = controllers.get(cond.id);
      try {
        const reservation = await runCondition(cond, { signal: controller.signal });
        reservedCount += 1;
        emit(eventResult(cond.id, reservation));
        emit(eventCondition(cond.id, 'reserved'));
      } catch (err) {
        if (err?.code === 'STOPPED') {
          emit(eventCondition(cond.id, 'stopped'));
          return;
        }
        if (isGlobalFatal(err)) {
          if (!fatal) {
            fatal = err;
            emit(eventCondition(cond.id, 'error', err?.message || String(err)));
            abortAll();
          } else {
            emit(eventCondition(cond.id, 'stopped'));
          }
          return;
        }
        if (err?.code === 'TIMEOUT') {
          emit(eventCondition(cond.id, 'timeout', err.message));
          return;
        }
        emit(eventCondition(cond.id, 'error', err?.message || String(err)));
        log('warn', `조건 처리 오류: ${err?.message || String(err)}`);
      }
    });
    await Promise.all(tasks);
  } finally {
    stopSignal?.removeEventListener?.('abort', onStop);
  }

  const outcome = fatal ? 'error' : (stopSignal?.aborted ? 'stopped' : 'completed');
  return { outcome, fatal, reservedCount };
}

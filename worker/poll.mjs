import { SeatSoldOutError, UnexpectedStateError, TimeoutError, StoppedError, isFatalError } from './errors.mjs';

export function nextDelayMs(intervalSec, rng = Math.random) {
  const base = intervalSec * 1000;
  return Math.max(5000, Math.round(base * (1 + (rng() * 0.6 - 0.3))));
}

export async function sleepCancellable(ms, stopSignal) {
  const end = Date.now() + Math.max(0, ms);
  while (Date.now() < end) {
    if (stopSignal?.aborted) return;
    await new Promise((resolve) => setTimeout(resolve, Math.min(50, Math.max(1, end - Date.now()))));
  }
}

// initialSelection: 첫 조회에서 이미 찾은 좌석(있으면 checkOnce 없이 바로 예매 시도).
// 예매 시도에서 좌석을 놓치면(SeatSoldOutError) 예외로 끝내지 않고 폴링을 계속한다.
export async function pollForSeat({
  checkOnce, reserveOnce, intervalSec, maxMinutes, stopSignal,
  sleep = sleepCancellable, now = Date.now, rng = Math.random, log = () => {},
  initialSelection = null, deadline: deadlineOpt = null,
}) {
  const start = now();
  const deadline = deadlineOpt ?? (start + maxMinutes * 60_000);
  let consecutiveErrors = 0;
  let pending = initialSelection;

  for (;;) {
    if (stopSignal?.aborted) throw new StoppedError();
    let selection = pending;
    pending = null;
    let hadError = false;

    if (!selection) {
      try {
        selection = await checkOnce();
      } catch (err) {
        if (isFatalError(err)) throw err;
        consecutiveErrors += 1;
        if (consecutiveErrors >= 3) throw new UnexpectedStateError(`연속 오류 3회: ${err?.message || err}`);
        log('warn', `조회 오류(${consecutiveErrors}/3): ${err?.message || err}`);
        hadError = true;
      }
    }

    if (selection) {
      try {
        return await reserveOnce(selection);
      } catch (err) {
        if (err instanceof SeatSoldOutError) {
          log('info', '좌석을 놓쳤습니다 — 다시 조회를 계속합니다.');
        } else if (isFatalError(err)) {
          throw err;
        } else {
          consecutiveErrors += 1;
          if (consecutiveErrors >= 3) throw new UnexpectedStateError(`연속 오류 3회: ${err?.message || err}`);
          log('warn', `예매 오류(${consecutiveErrors}/3): ${err?.message || err}`);
          hadError = true;
        }
      }
    }

    if (!hadError) consecutiveErrors = 0;
    const remaining = deadline - now();
    if (remaining <= 0) throw new TimeoutError();
    await sleep(Math.min(nextDelayMs(intervalSec, rng), remaining), stopSignal);
  }
}

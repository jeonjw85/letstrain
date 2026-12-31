import fs from 'node:fs';
import path from 'node:path';
import { eventState, eventCondition, eventLog, eventResult, eventError } from './protocol.mjs';
import { StoppedError, BrowserClosedError, isGlobalFatal } from './errors.mjs';
import { launchChrome, closeStartPopups, waitForNetfunnel } from './browser.mjs';
import { login } from './login.mjs';
import { searchTrains, extractTrains, waitForSearchOutcome } from './search.mjs';
import { selectTrain } from './parse.mjs';
import { pollForSeat } from './poll.mjs';
import { reserveSeat } from './reserve.mjs';
import { runConditionGroup } from './conditions.mjs';

const KNOWN_CODES = new Set([
  'INVALID_CONFIG', 'LOGIN_FAILED', 'LOGIN_COMM_ERROR', 'ANTIBOT_BLOCKED', 'NETFUNNEL_TIMEOUT',
  'SEAT_TAKEN', 'UNEXPECTED_STATE', 'TIMEOUT', 'STOPPED', 'CHROME_NOT_FOUND', 'BROWSER_CLOSED',
]);

const TERMINAL_CONDITION_STATES = new Set(['reserved', 'timeout', 'error', 'stopped']);

export function mapError(err) {
  const message = err?.message || String(err);
  if (err && typeof err.code === 'string' && KNOWN_CODES.has(err.code)) {
    return { code: err.code, message };
  }
  if (/has been closed|Target closed|Target page, context or browser has been closed/i.test(message)) {
    return { code: 'BROWSER_CLOSED', message: '브라우저 창이 닫혀서 중단되었습니다.' };
  }
  return { code: 'UNEXPECTED_STATE', message };
}

// 여러 조건이 동시에 NetFunnel 대기열에 들어가도, 모두 풀렸을 때만 한 번 재개하기 위한 추적기.
export function createWaitingTracker({ onStart, onIdle }) {
  const waiting = new Set();
  return {
    start(key) {
      const before = waiting.size;
      waiting.add(key);
      if (before === 0) onStart();
    },
    end(key) {
      if (waiting.delete(key) && waiting.size === 0) onIdle();
    },
    size: () => waiting.size,
  };
}

function formatTrainLine(t) {
  return `${t.trainName} ${t.trainNo} 출발 ${t.departTime} 도착 ${t.arriveTime} 일반실:${t.generalAvailable ? 'O' : 'X'} 특실:${t.specialAvailable ? 'O' : 'X'}`;
}

// 예약에 성공한 조건이 있는 작업이 결제를 위해 열어 둔 Chrome. 다음 작업 시작 또는 서버/워커 종료 시 정리한다.
let leftoverBrowser = null;
// 진행 중 작업이 사용 중인 Chrome. 워커가 정상 종료하지 못하고 끝날 때 강제 정리용.
let activeBrowser = null;

export async function closeLeftoverBrowser() {
  if (!leftoverBrowser) return;
  const browser = leftoverBrowser;
  leftoverBrowser = null;
  await browser.close().catch(() => {});
}

export async function forceCloseActiveBrowser() {
  if (!activeBrowser) return;
  const browser = activeBrowser;
  activeBrowser = null;
  await browser.close().catch(() => {});
}

function throwIfStopped(stopSignal) {
  if (stopSignal?.aborted) throw new StoppedError();
}

function asFriendlyBrowserError(err) {
  const message = err?.message || '';
  if (/has been closed|Target closed|Target page, context or browser has been closed/i.test(message)) {
    return new BrowserClosedError();
  }
  return err;
}

async function settleBrowser(browser, keep) {
  if (!browser) return;
  if (keep) {
    leftoverBrowser = browser;
    return;
  }
  await browser.close().catch(() => {});
}

async function saveDiagnostics(page, diagnosticsDir, log) {
  if (!diagnosticsDir || !page) return;
  try {
    fs.mkdirSync(diagnosticsDir, { recursive: true });
    const shot = path.join(diagnosticsDir, `unexpected-${Date.now()}.png`);
    const pageUrl = page.url();
    await page.screenshot({ path: shot, timeout: 3000 }).catch(() => {});
    log('info', `진단 스크린샷 저장: ${shot} (URL: ${pageUrl})`);
  } catch {}
}

export async function runJob(config, { emit, stopSignal, diagnosticsDir = null }) {
  const deadline = Date.now() + config.maxMinutes * 60_000;
  const log = (level, message) => emit(eventLog(level, message));
  let currentPhase = 'launching';
  const enter = (state, detail) => {
    if (state !== 'waiting_queue') currentPhase = state;
    emit(eventState(state, detail));
  };
  const waitingTracker = createWaitingTracker({
    onStart: () => emit(eventState('waiting_queue')),
    onIdle: () => emit(eventState(currentPhase)),
  });
  // 대기열에 들어간 탭(키)마다 start/end를 호출한다. 모든 대기가 끝나야 전체 상태를 재개한다.
  const waitingHooks = (key) => ({
    onWaiting: () => waitingTracker.start(key),
    onResumed: () => waitingTracker.end(key),
  });
  const conditionStates = new Map();
  const emitCondition = (id, state, detail) => {
    conditionStates.set(id, state);
    emit(eventCondition(id, state, detail));
  };
  let browser = null;
  let diagnosticTab = null;
  let reservedCount = 0;
  const clearActive = () => {
    if (activeBrowser === browser) activeBrowser = null;
  };

  try {
    await closeLeftoverBrowser();
    enter('launching');
    browser = await launchChrome();
    activeBrowser = browser;
    const { context, page } = browser;

    enter('logging_in');
    await login(page, {
      loginId: config.loginId, password: config.password, stopSignal, log,
      ...waitingHooks('login'),
    });
    throwIfStopped(stopSignal);

    // 초기 검색: 조건별 탭(조건 1은 로그인에 쓴 탭 재사용)에서 순차 수행
    enter('searching');
    const conditionStatesList = config.conditions.map((cond, index) => ({
      cond, index, tab: null, initialSelection: null, errored: false,
    }));

    for (const entry of conditionStatesList) {
      throwIfStopped(stopSignal);
      const { cond, index } = entry;
      const plog = (level, message) => log(level, `[조건 ${index + 1}] ${message}`);
      emitCondition(cond.id, 'searching', '초기 검색 중');
      const tab = index === 0 ? page : await context.newPage();
      diagnosticTab = tab;
      try {
        const trains = await searchTrains(
          tab,
          { from: cond.from, to: cond.to, date: cond.date, timeFrom: cond.timeFrom, passengers: config.passengers },
          { stopSignal, log: plog, ...waitingHooks(`search:${cond.id}`) }
        );
        entry.tab = tab;
        entry.initialSelection = selectTrain(trains, {
          timeFrom: cond.timeFrom, timeTo: cond.timeTo, trainGroups: cond.trainGroups, seatPref: cond.seatPref,
        });
        if (config.dryRun) {
          plog('info', `조회만 테스트: 열차 ${trains.length}개, 조건에 맞는 좌석 ${entry.initialSelection ? '있음' : '없음'}`);
          for (const t of trains) plog('info', `  ${formatTrainLine(t)}`);
          if (entry.initialSelection) {
            const sel = entry.initialSelection;
            plog('info', `  예매 대상 예시: ${sel.train.trainName} ${sel.train.trainNo} ${sel.train.departTime} ${sel.seatClass}`);
          }
        }
      } catch (err) {
        const friendly = asFriendlyBrowserError(err);
        if (friendly?.code === 'STOPPED') {
          emitCondition(cond.id, 'stopped');
          throw friendly;
        }
        if (isGlobalFatal(friendly)) {
          emitCondition(cond.id, 'error', friendly?.message || String(friendly));
          throw friendly;
        }
        entry.errored = true;
        if (index > 0) await tab.close().catch(() => {});
        emitCondition(cond.id, 'error', friendly?.message || String(friendly));
        plog('error', `초기 검색 오류: ${friendly?.message || String(friendly)}`);
      }
    }

    if (config.dryRun) {
      for (const entry of conditionStatesList) {
        const st = conditionStates.get(entry.cond.id);
        if (entry.errored || st === 'error') continue;
        emitCondition(entry.cond.id, 'completed');
      }
      await browser.close().catch(() => {});
      clearActive();
      browser = null;
      enter('completed', '조회만 테스트 완료');
      return { outcome: 'dryRun' };
    }

    const runnable = conditionStatesList.filter((entry) => !entry.errored);
    if (runnable.length === 0) {
      await browser.close().catch(() => {});
      clearActive();
      browser = null;
      enter('completed', '예약 0건');
      return { outcome: 'completed' };
    }

    enter('running');
    const groupResult = await runConditionGroup({
      conditions: runnable.map((entry) => ({ id: entry.cond.id })),
      emit,
      log,
      stopSignal,
      runCondition: async (c, { signal }) => {
        const entry = runnable.find((item) => item.cond.id === c.id);
        const { cond, index, tab } = entry;
        const plog = (level, message) => log(level, `[조건 ${index + 1}] ${message}`);
        const criteria = {
          timeFrom: cond.timeFrom, timeTo: cond.timeTo, trainGroups: cond.trainGroups, seatPref: cond.seatPref,
        };
        if (!entry.initialSelection) emitCondition(cond.id, 'polling', '재조회 중');
        const condWaitingKey = `cond:${cond.id}`;
        return pollForSeat({
          initialSelection: entry.initialSelection,
          deadline,
          intervalSec: config.intervalSec,
          stopSignal: signal,
          log: plog,
          checkOnce: async () => {
            try {
              await tab.reload({ waitUntil: 'domcontentloaded' });
              await closeStartPopups(tab);
              await waitForNetfunnel(tab, { ...waitingHooks(condWaitingKey), stopSignal: signal });
              if (signal.aborted) throw new StoppedError();
              emitCondition(cond.id, 'polling', '재조회 중');
              await waitForSearchOutcome(tab, { stopSignal: signal, log: plog, ...waitingHooks(condWaitingKey) });
              const trains = await extractTrains(tab);
              return selectTrain(trains, criteria);
            } catch (err) {
              diagnosticTab = tab;
              throw asFriendlyBrowserError(err);
            }
          },
          reserveOnce: async (selected) => {
            emitCondition(cond.id, 'reserving', `${selected.train.trainName} ${selected.train.trainNo} ${selected.seatClass}`);
            try {
              return await reserveSeat(tab, selected, {
                stopSignal: signal,
                log: plog,
                ...waitingHooks(condWaitingKey),
              });
            } catch (err) {
              diagnosticTab = tab;
              throw asFriendlyBrowserError(err);
            }
          },
        });
      },
    });

    reservedCount = groupResult.reservedCount;
    const keepBrowser = reservedCount > 0;

    if (groupResult.fatal) {
      const mapped = mapError(groupResult.fatal);
      if (mapped.code === 'UNEXPECTED_STATE' && browser) {
        await saveDiagnostics(diagnosticTab ?? browser.page, diagnosticsDir, log);
      }
      await settleBrowser(browser, keepBrowser);
      clearActive();
      browser = null;
      log('error', `[${mapped.code}] ${mapped.message}`);
      emit(eventError(mapped.code, mapped.message));
      enter('error', mapped.message);
      return { outcome: 'error' };
    }

    await settleBrowser(browser, keepBrowser);
    clearActive();
    browser = null;
    if (groupResult.outcome === 'stopped') {
      enter('stopped');
      return { outcome: 'stopped' };
    }
    enter('completed', `예약 ${reservedCount}건`);
    return { outcome: 'completed' };
  } catch (err) {
    const mapped = mapError(err);
    if (browser) {
      if (mapped.code === 'UNEXPECTED_STATE') {
        await saveDiagnostics(diagnosticTab ?? browser.page, diagnosticsDir, log);
      }
      await settleBrowser(browser, reservedCount > 0);
      clearActive();
      browser = null;
    }
    // 종료 시 아직 끝나지 않은 조건은 모두 stopped로 마감한다(UI에 진행 중으로 남지 않도록).
    for (const cond of config.conditions) {
      const st = conditionStates.get(cond.id);
      if (st && TERMINAL_CONDITION_STATES.has(st)) continue;
      emitCondition(cond.id, 'stopped', mapped.code === 'STOPPED' ? undefined : '전체 오류로 중지');
    }
    if (mapped.code === 'STOPPED') {
      enter('stopped');
      return { outcome: 'stopped' };
    }
    log('error', `[${mapped.code}] ${mapped.message}`);
    emit(eventError(mapped.code, mapped.message));
    enter('error', mapped.message);
    return { outcome: 'error' };
  }
}

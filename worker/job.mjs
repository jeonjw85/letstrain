import fs from 'node:fs';
import path from 'node:path';
import { eventState, eventLog, eventResult, eventError } from './protocol.mjs';
import { StoppedError, BrowserClosedError } from './errors.mjs';
import { launchChrome, closeStartPopups, waitForNetfunnel } from './browser.mjs';
import { login } from './login.mjs';
import { searchTrains, extractTrains, waitForSearchOutcome } from './search.mjs';
import { selectTrain } from './parse.mjs';
import { pollForSeat } from './poll.mjs';
import { reserveSeat } from './reserve.mjs';

const KNOWN_CODES = new Set([
  'INVALID_CONFIG', 'LOGIN_FAILED', 'LOGIN_COMM_ERROR', 'ANTIBOT_BLOCKED', 'NETFUNNEL_TIMEOUT',
  'SEAT_TAKEN', 'UNEXPECTED_STATE', 'TIMEOUT', 'STOPPED', 'CHROME_NOT_FOUND', 'BROWSER_CLOSED',
]);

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

// 성공한 작업이 결제를 위해 열어 둔 Chrome. 다음 작업 시작 또는 앱 종료 시 정리한다.
let leftoverBrowser = null;

export async function closeLeftoverBrowser() {
  if (!leftoverBrowser) return;
  const browser = leftoverBrowser;
  leftoverBrowser = null;
  await browser.close().catch(() => {});
}

function throwIfStopped(stopSignal) {
  if (stopSignal?.aborted) throw new StoppedError();
}

function formatTrainLine(t) {
  return `${t.trainName} ${t.trainNo} ${t.departTime}→${t.arriveTime} 일반실:${t.generalAvailable ? 'O' : 'X'} 특실:${t.specialAvailable ? 'O' : 'X'}`;
}

function asFriendlyBrowserError(err) {
  const message = err?.message || '';
  if (/has been closed|Target closed|Target page, context or browser has been closed/i.test(message)) {
    return new BrowserClosedError();
  }
  return err;
}

export async function runJob(config, { emit, stopSignal, diagnosticsDir = null }) {
  const log = (level, message) => emit(eventLog(level, message));
  const onWaiting = () => emit(eventState('waiting_queue'));
  let browser = null;

  try {
    await closeLeftoverBrowser();
    emit(eventState('launching'));
    browser = await launchChrome();
    const page = browser.page;

    emit(eventState('logging_in'));
    await login(page, {
      loginId: config.loginId, password: config.password, stopSignal, log, onWaiting,
      onResumed: () => emit(eventState('logging_in')),
    });
    throwIfStopped(stopSignal);

    emit(eventState('searching'));
    const query = {
      from: config.from, to: config.to, date: config.date,
      timeFrom: config.timeFrom, passengers: config.passengers,
    };
    const trains = await searchTrains(page, query, {
      stopSignal, log, onWaiting,
      onResumed: () => emit(eventState('searching')),
    });
    const criteria = {
      timeFrom: config.timeFrom, timeTo: config.timeTo,
      trainGroups: config.trainGroups, seatPref: config.seatPref,
    };
    const selection = selectTrain(trains, criteria);

    if (config.dryRun) {
      log('info', `조회만 테스트: 열차 ${trains.length}개 확인, 조건에 맞는 좌석 ${selection ? '있음' : '없음'}`);
      for (const t of trains) log('info', formatTrainLine(t));
      if (selection) {
        log('info', `예매 대상 예시: ${selection.train.trainName} ${selection.train.trainNo} ${selection.train.departTime} ${selection.seatClass}`);
      }
      await browser.close().catch(() => {});
      browser = null;
      emit(eventState('stopped', '조회만 테스트 완료'));
      return { outcome: 'dryRun' };
    }

    // 첫 조회에서 찾은 좌석이 있으면 pollForSeat이 initialSelection으로 먼저 예매를 시도하고,
    // 그 사이 좌석을 놓치면(SEAT_TAKEN) 예외로 끝내지 않고 폴링을 계속한다.
    if (selection) {
      emit(eventState('reserving', `${selection.train.trainName} ${selection.train.trainNo} ${selection.seatClass}`));
    } else {
      emit(eventState('polling', '좌석 없음 — 재조회 중'));
    }

    const reservation = await pollForSeat({
      initialSelection: selection,
      checkOnce: async () => {
        try {
          await page.reload({ waitUntil: 'domcontentloaded' });
          await closeStartPopups(page);
          await waitForNetfunnel(page, { onWaiting, onResumed: () => emit(eventState('polling')) });
          if (stopSignal.aborted) throw new StoppedError();
          emit(eventState('polling', '재조회 중'));
          await waitForSearchOutcome(page, {
            stopSignal, log, onWaiting,
            onResumed: () => emit(eventState('polling')),
          });
          const again = await extractTrains(page);
          return selectTrain(again, criteria);
        } catch (err) {
          throw asFriendlyBrowserError(err);
        }
      },
      reserveOnce: async (selected) => {
        emit(eventState('reserving', `${selected.train.trainName} ${selected.train.trainNo} ${selected.seatClass}`));
        try {
          return await reserveSeat(page, selected, {
            stopSignal, log, onWaiting,
            onResumed: () => emit(eventState('reserving')),
          });
        } catch (err) {
          throw asFriendlyBrowserError(err);
        }
      },
      intervalSec: config.intervalSec,
      maxMinutes: config.maxMinutes,
      stopSignal,
      log,
    });

    throwIfStopped(stopSignal);
    emit(eventResult(reservation));
    emit(eventState('reserved'));
    leftoverBrowser = browser;
    browser = null;
    return { outcome: 'reserved' };
  } catch (err) {
    const mapped = mapError(err);
    if (browser) {
      if (mapped.code === 'UNEXPECTED_STATE' && diagnosticsDir) {
        try {
          fs.mkdirSync(diagnosticsDir, { recursive: true });
          const shot = path.join(diagnosticsDir, `unexpected-${Date.now()}.png`);
          const pageUrl = browser.page.url();
          await browser.page.screenshot({ path: shot, timeout: 3000 }).catch(() => {});
          log('info', `진단 스크린샷 저장: ${shot} (URL: ${pageUrl})`);
        } catch {}
      }
      await browser.close().catch(() => {});
      browser = null;
    }
    if (mapped.code === 'STOPPED') {
      emit(eventState('stopped'));
      return { outcome: 'stopped' };
    }
    log('error', `[${mapped.code}] ${mapped.message}`);
    emit(eventError(mapped.code, mapped.message));
    emit(eventState('error', mapped.message));
    return { outcome: 'error' };
  }
}

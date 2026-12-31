import { SELECTORS } from './selectors.mjs';
import { parseReservationDetail } from './parse.mjs';
import { isSoldOutText, isBlockText, isNetfunnelText } from './detect.mjs';
import { waitForNetfunnel } from './browser.mjs';
import { SeatSoldOutError, AutoBlockedError, UnexpectedStateError, StoppedError, BrowserClosedError } from './errors.mjs';

function throwIfStopped(stopSignal) {
  if (stopSignal?.aborted) throw new StoppedError();
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function ensureOpen(page) {
  if (page.isClosed()) throw new BrowserClosedError();
}

// 보이는 "확인" 버튼이 있는 안내 모달을 읽고 버튼과 모달 본문을 반환한다(클릭은 호출부에서).
async function readVisibleModal(page) {
  ensureOpen(page);
  const ok = page.locator(`${SELECTORS.modalConfirmButton}:visible`).first();
  if (!(await ok.count().catch(() => { if (page.isClosed()) throw new BrowserClosedError(); return 0; }))) return null;
  const text = await ok
    .evaluate((el) => {
      let node = el;
      for (let i = 0; i < 6 && node.parentElement; i += 1) {
        node = node.parentElement;
        if ((node.innerText || '').trim().length > 10) break;
      }
      return (node.innerText || '').replace(/\s+/g, ' ').trim();
    })
    .catch(() => {
      if (page.isClosed()) throw new BrowserClosedError();
      return '';
    });
  return { ok, text };
}

async function handleNetfunnelIfPresent(page, hooks, stopSignal) {
  const text = await page.evaluate(() => document.body?.innerText || '').catch(() => {
    if (page.isClosed()) throw new BrowserClosedError();
    return '';
  });
  if (!isNetfunnelText(text)) return false;
  await waitForNetfunnel(page, { onWaiting: hooks.onWaiting, onResumed: hooks.onResumed, stopSignal });
  return true;
}

export async function reserveSeat(page, target, opts = {}) {
  const {
    stopSignal, log = () => {}, timeoutMs = 10000,
    onWaiting = () => {}, onResumed = () => {},
  } = opts;
  const hooks = { onWaiting, onResumed };
  throwIfStopped(stopSignal);
  ensureOpen(page);
  const { train, seatClass } = target;

  // 열차 번호는 행 전체 텍스트의 부분 문자열이 아니라 번호 노드의 정확한 값으로 찾는다
  // (예: 201번을 찾을 때 1201번 행을 잘못 고르지 않도록).
  const numberPattern = new RegExp(`^\\s*${escapeRegExp(String(train.trainNo))}\\s*$`);
  const row = page
    .locator(SELECTORS.resultRow)
    .filter({ has: page.locator(SELECTORS.rowNumber, { hasText: numberPattern }) })
    .first();
  const seatLabel = String(seatClass).replace(/\(.*\)/, '');
  const seatBox = row.locator(SELECTORS.seatPriceBox).filter({ hasText: seatLabel }).first();
  if ((await seatBox.count().catch(() => { if (page.isClosed()) throw new BrowserClosedError(); return 0; })) === 0) {
    ensureOpen(page);
    throw new SeatSoldOutError(`${train.trainNo}열차 ${seatClass} 좌석을 찾을 수 없습니다.`);
  }
  await seatBox.click({ timeout: 5000 });

  const dialogMessages = [];
  const onDialog = async (dialog) => {
    dialogMessages.push(dialog.message());
    await dialog.dismiss().catch(() => {});
  };
  page.on('dialog', onDialog);

  const throwIfDialog = () => {
    if (dialogMessages.length === 0) return;
    const msg = dialogMessages[0];
    if (isBlockText(msg)) throw new AutoBlockedError();
    throw new SeatSoldOutError(`예매 중 안내창: ${msg}`);
  };

  try {
    // 1) 좌석 클릭 후 트레이의 "예매" 버튼이 보일 때까지 (안내 모달/대기열 처리)
    let ready = false;
    let blockClicks = 0;
    const trayDeadline = Date.now() + 5000;
    while (Date.now() < trayDeadline) {
      throwIfStopped(stopSignal);
      ensureOpen(page);
      throwIfDialog();
      if (await handleNetfunnelIfPresent(page, hooks, stopSignal)) continue;
      if ((await page.locator(`${SELECTORS.reserveTrayButton}:visible`).count().catch(() => 0)) > 0) {
        ready = true;
        break;
      }
      const modal = await readVisibleModal(page);
      if (modal) {
        if (isBlockText(modal.text)) {
          blockClicks += 1;
          if (blockClicks > 3) throw new AutoBlockedError();
          await modal.ok.click({ timeout: 1500 }).catch(() => {});
          await sleep(1500);
          if (blockClicks >= 3) throw new AutoBlockedError();
          continue;
        }
        await modal.ok.click({ timeout: 1500 }).catch(() => {});
        if (isSoldOutText(modal.text)) throw new SeatSoldOutError(modal.text);
        continue;
      }
      await sleep(100);
    }
    if (!ready) {
      ensureOpen(page);
      throw new SeatSoldOutError(`${train.trainNo}열차 ${seatClass} 예매 버튼이 나타나지 않았습니다.`);
    }

    // 2) "예매" 버튼 클릭 (모달이 가로채면 닫고 재시도, 최대 3회 실패 시 오류)
    let clicked = false;
    let clickFailures = 0;
    while (!clicked) {
      throwIfStopped(stopSignal);
      ensureOpen(page);
      if (await handleNetfunnelIfPresent(page, hooks, stopSignal)) continue;
      try {
        await page.locator(`${SELECTORS.reserveTrayButton}:visible`).first().click({ timeout: 1500 });
        clicked = true;
      } catch {
        ensureOpen(page);
        const modal = await readVisibleModal(page);
        if (modal) {
          await modal.ok.click({ timeout: 1500 }).catch(() => {});
          if (isSoldOutText(modal.text)) throw new SeatSoldOutError(modal.text);
          if (isBlockText(modal.text)) throw new AutoBlockedError();
        } else {
          clickFailures += 1;
          if (clickFailures >= 3) throw new UnexpectedStateError('예매 버튼을 클릭하지 못했습니다.');
        }
      }
    }

    // 3) 예약 상세 페이지 도달 대기. "결제하기" 등 결제 관련 요소는 절대 클릭하지 않는다.
    const detailReached = () => page.url().includes(SELECTORS.reservationDetailFragment);
    const start = Date.now();
    let detailBlockClicks = 0;
    while (Date.now() - start < timeoutMs) {
      throwIfStopped(stopSignal);
      ensureOpen(page);
      if (detailReached()) break;
      throwIfDialog();
      if (await handleNetfunnelIfPresent(page, hooks, stopSignal)) continue;
      const modal = await readVisibleModal(page);
      if (modal) {
        if (isSoldOutText(modal.text)) {
          await modal.ok.click({ timeout: 1500 }).catch(() => {});
          throw new SeatSoldOutError(modal.text);
        }
        if (isBlockText(modal.text)) {
          detailBlockClicks += 1;
          if (detailBlockClicks > 3) throw new AutoBlockedError();
          await modal.ok.click({ timeout: 1500 }).catch(() => {});
          await sleep(1500);
          if (detailReached()) break;
          if (detailBlockClicks >= 3) throw new AutoBlockedError();
          continue;
        }
        await modal.ok.click({ timeout: 1500 }).catch(() => {});
        continue;
      }
      if (detailBlockClicks > 0) throw new AutoBlockedError();
      await sleep(100);
    }
    if (!detailReached()) {
      ensureOpen(page);
      throw new UnexpectedStateError(`예약 상세 페이지로 이동하지 못했습니다: ${page.url()}`);
    }
    throwIfStopped(stopSignal);

    await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
    let text = '';
    const textDeadline = Date.now() + 1500;
    do {
      text = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
      if (/예약번호|결제기한/.test(text)) break;
      await sleep(150);
    } while (Date.now() < textDeadline);
    const parsed = parseReservationDetail(text);
    const reservation = {
      trainName: train.trainName,
      trainNo: train.trainNo,
      departTime: train.departTime,
      arriveTime: train.arriveTime,
      seatClass: parsed.seatClass ?? seatClass,
      seat: parsed.seat,
      reservationNo: parsed.reservationNo,
      paymentDeadline: parsed.paymentDeadline,
      url: page.url(),
    };
    log('info', `예약 상세 도달: 예약번호=${reservation.reservationNo ?? '-'} 결제기한=${reservation.paymentDeadline ?? '-'}`);
    return reservation;
  } finally {
    page.off('dialog', onDialog);
  }
}

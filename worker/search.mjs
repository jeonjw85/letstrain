import { SELECTORS, PATTERNS } from './selectors.mjs';
import { isBlockText, isNetfunnelText } from './detect.mjs';
import { closeStartPopups, dismissBlockedDialogIfPresent, waitForNetfunnel } from './browser.mjs';
import { SEAT_CLASS_GENERAL, SEAT_CLASS_SPECIAL } from './parse.mjs';
import { AutoBlockedError, StoppedError, UnexpectedStateError } from './errors.mjs';

export const SEARCH_URL = 'https://www.korail.com/ticket/search/general';

function throwIfStopped(stopSignal) {
  if (stopSignal?.aborted) throw new StoppedError();
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function monthNumber(label) {
  const m = /(\d{4})\D+(\d{1,2})/.exec(label || '');
  return m ? Number(m[1]) * 12 + Number(m[2]) : null;
}

export async function selectStation(page, which, name, { log = () => {} } = {}) {
  const triggerSel = which === 'from' ? SELECTORS.stationStartTrigger : SELECTORS.stationEndTrigger;
  const trigger = page.locator(triggerSel).first();
  await trigger.click({ timeout: 8000 });
  const modal = page.locator(SELECTORS.stationModal).first();
  await modal.waitFor({ state: 'visible', timeout: 5000 });
  const input = page.locator(SELECTORS.stationSearchInput).first();
  await input.fill(name);
  const exact = page.locator(`${SELECTORS.stationLink}, ${SELECTORS.stationSuggestionLink}`).filter({
    hasText: new RegExp(`^\\s*${escapeRegExp(name)}\\s*$`),
  });
  try {
    await exact.first().waitFor({ state: 'visible', timeout: 1500 });
  } catch {
    const searchBtn = page.locator(SELECTORS.stationSearchButton).first();
    if (await searchBtn.count().catch(() => 0)) await searchBtn.click({ timeout: 1500 }).catch(() => {});
    else await input.press('Enter').catch(() => {});
    await exact.first().waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
  }
  if ((await exact.count().catch(() => 0)) === 0) {
    throw new UnexpectedStateError(`역을 찾을 수 없습니다: ${name}`);
  }
  await exact.first().click({ timeout: 3000 });
  await modal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  const aria = await trigger.getAttribute('aria-label').catch(() => '');
  if (!aria || !aria.includes(name)) {
    throw new UnexpectedStateError(`역 선택이 반영되지 않았습니다: ${name}`);
  }
  log('info', `${which === 'from' ? '출발역' : '도착역'} 선택: ${name}`);
}

export async function setDateAndHour(page, date, timeFrom, { log = () => {} } = {}) {
  const [year, month, day] = date.split('-').map(Number);
  const hour = Number(timeFrom.slice(0, 2));
  await page.locator(SELECTORS.dateTrigger).first().click({ timeout: 8000 });
  const modal = page.locator(SELECTORS.dateModal).first();
  await modal.waitFor({ state: 'visible', timeout: 5000 });
  const target = year * 12 + month;
  for (let i = 0; i < 24; i += 1) {
    const label = await page.locator(SELECTORS.dateCurrentMonth).first().textContent().catch(() => '');
    const cur = monthNumber(label || '');
    if (cur === null || cur >= target) break;
    await page.locator(SELECTORS.dateNextButton).first().click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(300);
  }
  const dayLinks = page.locator(SELECTORS.dateDayLink);
  const dayCount = await dayLinks.count().catch(() => 0);
  let picked = false;
  for (let i = 0; i < dayCount; i += 1) {
    const link = dayLinks.nth(i);
    const text = (await link.textContent().catch(() => ''))?.trim();
    const match = /^(\d+)/.exec(text || '');
    if (match && Number(match[1]) === day) {
      await link.click({ timeout: 3000 });
      picked = true;
      break;
    }
  }
  if (!picked) throw new UnexpectedStateError(`날짜를 선택할 수 없습니다: ${date}`);

  // 날짜 클릭 후 시간 목록이 해당 날짜 기준으로 다시 렌더링될 때까지 기다린다.
  const infoDay = `${year}년 ${month}월 ${day}일`;
  for (let i = 0; i < 25; i += 1) {
    const shown = (await page.locator(SELECTORS.dateInfoDay).first().textContent().catch(() => '')) || '';
    if (shown.includes(infoDay)) break;
    await page.waitForTimeout(100);
  }
  await page.waitForTimeout(200);

  // 시간 목록은 slick 슬라이더다. 화면 밖 항목은 aria-disabled=true로 Playwright 클릭이 막히므로,
  // slick-next 화살표를 눌러 대상 시각이 활성(aria-disabled=false)이 될 때까지 넘긴 뒤
  // 신뢰된 사용자 클릭(Playwright click)으로 선택한다(스크립트 el.click()은 isTrusted=false라 쓰지 않는다).
  // 지난 시각은 a 대신 span.disabled로 렌더링되어 a 로케이터에 잡히지 않는다.
  await page.locator(SELECTORS.dateTimeItem).first().waitFor({ state: 'attached', timeout: 5000 }).catch(() => {});
  const targetLabel = `${String(hour).padStart(2, '0')}시`;
  const nextBtn = page.locator(SELECTORS.dateTimeNextButton).first();
  const targetLink = page.locator(SELECTORS.dateTimeItem).filter({ hasText: new RegExp(`^${targetLabel}$`) }).first();

  let chosen = null;
  if ((await targetLink.count().catch(() => 0)) > 0) {
    for (let i = 0; i < 8; i += 1) {
      if ((await targetLink.getAttribute('aria-disabled').catch(() => 'true')) === 'false') {
        chosen = targetLink;
        break;
      }
      if ((await nextBtn.getAttribute('aria-disabled').catch(() => 'true')) === 'true') break;
      await nextBtn.click({ timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(350);
    }
  }

  if (!chosen) {
    log('warn', `요청한 시각(${targetLabel})을 선택할 수 없어 선택 가능한 첫 시각으로 대체합니다.`);
    for (let i = 0; i < 8 && !chosen; i += 1) {
      const enabled = page.locator(SELECTORS.dateTimeEnabledItem).first();
      if ((await enabled.count().catch(() => 0)) > 0) {
        chosen = enabled;
        break;
      }
      if ((await nextBtn.getAttribute('aria-disabled').catch(() => 'true')) === 'true') break;
      await nextBtn.click({ timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(350);
    }
  }
  if (!chosen) throw new UnexpectedStateError('선택 가능한 시간이 없습니다.');
  await chosen.click({ timeout: 3000 });
  await page.waitForTimeout(200);
  await page.locator(SELECTORS.dateApplyButton).first().click({ timeout: 3000 });
  await modal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  log('info', `출발일/시간 선택: ${date} ${targetLabel} 이후`);
}

export async function setPassengers(page, passengers, { log = () => {} } = {}) {
  if (Number(passengers) <= 1) return;
  await page.locator(SELECTORS.passengersTrigger).first().click({ timeout: 8000 });
  const modal = page.locator(SELECTORS.passengersModal).first();
  await modal.waitFor({ state: 'visible', timeout: 5000 });
  const countLoc = page.locator(SELECTORS.adultCountValue).first();
  let current = Number((await countLoc.textContent().catch(() => '1'))?.trim() || '1');
  for (let i = 0; i < 12 && current !== Number(passengers); i += 1) {
    if (current < Number(passengers)) {
      await page.locator(SELECTORS.adultUpButton).first().click({ timeout: 2000 });
    } else {
      await page.locator(SELECTORS.adultDownButton).first().click({ timeout: 2000 });
    }
    await page.waitForTimeout(120);
    current = Number((await countLoc.textContent().catch(() => '0'))?.trim() || '0');
  }
  if (current !== Number(passengers)) {
    throw new UnexpectedStateError(`인원을 ${passengers}명으로 설정하지 못했습니다(현재 ${current}명).`);
  }
  await page.locator(SELECTORS.passengersApplyButton).first().click({ timeout: 3000 });
  await modal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  log('info', `인원 설정: 어른 ${passengers}명`);
}

export async function waitForSearchOutcome(page, { stopSignal, log = () => {}, onWaiting = () => {}, onResumed = () => {}, timeoutMs = 20000 } = {}) {
  const start = Date.now();
  const readText = () => page.evaluate(() => document.body.innerText).catch(() => '');
  const countRows = () => page.locator(SELECTORS.resultRow).count().catch(() => 0);
  while (Date.now() - start < timeoutMs) {
    throwIfStopped(stopSignal);
    const text = await readText();
    if (isNetfunnelText(text)) {
      await waitForNetfunnel(page, { onWaiting, onResumed, stopSignal });
      continue;
    }
    if (isBlockText(text)) {
      // 차단 안내 팝업이 뜬 경우: 닫아보고 실제 결과 행이 로드되면 계속, 아니면 실제 차단으로 판정한다.
      // (차단 중에는 목록 대신 "운행하는 열차가 없습니다" 문구가 보일 수 있으므로 빈 결과로 오판하지 않는다.)
      const dismissed = await dismissBlockedDialogIfPresent(page);
      if (!dismissed) throw new AutoBlockedError();
      const waitUntil = Date.now() + 2000;
      while (Date.now() < waitUntil) {
        if (await countRows() > 0) {
          log('warn', '차단 안내 팝업을 닫고 조회 결과를 계속 진행합니다.');
          return;
        }
        await sleep(200);
      }
      throw new AutoBlockedError();
    }
    if (await countRows() > 0) return;
    if (PATTERNS.noResultText.test(text)) return;
    await sleep(200);
  }
  throw new UnexpectedStateError('조회 결과를 기다리다 시간이 초과되었습니다.');
}

export async function submitSearch(page, query, { stopSignal, log = () => {}, onWaiting = () => {}, onResumed = () => {} } = {}) {
  throwIfStopped(stopSignal);
  await page.goto(SEARCH_URL, { waitUntil: 'domcontentloaded' });
  await closeStartPopups(page);
  await waitForNetfunnel(page, { onWaiting, onResumed, stopSignal });
  throwIfStopped(stopSignal);

  await selectStation(page, 'from', query.from, { log });
  await selectStation(page, 'to', query.to, { log });
  await setDateAndHour(page, query.date, query.timeFrom, { log });
  await setPassengers(page, query.passengers, { log });
  throwIfStopped(stopSignal);

  await page.locator(SELECTORS.searchSubmitButton).first().click({ timeout: 8000 });
  await waitForSearchOutcome(page, { stopSignal, log, onWaiting, onResumed });
}

export async function searchTrains(page, query, opts = {}) {
  await submitSearch(page, query, opts);
  return extractTrains(page);
}

export async function extractTrains(page) {
  const raw = await page.evaluate(
    ({ sel, generalLabel, specialLabel }) => {
      const toHHMM = (s) => {
        const m = /\((\d{1,2}):(\d{2})\)/.exec(s || '');
        return m ? `${m[1].padStart(2, '0')}${m[2]}` : '';
      };
      return [...document.querySelectorAll(sel.row)].map((li) => {
        const group = (li.querySelector(sel.group)?.textContent || '').trim();
        const trainNo = (li.querySelector(sel.number)?.textContent || '').replace(/\s+/g, '');
        const timeSpans = [...li.querySelectorAll(sel.timeSpan)].map((s) => s.textContent || '');
        const seatTexts = [...li.querySelectorAll(sel.seatLabel)].map((p) => (p.textContent || '').trim());
        return {
          trainName: group,
          trainNo,
          trainGroupRaw: group,
          departTime: toHHMM(timeSpans[0] || ''),
          arriveTime: toHHMM(timeSpans[1] || ''),
          generalAvailable: seatTexts.some((t) => t.includes(generalLabel)),
          specialAvailable: seatTexts.some((t) => t.includes(specialLabel)),
        };
      });
    },
    {
      sel: {
        row: SELECTORS.resultRow,
        group: SELECTORS.rowGroup,
        number: SELECTORS.rowNumber,
        timeSpan: SELECTORS.rowTimeSpan,
        seatLabel: SELECTORS.rowSeatLabel,
      },
      generalLabel: SEAT_CLASS_GENERAL,
      specialLabel: SEAT_CLASS_SPECIAL,
    }
  );
  return raw.filter((t) => t.trainNo && t.departTime && t.arriveTime);
}

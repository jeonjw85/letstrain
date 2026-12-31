import { SELECTORS } from './selectors.mjs';
import { isCommErrorText, isCredentialErrorText, isNetfunnelText } from './detect.mjs';
import { closeStartPopups, waitForNetfunnel } from './browser.mjs';
import { LoginFailedError, LoginCommError, StoppedError, UnexpectedStateError } from './errors.mjs';

export const LOGIN_URL = 'https://www.korail.com/ticket/login';

export function classifyLoginId(loginId) {
  const id = typeof loginId === 'string' ? loginId.trim() : '';
  if (id.includes('@')) return 'email';
  if (/^01\d{9}$/.test(id) || id.includes('-')) return 'phone';
  return 'member';
}

function throwIfStopped(stopSignal) {
  if (stopSignal?.aborted) throw new StoppedError();
}

export async function login(page, { loginId, password, stopSignal, log = () => {}, onWaiting = () => {}, onResumed = () => {} }) {
  throwIfStopped(stopSignal);
  await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded' });
  await closeStartPopups(page);
  await waitForNetfunnel(page, { onWaiting, onResumed, stopSignal });
  throwIfStopped(stopSignal);

  const loggedInCount = () => page.locator(SELECTORS.loggedInMarker).count().catch(() => 0);
  if ((await loggedInCount()) > 0) {
    log('info', '이미 로그인 상태입니다.');
    return;
  }

  const kind = classifyLoginId(loginId);
  // 실제 사이트의 휴대폰 번호 입력칸은 '-'를 제외하고 입력하도록 되어 있어(하이픈을 넣으면 값이 깨짐) 제거 후 입력한다.
  const fillId = kind === 'phone' ? loginId.replace(/-/g, '') : loginId;
  const tabSelector =
    kind === 'email' ? SELECTORS.loginTabEmail : kind === 'phone' ? SELECTORS.loginTabPhone : SELECTORS.loginTabMember;
  await page.locator(tabSelector).click();
  throwIfStopped(stopSignal);

  let commRetries = 0;
  for (;;) {
    const idInput = page.locator(SELECTORS.loginIdInput);
    await idInput.fill(fillId);
    const actual = await idInput.inputValue();
    if (actual !== fillId) {
      throw new LoginFailedError('아이디가 입력 칸에 온전히 들어가지 않았습니다. 아이디 형식을 확인하세요.');
    }
    await page.locator(SELECTORS.loginPasswordInput).fill(password);
    await page.locator(SELECTORS.loginSubmitButton).click();
    throwIfStopped(stopSignal);

    const deadline = Date.now() + 15000;
    let resubmit = false;
    while (Date.now() < deadline) {
      throwIfStopped(stopSignal);
      await page.waitForTimeout(150);
      if ((await loggedInCount()) > 0) return;
      const text = await page.evaluate(() => document.body.innerText).catch(() => '');
      if (isNetfunnelText(text)) {
        await waitForNetfunnel(page, { onWaiting, onResumed, stopSignal });
        continue;
      }
      if (isCommErrorText(text)) {
        commRetries += 1;
        if (commRetries > 2) throw new LoginCommError();
        const ok = page.locator(`${SELECTORS.modalConfirmButton}:visible`).first();
        if (await ok.count().catch(() => 0)) await ok.click({ timeout: 1500 }).catch(() => {});
        log('warn', `로그인 통신 오류 — 재시도 ${commRetries}/2`);
        resubmit = true;
        break;
      }
      if (isCredentialErrorText(text)) throw new LoginFailedError();
    }
    if (!resubmit) throw new UnexpectedStateError('로그인 결과를 판별할 수 없습니다.');
  }
}

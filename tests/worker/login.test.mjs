import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium } from 'patchright-core';
import { classifyLoginId, login } from '../../worker/login.mjs';

let browser;
beforeAll(async () => { browser = await chromium.launch({ channel: 'chrome', headless: true }); });
afterAll(async () => { await browser.close(); });

// patchright-core의 evaluate는 격리된 월드에서 실행되어 페이지 스크립트의 window 전역이 보이지 않는다.
// 그래서 픽스처는 제출 기록을 DOM(#submits)에 남긴다.
function makeLoginHtml(mode, loggedIn = false) {
  if (loggedIn) {
    return `<!doctype html><html><body><a class="btnGoLogout" href="#none">로그아웃</a></body></html>`;
  }
  return `<!doctype html><html><body>
  <div id="form-area">
    <div class="tab_bar">
      <button type="button" data-tab="member">회원번호</button>
      <button type="button" data-tab="email">이메일 주소</button>
      <button type="button" data-tab="phone">휴대폰 번호</button>
    </div>
    <form id="login-form">
      <input id="id" maxlength="10">
      <input id="password" type="password">
      <fieldset><button type="submit" class="btn_bn-depblue">로그인</button></fieldset>
      <p>로그인 5회 실패 시 로그인할 수 없습니다.</p>
    </form>
  </div>
  <pre id="submits" style="display:none"></pre>
  <script>
  (() => {
    const mode = ${JSON.stringify(mode)};
    let activeTab = 'member';
    let commCount = 0;
    let queueShown = false;
    const submits = [];
    const formArea = document.getElementById('form-area');
    const idEl = document.getElementById('id');
    const pwEl = document.getElementById('password');
    const out = document.getElementById('submits');
    function selectTab(tab) {
      activeTab = tab;
      if (tab === 'member') idEl.maxLength = 10;
      else if (tab === 'phone') idEl.maxLength = 11;
      else idEl.removeAttribute('maxlength');
      idEl.value = '';
    }
    document.querySelectorAll('.tab_bar button').forEach((b) =>
      b.addEventListener('click', () => selectTab(b.dataset.tab))
    );
    document.getElementById('login-form').addEventListener('submit', (e) => {
      e.preventDefault();
      submits.push({ id: idEl.value, pw: pwEl.value, tab: activeTab });
      out.textContent = JSON.stringify(submits);
      if (mode === 'queue-once' && !queueShown) {
        queueShown = true;
        const q = document.createElement('div');
        q.textContent = '대기열에서 대기 중입니다. 현재 사용자가 많아 대기 중입니다.';
        document.body.appendChild(q);
        setTimeout(() => {
          q.remove();
          formArea.style.display = 'none';
          const a = document.createElement('a');
          a.className = 'btnGoLogout'; a.href = '#none'; a.textContent = '로그아웃';
          document.body.appendChild(a);
        }, 600);
        return;
      }
      if (mode === 'wrong') {
        const d = document.createElement('div');
        d.textContent = '아이디 또는 비밀번호가 일치하지 않습니다.';
        document.body.appendChild(d);
        return;
      }
      if (mode === 'comm-once' && commCount === 0) {
        commCount += 1;
        const d = document.createElement('div');
        d.innerHTML = '<p>통신 중 에러가 발생하였습니다. 잠시 후 다시 이용바랍니다.</p><button type="button">확인</button>';
        d.querySelector('button').addEventListener('click', () => d.remove());
        document.body.appendChild(d);
        return;
      }
      formArea.style.display = 'none';
      const a = document.createElement('a');
      a.className = 'btnGoLogout'; a.href = '#none'; a.textContent = '로그아웃';
      document.body.appendChild(a);
    });
    selectTab('member');
  })();
  </script>
  </body></html>`;
}

async function openLoginPage(mode, loggedIn = false) {
  const page = await browser.newPage();
  await page.route('https://www.korail.com/**', (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: makeLoginHtml(mode, loggedIn) })
  );
  await page.goto('https://www.korail.com/ticket/login');
  return page;
}

async function readSubmits(page) {
  const raw = await page.locator('#submits').textContent().catch(() => null);
  return raw ? JSON.parse(raw) : [];
}

describe('classifyLoginId', () => {
  it.each([
    ['hong@example.com', 'email'], ['01012345678', 'phone'], ['010-1234-5678', 'phone'], ['1234567890', 'member'],
  ])('%s → %s', (id, kind) => expect(classifyLoginId(id)).toBe(kind));
});

describe('login', () => {
  it('이메일 아이디로 로그인에 성공한다', async () => {
    const page = await openLoginPage('ok');
    await login(page, { loginId: 'hong@example.com', password: 'pw' });
    expect(await page.locator('a.btnGoLogout').count()).toBe(1);
    expect(await readSubmits(page)).toEqual([{ id: 'hong@example.com', pw: 'pw', tab: 'email' }]);
    await page.close();
  });
  it('휴대폰 번호 11자리가 잘리지 않는다', async () => {
    const page = await openLoginPage('ok');
    await login(page, { loginId: '01012345678', password: 'pw' });
    expect((await readSubmits(page))[0]).toMatchObject({ id: '01012345678', tab: 'phone' });
    await page.close();
  });
  it('하이픈이 있는 휴대폰 번호는 하이픈을 제거해 입력한다', async () => {
    const page = await openLoginPage('ok');
    await login(page, { loginId: '010-1234-5678', password: 'pw' });
    expect((await readSubmits(page))[0]).toMatchObject({ id: '01012345678', tab: 'phone' });
    await page.close();
  });
  it('자격증명 오류는 재시도 없이 LOGIN_FAILED', async () => {
    const page = await openLoginPage('wrong');
    await expect(login(page, { loginId: '1234567890', password: 'bad' })).rejects.toMatchObject({ code: 'LOGIN_FAILED' });
    expect((await readSubmits(page)).length).toBe(1);
    await page.close();
  });
  it('통신 오류 팝업은 한 번 재시도해 성공한다', async () => {
    const page = await openLoginPage('comm-once');
    await login(page, { loginId: 'hong@example.com', password: 'pw' });
    expect((await readSubmits(page)).length).toBe(2);
    await page.close();
  });
  it('로그인 중 대기열이 뜨면 풀린 뒤 계속하고 onResumed를 호출한다', async () => {
    const page = await openLoginPage('queue-once');
    let waiting = 0;
    let resumed = 0;
    await login(page, {
      loginId: 'hong@example.com', password: 'pw',
      onWaiting: () => { waiting += 1; },
      onResumed: () => { resumed += 1; },
    });
    expect(waiting).toBe(1);
    expect(resumed).toBe(1);
    expect(await page.locator('a.btnGoLogout').count()).toBe(1);
    await page.close();
  });
  it('이미 로그인돼 있으면 건너뛴다', async () => {
    const page = await openLoginPage('ok', true);
    await login(page, { loginId: 'hong@example.com', password: 'pw' });
    expect(await page.locator('a.btnGoLogout').count()).toBe(1);
    expect(await page.locator('#submits').count()).toBe(0);
    await page.close();
  });
  it('stopSignal이 이미 중단 상태면 STOPPED', async () => {
    const page = await openLoginPage('ok');
    await expect(login(page, { loginId: 'hong@example.com', password: 'pw', stopSignal: { aborted: true } })).rejects.toMatchObject({ code: 'STOPPED' });
    await page.close();
  });
});

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium } from 'patchright-core';
import { closeStartPopups, dismissBlockedDialogIfPresent, waitForNetfunnel } from '../../worker/browser.mjs';

let browser;
beforeAll(async () => { browser = await chromium.launch({ channel: 'chrome', headless: true }); });
afterAll(async () => { await browser.close(); });

describe('browser helpers', () => {
  it('시작 팝업의 체크박스를 체크하고 닫는다', async () => {
    const page = await browser.newPage();
    await page.setContent(`<div id="popup"><label for="never">1일간 그만보기</label><input type="checkbox" id="never"><button class="btn_pop-close" onclick="this.remove()">창닫기</button></div>`);
    await closeStartPopups(page);
    expect(await page.locator('#never').isChecked()).toBe(true);
    expect(await page.locator('.btn_pop-close').count()).toBe(0);
    await page.close();
  });
  it('차단 안내 팝업의 확인 버튼을 누른다', async () => {
    const page = await browser.newPage();
    await page.setContent(`<div id="dlg"><p>매크로, 개발자도구 등 미허가 도구 사용 시 이용이 제한될 수 있습니다. CODE : -8003</p><button onclick="document.getElementById('dlg').remove()">확인</button></div>`);
    expect(await dismissBlockedDialogIfPresent(page)).toBe(true);
    expect(await page.locator('#dlg').count()).toBe(0);
    await page.close();
  });
  it('차단 팝업이 없으면 false', async () => {
    const page = await browser.newPage();
    await page.setContent('<p>정상 페이지</p>');
    expect(await dismissBlockedDialogIfPresent(page)).toBe(false);
    await page.close();
  });
  it('대기열 문구가 사라지면 통과하고 onResumed를 한 번 호출한다', async () => {
    const page = await browser.newPage();
    let waitingCalls = 0;
    let resumedCalls = 0;
    await page.setContent(`<div id="w">서비스 연결대기 중입니다. 현재 사용자가 많아 대기 중입니다.</div><script>setTimeout(() => document.getElementById('w').remove(), 600)</script>`);
    await waitForNetfunnel(page, {
      timeoutMs: 5000, pollMs: 150,
      onWaiting: () => { waitingCalls += 1; },
      onResumed: () => { resumedCalls += 1; },
    });
    expect(waitingCalls).toBe(1);
    expect(resumedCalls).toBe(1);
    await page.close();
  });
  it('대기열이 풀리지 않으면 NETFUNNEL_TIMEOUT', async () => {
    const page = await browser.newPage();
    await page.setContent('<div>대기열에서 대기 중입니다</div>');
    await expect(waitForNetfunnel(page, { timeoutMs: 500, pollMs: 100 })).rejects.toMatchObject({ code: 'NETFUNNEL_TIMEOUT' });
    await page.close();
  });
  it('대기열 대기 중 stopSignal이 중단되면 STOPPED', async () => {
    const page = await browser.newPage();
    await page.setContent('<div>대기열에서 대기 중입니다</div>');
    const controller = new AbortController();
    const p = waitForNetfunnel(page, { timeoutMs: 60000, pollMs: 100, stopSignal: controller.signal });
    setTimeout(() => controller.abort(), 150);
    await expect(p).rejects.toMatchObject({ code: 'STOPPED' });
    await page.close();
  });
});

import { chromium } from 'patchright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SELECTORS, PATTERNS } from './selectors.mjs';
import { isNetfunnelText } from './detect.mjs';
import { ChromeNotFoundError, NetfunnelTimeoutError, StoppedError } from './errors.mjs';

// patchright-core 전용. 표준 playwright/puppeteer/headless/추가 launch args로 바꾸지 말 것
// (탐지 코드 -8003 / -8002 / -4003 재발 사례가 확인된 설정이다).
export async function launchChrome() {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'letstrain-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(profileDir, {
      channel: 'chrome',
      headless: false,
      viewport: null,
    });
  } catch (err) {
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
    if (/Chromium distribution '.*' is not found/i.test(err?.message || '')) {
      throw new ChromeNotFoundError(
        'Google Chrome이 설치되어 있지 않은 것 같습니다. https://www.google.com/chrome/ 에서 설치한 뒤 다시 실행해 주세요.'
      );
    }
    throw err;
  }
  const page = context.pages()[0] || (await context.newPage());
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try { await context.close(); } catch {}
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
  };
  return { context, page, profileDir, close };
}

// 시작 팝업(긴급 안내/공지)이 페이지 로드 후 늦게 뜰 수 있으므로 waitMs 동안 기다렸다가 닫는다.
export async function closeStartPopups(page, { waitMs = 1500 } = {}) {
  const start = Date.now();
  let closedCount = 0;
  for (;;) {
    const btn = page.locator(`${SELECTORS.popupCloseButton}:visible`).first();
    if (await btn.count().catch(() => 0)) {
      const label = page.locator(`${SELECTORS.popupDontShowCheckboxLabel}:visible`).first();
      if (await label.count().catch(() => 0)) {
        await label.click({ timeout: 1000 }).catch(() => {});
      }
      await btn.click({ timeout: 1500 }).catch(() => {});
      closedCount += 1;
      await page.waitForTimeout(200).catch(() => {});
      if (closedCount >= 4) return;
      continue;
    }
    if (closedCount > 0 || Date.now() - start >= waitMs) return;
    await page.waitForTimeout(150).catch(() => {});
  }
}

async function findBlockedDialogButton(page, waitMs) {
  const visible = page.locator(`${SELECTORS.modalConfirmButton}:visible`);
  const start = Date.now();
  do {
    const count = await visible.count().catch(() => 0);
    for (let i = 0; i < count; i += 1) {
      const candidate = visible.nth(i);
      const inDialog = await candidate.evaluate((el, src) => {
        const re = new RegExp(src);
        for (let node = el.parentElement, depth = 0; node && depth < 8; node = node.parentElement, depth += 1) {
          if (re.test(node.innerText || '')) return true;
        }
        return false;
      }, PATTERNS.blockText.source).catch(() => false);
      if (inDialog) return candidate;
    }
    if (count > 0) return visible.first();
    await page.waitForTimeout(200).catch(() => {});
  } while (Date.now() - start < waitMs);
  return null;
}

// "매크로, 개발자도구 ... CODE : -NNNN" 안내 팝업의 "확인"을 눌러 닫아본다.
// 팝업이 없으면 false. 실제 차단 여부는 호출부가 결과 로딩 여부로 판단한다.
export async function dismissBlockedDialogIfPresent(page, { attempts = 3, waitMs = 2000 } = {}) {
  const isBlocked = () =>
    page.evaluate((src) => new RegExp(src).test(document.body.innerText), PATTERNS.blockText.source).catch(() => false);
  let clicked = false;
  for (let i = 0; i < attempts; i += 1) {
    const btn = await findBlockedDialogButton(page, waitMs);
    if (!btn) break;
    try {
      await btn.click({ timeout: 2000 });
      clicked = true;
    } catch {
      continue;
    }
    const start = Date.now();
    while (Date.now() - start < 1500 && (await isBlocked())) {
      await page.waitForTimeout(100).catch(() => {});
    }
    if (!(await isBlocked())) return true;
  }
  return clicked;
}

export async function waitForNetfunnel(page, { timeoutMs = 300000, pollMs = 1000, onWaiting, onResumed, stopSignal } = {}) {
  const start = Date.now();
  let detected = false;
  for (;;) {
    if (stopSignal?.aborted) throw new StoppedError();
    const text = await page.evaluate(() => document.body.innerText).catch(() => '');
    if (!isNetfunnelText(text)) {
      if (detected) {
        try { onResumed?.(); } catch {}
      }
      return;
    }
    if (!detected) {
      detected = true;
      try { onWaiting?.(); } catch {}
    }
    if (Date.now() - start >= timeoutMs) throw new NetfunnelTimeoutError();
    await page.waitForTimeout(Math.max(10, pollMs)).catch(() => {});
  }
}

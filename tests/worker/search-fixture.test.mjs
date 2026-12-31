import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium } from 'patchright-core';
import { readFileSync } from 'node:fs';
import { extractTrains } from '../../worker/search.mjs';

let browser;
beforeAll(async () => { browser = await chromium.launch({ channel: 'chrome', headless: true }); });
afterAll(async () => { await browser.close(); });

const fixtureHtml = readFileSync(new URL('../fixtures/results.html', import.meta.url), 'utf8');

describe('extractTrains (실제 결과 행 HTML 픽스처)', () => {
  it('열차 종류, 번호, 시각, 좌석 가능 여부를 추출한다', async () => {
    const page = await browser.newPage();
    await page.setContent(fixtureHtml);
    const trains = await extractTrains(page);
    expect(trains).toEqual([
      { trainName: 'KTX', trainNo: '001', trainGroupRaw: 'KTX', departTime: '0513', arriveTime: '0750', generalAvailable: true, specialAvailable: true },
      { trainName: 'ITX-새마을', trainNo: '1001', trainGroupRaw: 'ITX-새마을', departTime: '0554', arriveTime: '1109', generalAvailable: false, specialAvailable: false },
      { trainName: 'KTX', trainNo: '005', trainGroupRaw: 'KTX', departTime: '0558', arriveTime: '0843', generalAvailable: true, specialAvailable: true },
    ]);
    await page.close();
  });
  it('모든 열차가 Train 형태를 만족한다', async () => {
    const page = await browser.newPage();
    await page.setContent(fixtureHtml);
    const trains = await extractTrains(page);
    for (const t of trains) {
      expect(t.trainNo).toMatch(/\d+/);
      expect(t.departTime).toMatch(/^\d{4}$/);
      expect(t.arriveTime).toMatch(/^\d{4}$/);
      expect(typeof t.generalAvailable).toBe('boolean');
      expect(typeof t.specialAvailable).toBe('boolean');
    }
    await page.close();
  });
});

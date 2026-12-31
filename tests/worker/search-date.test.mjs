import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium } from 'patchright-core';
import { setDateAndHour } from '../../worker/search.mjs';

let browser;
beforeAll(async () => { browser = await chromium.launch({ channel: 'chrome', headless: true }); });
afterAll(async () => { await browser.close(); });

function dateFixtureHtml({ pastHours = [] } = {}) {
  return `<!doctype html><html><body>
  <button type="button" class="btn_pop btn_d-day" onclick="openDate()">day</button>
  <div class="layerWrap type_date-pop_wrap" id="dm" style="display:none">
    <div class="slick-slider datepk_wrap clear">
      <button type="button" class="slick-arrow slick-next" onclick="nextMonth()">Next</button>
      <div class="slick-slide slick-current">
        <div class="datepicker">
          <p class="date" id="monthLabel">2026. 12.</p>
          <table><tbody><tr>
            <td><a href="#none" onclick="pickDay(28); return false;"><span class="day">28</span><span class="day_txt">출발일</span></a></td>
            <td><a href="#none" onclick="pickDay(29); return false;"><span class="day">29</span></a></td>
          </tr></tbody></table>
        </div>
      </div>
    </div>
    <p class="info_day" id="infoDay">2026년 12월 27일(일)</p>
    <div class="timeSelect">
      <div class="slick-slider slideWrap">
        <button type="button" class="slick-arrow slick-next" onclick="nextTime()">Next</button>
        <div class="slick-track" id="track"></div>
      </div>
    </div>
    <button type="button" onclick="apply()">적용</button>
  </div>
  <div id="log"></div>
  <script>
    const past = ${JSON.stringify(pastHours)};
    let activeStart = 0, pickedDay = null, pickedHour = null, applied = false;
    const logEl = document.getElementById('log');
    function renderLog() { logEl.textContent = JSON.stringify({ pickedDay, pickedHour, applied }); }
    function renderTimes() {
      const parts = [];
      for (let h = 0; h < 24; h += 1) {
        const label = String(h).padStart(2, '0') + '시';
        const active = h >= activeStart && h < activeStart + 5;
        if (past.includes(h)) {
          parts.push('<div class="slick-slide"><li><span class="disabled">' + label + '</span></li></div>');
        } else {
          parts.push('<div class="slick-slide ' + (active ? 'slick-active' : '') + '"><li><a href="#none" aria-disabled="' + (active ? 'false' : 'true') + '" onclick="pickHour(\\'' + label + '\\', event); return false;">' + label + '</a></li></div>');
        }
      }
      document.getElementById('track').innerHTML = parts.join('');
    }
    function openDate() { document.getElementById('dm').style.display = ''; renderTimes(); }
    function nextTime() { if (activeStart + 5 < 24) { activeStart += 5; renderTimes(); } }
    function nextMonth() { document.getElementById('monthLabel').textContent = '2027. 01.'; }
    function pickDay(d) { pickedDay = d; document.getElementById('infoDay').textContent = '2026년 12월 ' + d + '일(월)'; }
    function pickHour(label, ev) {
      if (!ev.isTrusted) { logEl.textContent = 'UNTRUSTED_CLICK'; return; }
      pickedHour = label; renderLog();
    }
    function apply() { applied = true; document.getElementById('dm').style.display = 'none'; renderLog(); }
  </script>
  </body></html>`;
}

describe('setDateAndHour', () => {
  it('화면 밖 시간은 슬라이더를 넘겨 신뢰된 클릭으로 선택한다', async () => {
    const page = await browser.newPage();
    await page.setContent(dateFixtureHtml());
    await setDateAndHour(page, '2026-12-28', '0900', { log: () => {} });
    const state = JSON.parse(await page.locator('#log').textContent());
    expect(state).toEqual({ pickedDay: 28, pickedHour: '09시', applied: true });
    await page.close();
  });
  it('지난 시각이면 선택 가능한 첫 시각으로 대체한다', async () => {
    const page = await browser.newPage();
    await page.setContent(dateFixtureHtml({ pastHours: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }));
    await setDateAndHour(page, '2026-12-28', '0900', { log: () => {} });
    const state = JSON.parse(await page.locator('#log').textContent());
    expect(state.pickedHour).toBe('10시');
    expect(state.applied).toBe(true);
    await page.close();
  });
});

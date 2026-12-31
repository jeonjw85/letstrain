import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium } from 'patchright-core';
import { selectStation } from '../../worker/search.mjs';

let browser;
beforeAll(async () => { browser = await chromium.launch({ channel: 'chrome', headless: true }); });
afterAll(async () => { await browser.close(); });

const html = `<!doctype html><html><body>
<button type="button" class="btn_pop btn_end btn_pop-open" aria-label="출발역 선택, 현재 선택된 역 서울" onclick="openModal()">출발역</button>
<div class="layerWrap type_tranin-station-pop_wrap" id="modal" style="display:none">
  <div class="sch_form">
    <input name="searchTxt" placeholder="역 이름 또는 초성 검색(서울 : ㅅㅇ)" oninput="onInput(this.value)">
    <button type="button" class="btn_sch">검색</button>
    <div class="sch_wrap" id="suggest"></div>
  </div>
  <ul class="travel-ch_list"><li><a href="#none" onclick="pick('서울');return false;">서울</a></li></ul>
</div>
<script>
  function openModal() { document.getElementById('modal').style.display = ''; }
  function onInput(v) {
    setTimeout(() => {
      document.getElementById('suggest').innerHTML = '<ul><li><a href="#none" onclick="pick(\\'' + v + '\\'); return false;"><span class="txt_sky">' + v + '</span></a></li></ul>';
    }, 150);
  }
  function pick(name) {
    document.getElementById('modal').style.display = 'none';
    document.querySelector('button.btn_pop-open').setAttribute('aria-label', '출발역 선택, 현재 선택된 역 ' + name);
  }
</script>
</body></html>`;

describe('selectStation', () => {
  it('주요역 목록에 없는 역도 검색 추천 링크로 선택한다', async () => {
    const page = await browser.newPage();
    await page.setContent(html);
    await selectStation(page, 'from', '평내호평', { log: () => {} });
    expect(await page.locator('button.btn_pop-open').getAttribute('aria-label')).toBe('출발역 선택, 현재 선택된 역 평내호평');
    await page.close();
  }, 15000);
});

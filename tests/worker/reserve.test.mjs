import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium } from 'patchright-core';
import { reserveSeat } from '../../worker/reserve.mjs';

let browser;
beforeAll(async () => { browser = await chromium.launch({ channel: 'chrome', headless: true }); });
afterAll(async () => { await browser.close(); });

const target = {
  train: { trainName: 'KTX', trainNo: '101', departTime: '0900', arriveTime: '1130' },
  seatClass: '일반실',
};

function rowHtml(num, time) {
  return `
    <li class="tckList clear">
      <div class="tck_inner">
        <div class="info_box">
          <div class="tit_box type02"><div class="flag_wrap type2"><span class="blind">KTX</span><span class="num"> ${num}</span></div></div>
          <div class="data_box right"><h3 class="txt_bk"><span>서울(${time})</span> ~ <span>부산(11:30)</span></h3></div>
        </div>
        <div class="price_box fl-l gen" onclick="showTray('${num}')"><div class="inner type02"><a href="#none"><p class="txt_ch">일반실</p><p class="txt_price txt_bk">53,900원</p></a></div></div>
        <div class="price_box fl-l spe"><div class="inner type02"><a href="#none"><p class="txt_ch">특실</p><p class="txt_price txt_bk">78,400원</p></a></div></div>
      </div>
    </li>`;
}

function resultsHtml(mode) {
  const rows = mode === 'ambiguous' ? rowHtml('1201', '08:00') + rowHtml('201', '09:00') : rowHtml('101', '09:00');
  return `<!doctype html><html><body>
  <ul>${rows}</ul>
  <div id="tray"></div>
  <div id="modal"></div>
  <div id="queue-overlay"></div>
  <script>
    const mode = ${JSON.stringify(mode)};
    let selected = '';
    function showTray(num) {
      selected = num;
      document.getElementById('tray').innerHTML = '<button type="button" class="reservbtn" onclick="clickReserve()">예매</button>';
    }
    function clickReserve() {
      if (mode === 'ok' || mode === 'detail-empty') { location.href = '/ticket/reservation/detail'; return; }
      if (mode === 'ambiguous') { location.href = '/ticket/reservation/detail?row=' + selected; return; }
      if (mode === 'info-modal') {
        showModal('이용 안내', '서대구정차하는 열차입니다. 도착시간을 확인하시기 바랍니다.', () => { location.href = '/ticket/reservation/detail'; });
        return;
      }
      if (mode === 'sold-out') { showModal('안내', '잔여석없음', () => {}); return; }
      if (mode === 'blocked') {
        showModal('안내 메시지', '매크로, 개발자도구 등 미허가 도구 사용 시 이용이 제한될 수 있습니다. CODE : -8002', () => {});
        return;
      }
      if (mode === 'blocked-stubborn') {
        showModal('안내 메시지', '매크로, 개발자도구 등 미허가 도구 사용 시 이용이 제한될 수 있습니다. CODE : -8002', null, true);
        return;
      }
      if (mode === 'queue') {
        document.getElementById('queue-overlay').innerHTML = '<div>대기열에서 대기 중입니다. 현재 사용자가 많아 대기 중입니다.</div>';
        setTimeout(() => {
          document.getElementById('queue-overlay').innerHTML = '';
          location.href = '/ticket/reservation/detail';
        }, 400);
        return;
      }
      if (mode === 'stalled') { /* 아무 일도 하지 않음 */ }
    }
    function showModal(title, msg, after, keepOpen) {
      const m = document.getElementById('modal');
      m.innerHTML = '<div class="layerWrap"><div role="dialog"><h1>' + title + '</h1><p>' + msg + '</p><button type="button" id="ok-btn">확인</button></div></div>';
      document.getElementById('ok-btn').addEventListener('click', () => {
        const b = document.body;
        b.dataset.blockClicks = String(Number(b.dataset.blockClicks || '0') + 1);
        if (keepOpen) return;
        m.innerHTML = '';
        if (after) after();
      });
    }
  </script>
  </body></html>`;
}

const detailHtml = `<!doctype html><html><body>
  <div>예약번호 : 1234567890</div>
  <div>결제기한 : 2026.12.27 18:30</div>
  <div>일반실 5호차 12C</div>
  <button type="button" id="pay-btn">결제하기</button>
  <script>
    document.getElementById('pay-btn').addEventListener('click', () => { fetch('/__pay'); });
  </script>
</body></html>`;

const emptyDetailHtml = `<!doctype html><html><body><div>예약 정보를 표시할 수 없습니다</div></body></html>`;

function detailFor(mode, rowParam) {
  if (mode === 'detail-empty') return emptyDetailHtml;
  if (mode === 'ambiguous' && rowParam !== '201') return emptyDetailHtml;
  return detailHtml;
}

async function openFixture(mode) {
  const page = await browser.newPage();
  let payClicks = 0;
  page.on('request', (req) => { if (req.url().includes('/__pay')) payClicks += 1; });
  await page.route('https://www.korail.com/**', (route) => {
    const url = new URL(route.request().url());
    const body = url.pathname.includes('/ticket/reservation/detail')
      ? detailFor(mode, url.searchParams.get('row'))
      : resultsHtml(mode);
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body });
  });
  await page.goto('https://www.korail.com/ticket/search/list');
  return { page, payClicks: () => payClicks };
}

describe('reserveSeat', () => {
  it('예약 상세에 도달하면 예약 정보를 반환하고 결제하기를 누르지 않는다', async () => {
    const { page, payClicks } = await openFixture('ok');
    const res = await reserveSeat(page, target);
    expect(res.reservationNo).toBe('1234567890');
    expect(res.paymentDeadline).toBe('2026.12.27 18:30');
    expect(res.seatClass).toBe('일반실');
    expect(res.seat).toBe('5호차 12C');
    expect(res.trainNo).toBe('101');
    expect(res.url).toContain('/ticket/reservation/detail');
    expect(payClicks()).toBe(0);
    await page.close();
  });
  it('안내 모달(확인)을 닫고 예매를 계속한다', async () => {
    const { page } = await openFixture('info-modal');
    const res = await reserveSeat(page, target);
    expect(res.reservationNo).toBe('1234567890');
    await page.close();
  });
  it('잔여석없음 모달이면 SEAT_TAKEN', async () => {
    const { page } = await openFixture('sold-out');
    await expect(reserveSeat(page, target)).rejects.toMatchObject({ code: 'SEAT_TAKEN' });
    await page.close();
  });
  it('차단 팝업만 뜨고 상세로 이동하지 않으면 ANTIBOT_BLOCKED', async () => {
    const { page } = await openFixture('blocked');
    await expect(reserveSeat(page, target, { timeoutMs: 6000 })).rejects.toMatchObject({ code: 'ANTIBOT_BLOCKED' });
    await page.close();
  });
  it('stopSignal이 이미 중단 상태면 STOPPED', async () => {
    const { page } = await openFixture('ok');
    await expect(reserveSeat(page, target, { stopSignal: { aborted: true } })).rejects.toMatchObject({ code: 'STOPPED' });
    await page.close();
  });
  it('예약 단계에서 대기열이 뜨면 대기 후 예약을 계속한다', async () => {
    const { page } = await openFixture('queue');
    let waiting = 0;
    let resumed = 0;
    const res = await reserveSeat(page, target, {
      onWaiting: () => { waiting += 1; },
      onResumed: () => { resumed += 1; },
    });
    expect(res.reservationNo).toBe('1234567890');
    expect(waiting).toBe(1);
    expect(resumed).toBe(1);
    await page.close();
  });
  it('사라지지 않는 차단 팝업은 3회만 누르고 ANTIBOT_BLOCKED', async () => {
    const { page } = await openFixture('blocked-stubborn');
    await expect(reserveSeat(page, target, { timeoutMs: 12000 })).rejects.toMatchObject({ code: 'ANTIBOT_BLOCKED' });
    expect(await page.locator('body').getAttribute('data-block-clicks')).toBe('3');
    await page.close();
  }, 15000);
  it('예약 중 Chrome 창이 닫히면 BROWSER_CLOSED', async () => {
    const { page } = await openFixture('stalled');
    const promise = reserveSeat(page, target, { timeoutMs: 8000 });
    await new Promise((r) => setTimeout(r, 300));
    await page.close();
    await expect(promise).rejects.toMatchObject({ code: 'BROWSER_CLOSED' });
  });
  it('예약번호가 없는 상세 페이지여도 성공은 유지하고 필드는 null이다', async () => {
    const { page } = await openFixture('detail-empty');
    const res = await reserveSeat(page, target);
    expect(res.reservationNo).toBeNull();
    expect(res.paymentDeadline).toBeNull();
    expect(res.seat).toBeNull();
    expect(res.trainNo).toBe('101');
    expect(res.url).toContain('/ticket/reservation/detail');
    await page.close();
  }, 10000);
  it('번호가 부분 일치하는 다른 열차가 앞에 있어도 정확한 열차를 예매한다', async () => {
    const { page } = await openFixture('ambiguous');
    const res = await reserveSeat(page, { ...target, train: { ...target.train, trainNo: '201' } });
    expect(res.trainNo).toBe('201');
    expect(res.reservationNo).toBe('1234567890');
    expect(res.url).toContain('row=201');
    await page.close();
  });
});

import { describe, it, expect } from 'vitest';
import { classifyTrainGroup, pickSeatClass, selectTrain, parseReservationDetail } from '../../worker/parse.mjs';

const t = (no, dep, group = 'KTX', g = true, s = false) => ({
  trainName: group, trainNo: no, trainGroupRaw: group, departTime: dep, arriveTime: '2359',
  generalAvailable: g, specialAvailable: s,
});
const criteria = {
  timeFrom: '0900', timeTo: '1800',
  trainGroups: ['ktx', 'itx_saemaeul', 'mugunghwa', 'itx_cheongchun'], seatPref: 'general_first',
};

describe('classifyTrainGroup', () => {
  it.each([
    ['KTX', 'ktx'], ['KTX-산천', 'ktx'], ['KTX-청룡', 'ktx'],
    ['ITX-청춘', 'itx_cheongchun'], ['ITX-새마을', 'itx_saemaeul'], ['새마을호', 'itx_saemaeul'],
    ['무궁화호', 'mugunghwa'], ['누리로', 'mugunghwa'], ['SRT', null],
  ])('%s: %s', (n, id) => expect(classifyTrainGroup(n)).toBe(id));
});

describe('pickSeatClass', () => {
  it('general_first: 일반실 우선, 없으면 특실', () => {
    expect(pickSeatClass({ generalAvailable: true, specialAvailable: true }, 'general_first')).toBe('일반실');
    expect(pickSeatClass({ generalAvailable: false, specialAvailable: true }, 'general_first')).toBe('특실');
    expect(pickSeatClass({ generalAvailable: false, specialAvailable: false }, 'general_first')).toBeNull();
  });
  it('general_only / special_only', () => {
    expect(pickSeatClass({ generalAvailable: true, specialAvailable: true }, 'special_only')).toBe('특실');
    expect(pickSeatClass({ generalAvailable: true, specialAvailable: false }, 'special_only')).toBeNull();
    expect(pickSeatClass({ generalAvailable: false, specialAvailable: true }, 'general_only')).toBeNull();
  });
});

describe('selectTrain', () => {
  it('조건에 맞는 행 중 출발 시각이 가장 이른 것을 고른다', () => {
    const trains = [t('103', '1200'), t('101', '0930'), t('102', '0900', 'KTX', false, true)];
    const sel = selectTrain(trains, { ...criteria, seatPref: 'general_only' });
    expect(sel.train.trainNo).toBe('101');
    expect(sel.seatClass).toBe('일반실');
  });
  it('조건에 맞는 열차가 없으면 null (예외 아님)', () => {
    expect(selectTrain([t('101', '0830')], criteria)).toBeNull();
    expect(selectTrain([t('101', '0930', 'ITX-청춘')], { ...criteria, trainGroups: ['ktx'] })).toBeNull();
    expect(selectTrain([t('101', '0930', 'KTX', false, false)], criteria)).toBeNull();
  });
  it('같은 출발 시각이면 원래 순서를 유지한다', () => {
    expect(selectTrain([t('201', '1000'), t('202', '1000')], criteria).train.trainNo).toBe('201');
  });
});

describe('parseReservationDetail', () => {
  it('예약번호, 결제기한, 좌석을 파싱한다', () => {
    const text = '예약번호 : 1234567890\n결제기한 : 2026.12.27 18:30\n일반실 5호차 12C\n결제하기';
    expect(parseReservationDetail(text)).toEqual({
      reservationNo: '1234567890', paymentDeadline: '2026.12.27 18:30', seatClass: '일반실', seat: '5호차 12C',
    });
  });
  it('문구가 없으면 모두 null', () => {
    expect(parseReservationDetail('예약 정보가 없습니다')).toEqual({
      reservationNo: null, paymentDeadline: null, seatClass: null, seat: null,
    });
  });
});

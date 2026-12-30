import { describe, it, expect } from 'vitest';
import { toHHMM, validateForm } from '../../src/validate.ts';

const form = {
  loginId: 'hong@example.com', password: 'pw', from: '서울', to: '부산', date: '2026-12-31',
  timeFrom: '09:00', timeTo: '18:00', trainGroups: ['ktx'], seatPref: 'general_first',
  passengers: '1', intervalSec: '10', maxMinutes: '120', dryRun: false,
};
const today = '2026-12-27';

describe('toHHMM', () => {
  it.each([
    ['09:00', '0900'], ['18:30', '1830'], ['24:00', '2400'],
    ['9:00', null], ['25:00', null], ['09:60', null],
  ])('%s → %s', (i, o) => expect(toHHMM(i)).toBe(o));
});

describe('validateForm', () => {
  it('유효한 폼을 HHMM 설정으로 변환한다', () => {
    const r = validateForm(form, today);
    expect(r.ok).toBe(true);
    expect(r.config.timeFrom).toBe('0900');
    expect(r.config.timeTo).toBe('1800');
    expect(r.config.passengers).toBe(1);
  });
  it.each([
    ['from==to', { to: '서울' }, 'to'],
    ['과거 날짜', { date: '2026-12-26' }, 'date'],
    ['시간 역전', { timeFrom: '18:00', timeTo: '09:00' }, 'timeTo'],
    ['열차 그룹 없음', { trainGroups: [] }, 'trainGroups'],
    ['인원 0', { passengers: '0' }, 'passengers'],
    ['인원 10', { passengers: '10' }, 'passengers'],
    ['간격 4초', { intervalSec: '4' }, 'intervalSec'],
    ['최대 시간 0', { maxMinutes: '0' }, 'maxMinutes'],
    ['빈 비밀번호', { password: '' }, 'password'],
  ])('%s → %s 오류', (_label, patch, key) => {
    const r = validateForm({ ...form, ...patch }, today);
    expect(r.ok).toBe(false);
    expect(r.errors[key]).toBeTruthy();
  });
});

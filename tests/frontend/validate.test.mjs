import { describe, it, expect } from 'vitest';
import { toHHMM, validateForm, MAX_CONDITIONS } from '../../src/validate.ts';

const cond = (over = {}) => ({
  id: 'c1', from: '서울', to: '부산', date: '2026-12-31', timeFrom: '09:00', timeTo: '18:00',
  trainGroups: ['ktx'], seatPref: 'general_first', ...over,
});

describe('validateForm: 숫자만 입력', () => {
  it('시각을 1500처럼 숫자만 적어도 1500으로 변환한다', () => {
    const r = validateForm({ ...form, conditions: [cond({ timeFrom: '0900', timeTo: '1500' }), cond({ id: 'c2', to: '대전' })] }, today);
    expect(r.ok).toBe(true);
    expect(r.config.conditions[0].timeFrom).toBe('0900');
    expect(r.config.conditions[0].timeTo).toBe('1500');
  });
});
const form = {
  loginId: 'hong@example.com', password: 'pw', passengers: '1', intervalSec: '10', maxMinutes: '120',
  dryRun: false, conditions: [cond(), cond({ id: 'c2', to: '대전' })],
};
const today = '2026-12-27';

describe('toHHMM', () => {
  it.each([
    ['09:00', '0900'], ['18:30', '1830'], ['24:00', '2400'],
    ['9:00', null], ['25:00', null], ['09:60', null],
  ])('%s: %s', (i, o) => expect(toHHMM(i)).toBe(o));
  it('allow2400=false면 24:00을 거부한다', () => {
    expect(toHHMM('24:00', false)).toBeNull();
    expect(toHHMM('24:00', true)).toBe('2400');
    expect(toHHMM('23:59', false)).toBe('2359');
  });
});

describe('validateForm: timeFrom 24:00', () => {
  it('timeFrom의 24:00은 timeFrom 오류로 표시한다', () => {
    const r = validateForm({ ...form, conditions: [cond({ timeFrom: '24:00', timeTo: '24:00' }), cond({ id: 'c2', to: '대전' })] }, today);
    expect(r.ok).toBe(false);
    expect(r.errors['c0.timeFrom']).toBeTruthy();
  });
});

describe('validateForm (다중 조건)', () => {
  it('조건 배열을 HHMM 설정으로 변환한다', () => {
    const r = validateForm(form, today);
    expect(r.ok).toBe(true);
    expect(r.config.conditions).toHaveLength(2);
    expect(r.config.conditions[1]).toMatchObject({ id: 'c2', to: '대전', timeFrom: '0900', timeTo: '1800' });
    expect(r.config.passengers).toBe(1);
    expect(r.config.conditions[0]).not.toHaveProperty('timeFrom', '09:00');
  });
  it.each([
    ['조건 없음', { conditions: [] }, 'conditions'],
    ['조건 6개', { conditions: Array.from({ length: MAX_CONDITIONS + 1 }, (_, i) => cond({ id: `c${i + 1}` })) }, 'conditions'],
    ['조건 id 중복', { conditions: [cond({ id: 'x' }), cond({ id: 'x', to: '대전' })] }, 'conditions'],
    ['빈 비밀번호', { password: '' }, 'password'],
    ['인원 0', { passengers: '0' }, 'passengers'],
    ['인원 10', { passengers: '10' }, 'passengers'],
    ['간격 4초', { intervalSec: '4' }, 'intervalSec'],
    ['최대 시간 0', { maxMinutes: '0' }, 'maxMinutes'],
  ])('%s: %s 오류', (_label, patch, key) => {
    const r = validateForm({ ...form, ...patch }, today);
    expect(r.ok).toBe(false);
    expect(r.errors[key]).toBeTruthy();
  });
  it.each([
    ['from==to', { to: '서울' }, 'c0.to'],
    ['과거 날짜', { date: '2026-12-26' }, 'c0.date'],
    ['시간 역전', { timeFrom: '18:00', timeTo: '09:00' }, 'c0.timeTo'],
    ['열차 그룹 없음', { trainGroups: [] }, 'c0.trainGroups'],
  ])('조건 오류: %s: %s', (_label, over, key) => {
    const r = validateForm({ ...form, conditions: [cond(over), cond({ id: 'c2', to: '대전' })] }, today);
    expect(r.ok).toBe(false);
    expect(r.errors[key]).toBeTruthy();
  });
});

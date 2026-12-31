import { describe, it, expect } from 'vitest';
import { normalizeConfig, MIN_INTERVAL_SEC, MAX_CONDITIONS } from '../../worker/config.mjs';
import { validConfig, validCondition } from './fixtures.mjs';

const cond = (over = {}) => ({ ...validCondition, ...over });

function expectConfigError(patch) {
  try {
    normalizeConfig({ ...validConfig, ...patch });
    expect.fail('ConfigError가 발생해야 한다');
  } catch (e) {
    expect(e.code).toBe('INVALID_CONFIG');
  }
}

function expectConditionError(over) {
  try {
    normalizeConfig({ ...validConfig, conditions: [cond(over)] });
    expect.fail('ConfigError가 발생해야 한다');
  } catch (e) {
    expect(e.code).toBe('INVALID_CONFIG');
  }
}

describe('normalizeConfig (다중 조건)', () => {
  it('유효한 설정을 정규화한다', () => {
    const c = normalizeConfig({
      ...validConfig, loginId: ' hong@example.com ', dryRun: undefined,
      conditions: [cond({ from: ' 서울 ' }), cond({ id: 'c2', to: '대전' })],
    });
    expect(c.loginId).toBe('hong@example.com');
    expect(c.dryRun).toBe(false);
    expect(c.conditions).toHaveLength(2);
    expect(c.conditions[0].from).toBe('서울');
    expect(c.conditions[1]).toMatchObject({ id: 'c2', to: '대전', seatPref: 'general_first' });
  });
  it.each([
    ['조건 없음', { conditions: [] }],
    ['조건 6개', { conditions: Array.from({ length: MAX_CONDITIONS + 1 }, (_, i) => cond({ id: `c${i + 1}` })) }],
    ['조건 id 중복', { conditions: [cond({ id: 'dup' }), cond({ id: 'dup', to: '대전' })] }],
    ['조건 id 공백', { conditions: [cond({ id: '  ' })] }],
    ['조건 id 33자', { conditions: [cond({ id: 'a'.repeat(33) })] }],
    ['인원 0', { passengers: 0 }],
    ['인원 10', { passengers: 10 }],
    ['간격 5초 미만', { intervalSec: MIN_INTERVAL_SEC - 1 }],
    ['최대 시간 0', { maxMinutes: 0 }],
    ['빈 아이디', { loginId: '  ' }],
  ])('%s → INVALID_CONFIG', (_label, patch) => expectConfigError(patch));
  it('조건 id 길이는 유니코드 코드포인트로 센다', () => {
    const ok = normalizeConfig({ ...validConfig, conditions: [cond({ id: '😀'.repeat(17) })] });
    expect(ok.conditions[0].id).toBe('😀'.repeat(17));
    expectConfigError({ conditions: [cond({ id: '😀'.repeat(33) })] });
  });
  it.each([
    ['출발=도착', { to: '서울' }],
    ['잘못된 날짜', { date: '2026-02-30' }],
    ['시간 범위 역전', { timeFrom: '1800', timeTo: '0900' }],
    ['timeTo 2401', { timeTo: '2401' }],
    ['timeFrom 2400', { timeFrom: '2400', timeTo: '2400' }],
    ['모르는 열차 그룹', { trainGroups: ['srt'] }],
    ['빈 열차 그룹', { trainGroups: [] }],
    ['모르는 좌석 선호', { seatPref: 'any' }],
  ])('조건: %s → INVALID_CONFIG', (_label, over) => expectConditionError(over));
});

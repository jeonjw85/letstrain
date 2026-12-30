import { describe, it, expect } from 'vitest';
import { normalizeConfig, MIN_INTERVAL_SEC } from '../../worker/config.mjs';
import { validConfig } from './fixtures.mjs';

function expectConfigError(patch) {
  try {
    normalizeConfig({ ...validConfig, ...patch });
    expect.fail('ConfigError가 발생해야 한다');
  } catch (e) {
    expect(e.code).toBe('INVALID_CONFIG');
  }
}

describe('normalizeConfig', () => {
  it('유효한 설정을 정규화한다', () => {
    const c = normalizeConfig({ ...validConfig, from: ' 서울 ', dryRun: undefined });
    expect(c.from).toBe('서울');
    expect(c.dryRun).toBe(false);
  });
  it.each([
    ['출발=도착', { from: '부산', to: '부산' }],
    ['존재하지 않는 날짜', { date: '2026-02-30' }],
    ['시간 범위 역전', { timeFrom: '1800', timeTo: '0900' }],
    ['timeTo 2401', { timeTo: '2401' }],
    ['timeFrom 2400', { timeFrom: '2400', timeTo: '2400' }],
    ['모르는 열차 그룹', { trainGroups: ['srt'] }],
    ['빈 열차 그룹', { trainGroups: [] }],
    ['인원 0', { passengers: 0 }],
    ['인원 10', { passengers: 10 }],
    ['간격 5초 미만', { intervalSec: MIN_INTERVAL_SEC - 1 }],
    ['최대 시간 0', { maxMinutes: 0 }],
    ['모르는 좌석 선호', { seatPref: 'any' }],
    ['빈 아이디', { loginId: '  ' }],
  ])('%s → INVALID_CONFIG', (_label, patch) => expectConfigError(patch));
});

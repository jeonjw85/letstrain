import { describe, it, expect } from 'vitest';
import { statusLabel, conditionStatusLabel, formatElapsed } from '../../src/format.ts';

describe('format', () => {
  it('전체 상태 라벨을 한국어로 바꾼다', () => {
    expect(statusLabel('running')).toBe('감시 중');
    expect(statusLabel('completed')).toBe('완료');
    expect(statusLabel('idle')).toBe('대기');
    expect(statusLabel('unknown')).toBe('unknown');
  });
  it('조건 상태 라벨을 한국어로 바꾼다', () => {
    expect(conditionStatusLabel('polling')).toBe('재조회 중');
    expect(conditionStatusLabel('reserved')).toBe('예약 완료');
    expect(conditionStatusLabel('timeout')).toBe('시간 초과');
    expect(conditionStatusLabel('pending')).toBe('대기');
    expect(conditionStatusLabel('completed')).toBe('조회 완료');
  });
  it('경과 시간을 포맷한다', () => {
    expect(formatElapsed(0)).toBe('0초');
    expect(formatElapsed(65)).toBe('1분 5초');
  });
});

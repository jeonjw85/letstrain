import { describe, it, expect } from 'vitest';
import { statusLabel, formatElapsed } from '../../src/format.ts';

describe('format', () => {
  it('상태 라벨을 한국어로 바꾼다', () => {
    expect(statusLabel('polling')).toBe('좌석 재조회 중');
    expect(statusLabel('reserved')).toBe('완료');
    expect(statusLabel('unknown')).toBe('unknown');
  });
  it('경과 시간을 포맷한다', () => {
    expect(formatElapsed(0)).toBe('0초');
    expect(formatElapsed(65)).toBe('1분 5초');
  });
});

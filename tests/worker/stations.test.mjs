import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { transformStationData } from '../../scripts/update-stations.mjs';

describe('stations', () => {
  it('stns.stn 배열을 {code,name}으로 변환해 이름순 정렬한다', () => {
    const out = transformStationData({
      stns: { stn: [{ stn_cd: '0020', stn_nm: '용산' }, { stn_cd: '0001', stn_nm: '가평' }] },
    });
    expect(out).toEqual([{ code: '0001', name: '가평' }, { code: '0020', name: '용산' }]);
  });
  it('번들된 stations.json이 존재하고 서울역을 포함한다', () => {
    const list = JSON.parse(readFileSync(new URL('../../data/stations.json', import.meta.url), 'utf8'));
    expect(list.length).toBeGreaterThan(150);
    expect(list.some((s) => s.name === '서울')).toBe(true);
  });
});

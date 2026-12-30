import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const STATION_DATA_URL = 'https://www.korail.com/public/st_info/station_data.json';

export function transformStationData(obj) {
  const list = obj?.stns?.stn;
  if (!Array.isArray(list)) throw new Error('역 목록 형식이 예상과 다릅니다.');
  return list
    .map((s) => ({ code: String(s.stn_cd), name: String(s.stn_nm) }))
    .filter((s) => s.code && s.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const res = await fetch(STATION_DATA_URL);
  if (!res.ok) throw new Error(`역 목록을 가져오지 못했습니다: HTTP ${res.status}`);
  const data = await res.json();
  const stations = transformStationData(data);
  const outPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'stations.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(stations, null, 2));
  console.log(`저장 완료: ${outPath} (${stations.length}개 역)`);
}

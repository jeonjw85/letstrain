export const validCondition = {
  id: 'c1', from: '서울', to: '부산', date: '2026-12-31',
  timeFrom: '0900', timeTo: '1800',
  trainGroups: ['ktx', 'itx_saemaeul', 'mugunghwa', 'itx_cheongchun'],
  seatPref: 'general_first',
};
export const validConfig = {
  loginId: 'hong@example.com', password: 'pw',
  passengers: 1, intervalSec: 10, maxMinutes: 120, dryRun: false,
  conditions: [validCondition],
};

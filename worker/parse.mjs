export const SEAT_CLASS_GENERAL = '일반실';
export const SEAT_CLASS_SPECIAL = '특실';

export function classifyTrainGroup(name) {
  if (typeof name !== 'string') return null;
  if (name.includes('ITX-청춘') || name.includes('ITX청춘')) return 'itx_cheongchun';
  if (name.includes('ITX-새마을') || name.includes('새마을')) return 'itx_saemaeul';
  if (name.includes('무궁화') || name.includes('누리로')) return 'mugunghwa';
  if (name.includes('KTX')) return 'ktx';
  return null;
}

export function pickSeatClass(train, seatPref) {
  if (!train) return null;
  const general = Boolean(train.generalAvailable);
  const special = Boolean(train.specialAvailable);
  if (seatPref === 'general_first') {
    if (general) return SEAT_CLASS_GENERAL;
    if (special) return SEAT_CLASS_SPECIAL;
    return null;
  }
  if (seatPref === 'general_only') return general ? SEAT_CLASS_GENERAL : null;
  if (seatPref === 'special_only') return special ? SEAT_CLASS_SPECIAL : null;
  return null;
}

export function selectTrain(trains, criteria) {
  if (!Array.isArray(trains)) return null;
  const from = Number(criteria.timeFrom);
  const to = Number(criteria.timeTo);
  const groups = new Set(criteria.trainGroups || []);
  const candidates = [];
  trains.forEach((train, index) => {
    const depart = Number(train.departTime);
    if (!Number.isFinite(depart) || depart < from || depart > to) return;
    const group = classifyTrainGroup(train.trainGroupRaw);
    if (!group || !groups.has(group)) return;
    const seatClass = pickSeatClass(train, criteria.seatPref);
    if (!seatClass) return;
    candidates.push({ train, seatClass, index, depart });
  });
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => (a.depart - b.depart) || (a.index - b.index));
  const best = candidates[0];
  return { train: best.train, seatClass: best.seatClass };
}

export function parseReservationDetail(text) {
  const safe = typeof text === 'string' ? text : '';
  const reservation = safe.match(/예약번호\s*[:：]?\s*([0-9]{8,})/);
  const deadline = safe.match(
    /결제기한\s*[:：]?\s*([0-9]{4}[.\-/][0-9]{1,2}[.\-/][0-9]{1,2}(?:\s*\([^)]*\))?\s*[0-9]{1,2}:[0-9]{2})/
  );
  const seat = safe.match(/(일반실|특실)\s*(\d+\s*호차\s*[0-9A-Za-z]+)/);
  return {
    reservationNo: reservation ? reservation[1] : null,
    paymentDeadline: deadline ? deadline[1].trim() : null,
    seatClass: seat ? seat[1] : null,
    seat: seat ? seat[2].replace(/\s+/g, ' ').trim() : null,
  };
}

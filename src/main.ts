import './styles.css';
import {
  getStations, getStatus, startJob, stopJob, subscribeEvents,
  type ConditionSnapshot, type ConditionSummary, type LogEntry, type Reservation,
  type ServerEvent, type Snapshot,
} from './api';
import { conditionStatusLabel, formatElapsed, statusLabel } from './format';
import {
  MAX_CONDITIONS, SEAT_PREF_OPTIONS, TRAIN_GROUP_OPTIONS, validateForm,
  type ConditionFormValues, type FormValues, type SeatPref, type StartConfig,
} from './validate';

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const input = (id: string): HTMLInputElement => document.getElementById(id) as HTMLInputElement;

const loginIdEl = input('loginId');
const passwordEl = input('password');
const passengersEl = input('passengers');
const intervalEl = input('intervalSec');
const maxMinutesEl = input('maxMinutes');
const dryRunEl = input('dryRun');
const conditionsEl = $('conditions');
const addConditionBtn = input('addConditionBtn');
const startBtn = input('startBtn');
const stopBtn = input('stopBtn');
const formErrorsEl = $('formErrors');
const statusBadgeEl = $('statusBadge');
const elapsedEl = $('elapsed');
const statusDetailEl = $('statusDetail');
const errorBannerEl = $('errorBanner');
const conditionStatusListEl = $('conditionStatusList');
const logListEl = $('logList');
const stationsEl = $('stations');

const ACTIVE_STATES = ['launching', 'logging_in', 'searching', 'waiting_queue', 'running'];
const MAX_LOGS = 500;

interface ConditionCard {
  id: string;
  el: HTMLElement;
  removeBtn: HTMLButtonElement;
}

const conditionCards: ConditionCard[] = [];
let nextConditionSeq = 1;
let startedAt: number | null = null;
let timerId: number | null = null;

const pad = (n: number) => String(n).padStart(2, '0');

function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function nowTime(): string {
  const d = new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatHHMM(t: string): string {
  return /^\d{4}$/.test(t) ? `${t.slice(0, 2)}:${t.slice(2)}` : t;
}

function formatSummary(c: ConditionSummary): string {
  return `${c.from} → ${c.to} · ${c.date} ${formatHHMM(c.timeFrom)}~${formatHHMM(c.timeTo)}`;
}

// ---------- 조건 카드 ----------

function createConditionCard(): void {
  if (conditionCards.length >= MAX_CONDITIONS) return;
  const id = `c${nextConditionSeq}`;
  nextConditionSeq += 1;
  const el = document.createElement('div');
  el.className = 'condition-card';
  el.dataset.conditionId = id;
  el.innerHTML = `
    <div class="condition-head">
      <strong class="condition-title"></strong>
      <button type="button" class="btn-remove condition-remove">삭제</button>
    </div>
    <div class="grid three">
      <label>출발역
        <input type="text" data-field="from" list="stations" placeholder="예: 서울" />
        <span class="field-error" data-cond-error="from"></span>
      </label>
      <label>도착역
        <input type="text" data-field="to" list="stations" placeholder="예: 부산" />
        <span class="field-error" data-cond-error="to"></span>
      </label>
      <label>출발일
        <input type="date" data-field="date" />
        <span class="field-error" data-cond-error="date"></span>
      </label>
    </div>
    <div class="grid three">
      <label>출발 시각 (부터)
        <input type="text" data-field="timeFrom" value="00:00" placeholder="09:00" />
        <span class="field-error" data-cond-error="timeFrom"></span>
      </label>
      <label>출발 시각 (까지)
        <input type="text" data-field="timeTo" value="24:00" placeholder="18:00" />
        <span class="field-error" data-cond-error="timeTo"></span>
      </label>
    </div>
    <fieldset class="group">
      <legend>열차 종류</legend>
      <div class="chips" data-train-groups></div>
      <span class="field-error" data-cond-error="trainGroups"></span>
    </fieldset>
    <fieldset class="group">
      <legend>좌석 선호</legend>
      <div class="chips" data-seat-prefs></div>
    </fieldset>
  `;

  const dateInput = el.querySelector<HTMLInputElement>('[data-field="date"]')!;
  dateInput.value = todayISO();
  dateInput.min = todayISO();

  const tgWrap = el.querySelector<HTMLElement>('[data-train-groups]')!;
  for (const opt of TRAIN_GROUP_OPTIONS) {
    const label = document.createElement('label');
    label.className = 'chip';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = opt.id;
    cb.checked = true;
    cb.dataset.trainGroup = '1';
    label.append(cb, document.createTextNode(opt.label));
    tgWrap.appendChild(label);
  }

  const spWrap = el.querySelector<HTMLElement>('[data-seat-prefs]')!;
  for (const opt of SEAT_PREF_OPTIONS) {
    const label = document.createElement('label');
    label.className = 'chip';
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = `seatPref-${id}`;
    radio.value = opt.id;
    radio.checked = opt.id === 'general_first';
    radio.dataset.seatPref = '1';
    label.append(radio, document.createTextNode(opt.label));
    spWrap.appendChild(label);
  }

  const card: ConditionCard = { id, el, removeBtn: el.querySelector<HTMLButtonElement>('.condition-remove')! };
  card.removeBtn.addEventListener('click', () => removeConditionCard(card));
  conditionsEl.appendChild(el);
  conditionCards.push(card);
  refreshConditionTitlesAndButtons();
}

function refreshConditionTitlesAndButtons(): void {
  conditionCards.forEach((card, index) => {
    const title = card.el.querySelector<HTMLElement>('.condition-title');
    if (title) title.textContent = `조건 ${index + 1}`;
    card.removeBtn.disabled = conditionCards.length <= 1;
  });
  addConditionBtn.disabled = conditionCards.length >= MAX_CONDITIONS;
}

function removeConditionCard(card: ConditionCard): void {
  if (conditionCards.length <= 1) return;
  const idx = conditionCards.indexOf(card);
  if (idx < 0) return;
  conditionCards.splice(idx, 1);
  card.el.remove();
  refreshConditionTitlesAndButtons();
  clearFormErrors();
}

function collectCondition(card: ConditionCard): ConditionFormValues {
  const field = (name: string) => card.el.querySelector<HTMLInputElement>(`[data-field="${name}"]`)!;
  const trainGroups = [...card.el.querySelectorAll<HTMLInputElement>('input[data-train-group]:checked')].map((el) => el.value);
  const seatPref = card.el.querySelector<HTMLInputElement>('input[data-seat-pref]:checked')?.value ?? 'general_first';
  return {
    id: card.id,
    from: field('from').value,
    to: field('to').value,
    date: field('date').value,
    timeFrom: field('timeFrom').value,
    timeTo: field('timeTo').value,
    trainGroups,
    seatPref: seatPref as SeatPref,
  };
}

function collectForm(): FormValues {
  return {
    loginId: loginIdEl.value,
    password: passwordEl.value,
    passengers: passengersEl.value,
    intervalSec: intervalEl.value,
    maxMinutes: maxMinutesEl.value,
    dryRun: dryRunEl.checked,
    conditions: conditionCards.map(collectCondition),
  };
}

function clearFormErrors(): void {
  formErrorsEl.textContent = '';
  document.querySelectorAll<HTMLElement>('[data-error-for]').forEach((el) => { el.textContent = ''; });
  document.querySelectorAll<HTMLElement>('[data-cond-error]').forEach((el) => { el.textContent = ''; });
}

function showFormErrors(errors: Record<string, string>): void {
  for (const [key, message] of Object.entries(errors)) {
    const condMatch = /^c(\d+)\.(.+)$/.exec(key);
    if (condMatch) {
      const card = conditionCards[Number(condMatch[1])];
      const span = card?.el.querySelector<HTMLElement>(`[data-cond-error="${condMatch[2]}"]`);
      if (span) span.textContent = message;
    } else {
      const el = document.querySelector<HTMLElement>(`[data-error-for="${key}"]`);
      if (el) el.textContent = message;
    }
  }
  formErrorsEl.textContent = '입력값을 확인해 주세요.';
}

// ---------- 진행/결과 표시 ----------

function setBadge(state: string, detail = ''): void {
  statusBadgeEl.textContent = statusLabel(state);
  statusBadgeEl.className = `badge badge-${state}`;
  statusDetailEl.textContent = detail;
}

function stopTimer(): void {
  if (timerId !== null) {
    window.clearInterval(timerId);
    timerId = null;
  }
}

function startTimer(): void {
  stopTimer();
  timerId = window.setInterval(() => {
    if (startedAt !== null) elapsedEl.textContent = formatElapsed((Date.now() - startedAt) / 1000);
  }, 500);
}

function setRunning(running: boolean): void {
  startBtn.disabled = running;
  stopBtn.disabled = !running;
  if (running) {
    if (startedAt === null) startedAt = Date.now();
    startTimer();
  } else {
    stopTimer();
  }
}

function appendLog(entry: LogEntry): void {
  const li = document.createElement('li');
  li.className = `log-item log-${entry.level}`;
  li.textContent = `${entry.time} [${entry.level}] ${entry.message}`;
  logListEl.appendChild(li);
  while (logListEl.children.length > MAX_LOGS) logListEl.removeChild(logListEl.firstChild as Node);
  logListEl.scrollTop = logListEl.scrollHeight;
}

function showError(code: string, message: string): void {
  errorBannerEl.hidden = false;
  errorBannerEl.textContent = `[${code}] ${message}`;
}

function ensureConditionStatusCard(cond: { id: string; summary: ConditionSummary }): HTMLElement {
  let card = conditionStatusListEl.querySelector<HTMLElement>(`[data-status-condition="${cond.id}"]`);
  if (!card) {
    card = document.createElement('div');
    card.className = 'condition-status-card';
    card.dataset.statusCondition = cond.id;
    card.innerHTML = `
      <div class="cs-head">
        <span class="cs-summary"></span>
        <span class="badge cs-badge"></span>
      </div>
      <p class="cs-detail detail"></p>
      <div class="cs-result result" hidden></div>
      <div class="cs-error banner error" hidden></div>
    `;
    conditionStatusListEl.appendChild(card);
  }
  card.querySelector<HTMLElement>('.cs-summary')!.textContent = formatSummary(cond.summary);
  return card;
}

function renderConditionResult(card: HTMLElement, result: Reservation | null): void {
  const box = card.querySelector<HTMLElement>('.cs-result')!;
  if (!result) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  box.hidden = false;
  box.replaceChildren();
  const h = document.createElement('h4');
  h.textContent = '예약 완료 (미결제)';
  const dl = document.createElement('dl');
  const rows: [string, string][] = [
    ['열차', `${result.trainName} ${result.trainNo} · ${formatHHMM(result.departTime)} → ${formatHHMM(result.arriveTime)}`],
    ['좌석', result.seat ? `${result.seatClass} ${result.seat}` : result.seatClass],
    ['예약번호', result.reservationNo ?? '-'],
    ['결제기한', result.paymentDeadline ?? '-'],
  ];
  for (const [k, v] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    dl.append(dt, dd);
  }
  const p = document.createElement('p');
  p.className = 'notice';
  p.textContent = 'Chrome 창에서 결제를 진행하세요. 이 앱은 결제를 자동으로 하지 않습니다.';
  box.append(h, dl, p);
}

function updateConditionStatus(cond: ConditionSnapshot): void {
  const card = ensureConditionStatusCard(cond);
  const badge = card.querySelector<HTMLElement>('.cs-badge')!;
  badge.textContent = conditionStatusLabel(cond.state);
  badge.className = `badge cs-badge badge-${cond.state}`;
  card.querySelector<HTMLElement>('.cs-detail')!.textContent = cond.detail ?? '';
  renderConditionResult(card, cond.result);
  const errEl = card.querySelector<HTMLElement>('.cs-error')!;
  if (cond.error) {
    errEl.hidden = false;
    errEl.textContent = `[${cond.error.code}] ${cond.error.message}`;
  } else {
    errEl.hidden = true;
    errEl.textContent = '';
  }
}

function initConditionStatusesFromConfig(config: StartConfig): void {
  conditionStatusListEl.replaceChildren();
  for (const cond of config.conditions) {
    updateConditionStatus({
      id: cond.id,
      summary: {
        from: cond.from, to: cond.to, date: cond.date, timeFrom: cond.timeFrom, timeTo: cond.timeTo,
        trainGroups: cond.trainGroups, seatPref: cond.seatPref,
      },
      state: 'pending', detail: null, result: null, error: null,
    });
  }
}

function restore(snapshot: Snapshot): void {
  logListEl.replaceChildren();
  for (const log of snapshot.logs) appendLog(log);
  setBadge(snapshot.state, snapshot.detail ?? '');
  errorBannerEl.hidden = true;
  errorBannerEl.textContent = '';
  if (snapshot.error) showError(snapshot.error.code, snapshot.error.message);
  conditionStatusListEl.replaceChildren();
  for (const cond of snapshot.conditions) updateConditionStatus(cond);
  if (snapshot.running) {
    if (startedAt === null) startedAt = Date.now();
    setRunning(true);
  } else {
    startedAt = null;
    setRunning(false);
  }
}

function findStatusCard(id: string): HTMLElement | null {
  for (const el of conditionStatusListEl.querySelectorAll<HTMLElement>('.condition-status-card')) {
    if (el.dataset.statusCondition === id) return el;
  }
  return null;
}

let resyncing = false;

async function resyncFromServer(): Promise<void> {
  if (resyncing) return;
  resyncing = true;
  try {
    restore(await getStatus());
  } catch {
    // 다음 이벤트나 재연결에서 다시 시도한다.
  } finally {
    resyncing = false;
  }
}

function handleEvent(ev: ServerEvent): void {
  if (ev.type === 'snapshot') {
    restore(ev.snapshot);
    return;
  }
  if (ev.type === 'state') {
    setBadge(ev.state, ev.detail ?? '');
    if (ACTIVE_STATES.includes(ev.state)) {
      // 다른 기기에서 시작된 작업 등으로 조건 카드가 없으면 서버 스냅샷으로 동기화한다.
      if (conditionStatusListEl.children.length === 0) void resyncFromServer();
      if (startedAt === null) startedAt = Date.now();
      setRunning(true);
    } else {
      setRunning(false);
    }
    return;
  }
  if (ev.type === 'condition') {
    const card = findStatusCard(ev.conditionId);
    if (!card) {
      void resyncFromServer();
      return;
    }
    const badge = card.querySelector<HTMLElement>('.cs-badge')!;
    badge.textContent = conditionStatusLabel(ev.state);
    badge.className = `badge cs-badge badge-${ev.state}`;
    card.querySelector<HTMLElement>('.cs-detail')!.textContent = ev.detail ?? '';
    if (ev.state === 'error') {
      const errEl = card.querySelector<HTMLElement>('.cs-error')!;
      errEl.hidden = false;
      errEl.textContent = ev.detail ?? '조건 처리 중 오류가 발생했습니다.';
    }
    return;
  }
  if (ev.type === 'result') {
    const card = findStatusCard(ev.conditionId);
    if (!card) {
      void resyncFromServer();
      return;
    }
    renderConditionResult(card, ev.reservation);
    return;
  }
  if (ev.type === 'log') {
    appendLog({ time: nowTime(), level: ev.level, message: ev.message });
    return;
  }
  if (ev.type === 'error') {
    showError(ev.code, ev.message);
  }
}

// ---------- 동작 ----------

async function onStart(): Promise<void> {
  clearFormErrors();
  const result = validateForm(collectForm(), todayISO());
  if (!result.ok) {
    showFormErrors(result.errors);
    return;
  }
  logListEl.replaceChildren();
  errorBannerEl.hidden = true;
  errorBannerEl.textContent = '';
  elapsedEl.textContent = '0초';
  initConditionStatusesFromConfig(result.config);
  startedAt = Date.now();
  setRunning(true);
  setBadge('launching', '시작 중...');
  try {
    await startJob(result.config);
    try {
      restore(await getStatus());
    } catch {
      // SSE 이벤트로 곧 갱신된다.
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    try {
      // 409(이미 작업 중) 등 서버 상태가 다르면 서버 스냅샷으로 맞춘다.
      restore(await getStatus());
      showError('START_FAILED', message);
    } catch {
      setRunning(false);
      setBadge('error', message);
      showError('START_FAILED', message);
    }
  }
}

async function onStop(): Promise<void> {
  try {
    await stopJob();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    showError('STOP_FAILED', message);
  }
}

async function init(): Promise<void> {
  createConditionCard();
  addConditionBtn.addEventListener('click', () => createConditionCard());
  startBtn.addEventListener('click', () => { void onStart(); });
  stopBtn.addEventListener('click', () => { void onStop(); });

  subscribeEvents(handleEvent);

  try {
    const stations = await getStations();
    for (const station of stations) {
      const option = document.createElement('option');
      option.value = station.name;
      stationsEl.appendChild(option);
    }
  } catch (err) {
    console.error('역 목록 로드 실패', err);
  }
}

void init();

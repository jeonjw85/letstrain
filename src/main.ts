import './styles.css';
import {
  getStations, getStatus, onWorkerEvent, startSearch, stopSearch,
  type ConfigSummary, type LogEntry, type Reservation, type Snapshot, type WorkerEvent,
} from './api';
import { formatElapsed, statusLabel } from './format';
import {
  SEAT_PREF_OPTIONS, TRAIN_GROUP_OPTIONS, validateForm,
  type FormValues, type SeatPref, type StartConfig,
} from './validate';

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const input = (id: string): HTMLInputElement => document.getElementById(id) as HTMLInputElement;

const loginIdEl = input('loginId');
const passwordEl = input('password');
const fromEl = input('from');
const toEl = input('to');
const dateEl = input('date');
const timeFromEl = input('timeFrom');
const timeToEl = input('timeTo');
const passengersEl = input('passengers');
const intervalEl = input('intervalSec');
const maxMinutesEl = input('maxMinutes');
const dryRunEl = input('dryRun');
const trainGroupsEl = $('trainGroups');
const seatPrefEl = $('seatPref');
const startBtn = input('startBtn');
const stopBtn = input('stopBtn');
const formErrorsEl = $('formErrors');
const statusBadgeEl = $('statusBadge');
const elapsedEl = $('elapsed');
const querySummaryEl = $('querySummary');
const statusDetailEl = $('statusDetail');
const errorBannerEl = $('errorBanner');
const resultCardEl = $('resultCard');
const logListEl = $('logList');
const stationsEl = $('stations');

const ACTIVE_STATES = ['launching', 'logging_in', 'searching', 'polling', 'waiting_queue', 'reserving'];
const MAX_LOGS = 500;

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

type SummaryLike = Pick<ConfigSummary, 'from' | 'to' | 'date' | 'timeFrom' | 'timeTo' | 'passengers' | 'dryRun'>;

function formatSummary(c: SummaryLike): string {
  return `${c.from} → ${c.to} · ${c.date} ${formatHHMM(c.timeFrom)}~${formatHHMM(c.timeTo)} · 어른 ${c.passengers}명${c.dryRun ? ' · 조회만 테스트' : ''}`;
}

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

function setRunning(value: boolean): void {
  startBtn.disabled = value;
  stopBtn.disabled = !value;
  if (value) {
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

function showResult(r: Reservation): void {
  resultCardEl.hidden = false;
  $('resTrain').textContent = `${r.trainName} ${r.trainNo} · ${formatHHMM(r.departTime)} → ${formatHHMM(r.arriveTime)}`;
  $('resSeat').textContent = r.seat ? `${r.seatClass} ${r.seat}` : r.seatClass;
  $('resNo').textContent = r.reservationNo ?? '-';
  $('resDeadline').textContent = r.paymentDeadline ?? '-';
}

function showError(code: string, message: string): void {
  errorBannerEl.hidden = false;
  errorBannerEl.textContent = `[${code}] ${message}`;
}

function resetRun(): void {
  logListEl.replaceChildren();
  resultCardEl.hidden = true;
  errorBannerEl.hidden = true;
  errorBannerEl.textContent = '';
  startedAt = Date.now();
  elapsedEl.textContent = '0초';
}

function handleEvent(ev: WorkerEvent): void {
  if (ev.type === 'state') {
    setBadge(ev.state, ev.detail ?? '');
    if (ACTIVE_STATES.includes(ev.state)) {
      setRunning(true);
    } else {
      setRunning(false);
    }
  } else if (ev.type === 'log') {
    appendLog({ time: nowTime(), level: ev.level, message: ev.message });
  } else if (ev.type === 'result') {
    showResult(ev.reservation);
  } else if (ev.type === 'error') {
    showError(ev.code, ev.message);
  }
}

function restore(s: Snapshot): void {
  for (const log of s.logs) appendLog(log);
  setBadge(s.state, s.detail ?? '');
  if (s.result) showResult(s.result);
  if (s.error) showError(s.error.code, s.error.message);
  if (s.configSummary) querySummaryEl.textContent = formatSummary(s.configSummary);
  if (s.running) {
    startedAt = Date.now();
    setRunning(true);
  } else {
    startedAt = null;
    setRunning(false);
  }
}

function clearFormErrors(): void {
  formErrorsEl.textContent = '';
  document.querySelectorAll<HTMLElement>('[data-error-for]').forEach((el) => { el.textContent = ''; });
}

function showFormErrors(errors: Record<string, string>): void {
  for (const [key, message] of Object.entries(errors)) {
    const el = document.querySelector<HTMLElement>(`[data-error-for="${key}"]`);
    if (el) el.textContent = message;
  }
  formErrorsEl.textContent = '입력값을 확인해 주세요.';
}

function collectForm(): FormValues {
  const trainGroups = [...trainGroupsEl.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked')].map((el) => el.value);
  const seatPrefElChecked = seatPrefEl.querySelector<HTMLInputElement>('input[type="radio"]:checked');
  return {
    loginId: loginIdEl.value,
    password: passwordEl.value,
    from: fromEl.value,
    to: toEl.value,
    date: dateEl.value,
    timeFrom: timeFromEl.value,
    timeTo: timeToEl.value,
    trainGroups,
    seatPref: (seatPrefElChecked?.value ?? 'general_first') as SeatPref,
    passengers: passengersEl.value,
    intervalSec: intervalEl.value,
    maxMinutes: maxMinutesEl.value,
    dryRun: dryRunEl.checked,
  };
}

async function onStart(): Promise<void> {
  clearFormErrors();
  const result = validateForm(collectForm(), todayISO());
  if (!result.ok) {
    showFormErrors(result.errors);
    return;
  }
  resetRun();
  setRunning(true);
  setBadge('launching', '시작 중...');
  querySummaryEl.textContent = formatSummary(result.config as StartConfig);
  try {
    await startSearch(result.config);
  } catch (err) {
    setRunning(false);
    setBadge('error', String(err));
    showError('START_FAILED', String(err));
  }
}

async function onStop(): Promise<void> {
  try {
    await stopSearch();
  } catch (err) {
    showError('STOP_FAILED', String(err));
  }
}

function buildOptionInputs(): void {
  for (const opt of TRAIN_GROUP_OPTIONS) {
    const label = document.createElement('label');
    label.className = 'chip';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.name = 'trainGroups';
    cb.value = opt.id;
    cb.checked = true;
    label.append(cb, document.createTextNode(opt.label));
    trainGroupsEl.appendChild(label);
  }
  for (const opt of SEAT_PREF_OPTIONS) {
    const label = document.createElement('label');
    label.className = 'chip';
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'seatPref';
    radio.value = opt.id;
    radio.checked = opt.id === 'general_first';
    label.append(radio, document.createTextNode(opt.label));
    seatPrefEl.appendChild(label);
  }
}

async function init(): Promise<void> {
  buildOptionInputs();
  dateEl.value = todayISO();
  dateEl.min = todayISO();
  startBtn.addEventListener('click', () => { void onStart(); });
  stopBtn.addEventListener('click', () => { void onStop(); });

  try {
    await onWorkerEvent(handleEvent);
  } catch (err) {
    console.error('이벤트 구독 실패', err);
  }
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
  try {
    restore(await getStatus());
  } catch (err) {
    console.error('상태 복원 실패', err);
  }
}

void init();

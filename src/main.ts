import './styles.css';
import {
  createJob, deleteCredentials, deleteJob, getCredentials, getJobs, getStations, saveCredentials, startJob, stopJob, subscribeEvents,
  type ConditionSnapshot, type ConditionSummary, type Credentials, type JobSnapshot, type Reservation, type ServerEvent,
} from './api';
import { conditionStatusLabel, formatElapsed, statusLabel } from './format';
import {
  MAX_CONDITIONS, SEAT_PREF_OPTIONS, TRAIN_GROUP_OPTIONS, validateForm,
  type ConditionFormValues, type FormValues, type SeatPref,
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
const addJobBtn = input('addJobBtn');
const saveCredentialsBtn = input('saveCredentialsBtn');
const saveCredentialsMsg = $('saveCredentialsMsg');
const savedCredentialsEl = $('savedCredentials');
const formErrorsEl = $('formErrors');
const stationsEl = $('stations');
const jobListEl = $('jobList');
const jobListEmptyEl = $('jobListEmpty');

const pad = (n: number) => String(n).padStart(2, '0');

function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatHHMM(t: string): string {
  return /^\d{4}$/.test(t) ? `${t.slice(0, 2)}:${t.slice(2)}` : t;
}

function formatSummary(c: ConditionSummary): string {
  return `${c.from}에서 ${c.to} / ${c.date} ${formatHHMM(c.timeFrom)}~${formatHHMM(c.timeTo)}`;
}

function jobNumber(id: string): string {
  return id.startsWith('j') ? id.slice(1) : id;
}

// ---------- 새 작업 폼: 조건 카드 ----------

interface ConditionCard {
  id: string;
  el: HTMLElement;
  removeBtn: HTMLButtonElement;
}

const conditionCards: ConditionCard[] = [];
let nextConditionSeq = 1;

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

function resetConditionCards(): void {
  for (const card of conditionCards) card.el.remove();
  conditionCards.length = 0;
  createConditionCard();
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

// ---------- 작업 목록 ----------

let jobs: JobSnapshot[] = [];
const jobCards = new Map<string, HTMLElement>();
const jobExpanded = new Map<string, boolean>();
const jobStartedAt = new Map<string, number>();
const jobFinishedElapsed = new Map<string, number>();

function elapsedText(id: string, running: boolean): string {
  const started = jobStartedAt.get(id);
  if (running && started !== undefined) return formatElapsed((Date.now() - started) / 1000);
  const finished = jobFinishedElapsed.get(id);
  return finished !== undefined ? formatElapsed(finished) : '0초';
}

function formatJobSummary(job: JobSnapshot): string {
  const c = job.configSummary;
  if (!c) return '';
  const conds = c.conditions.map((x) => `${x.from}에서 ${x.to} (${x.date} ${formatHHMM(x.timeFrom)}~${formatHHMM(x.timeTo)})`).join(' / ');
  const base = `어른 ${c.passengers}명, 간격 ${c.intervalSec}초, 최대 ${c.maxMinutes}분${c.dryRun ? ', 조회만 테스트' : ''}`;
  return `${base} / 조건 ${c.conditions.length}개: ${conds}`;
}

function renderConditionResultBlock(result: Reservation | null): HTMLElement | null {
  if (!result) return null;
  const box = document.createElement('div');
  box.className = 'result';
  const h = document.createElement('h4');
  h.textContent = '예약 완료 (미결제)';
  const dl = document.createElement('dl');
  const rows: [string, string][] = [
    ['열차', `${result.trainName} ${result.trainNo}, ${formatHHMM(result.departTime)}~${formatHHMM(result.arriveTime)}`],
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
  p.textContent = '10분 이내 직접 결제하세요.';
  box.append(h, dl, p);
  return box;
}

function renderJobConditions(container: HTMLElement, conditions: ConditionSnapshot[]): void {
  container.replaceChildren();
  for (const cond of conditions) {
    const card = document.createElement('div');
    card.className = 'condition-status-card';
    card.dataset.statusCondition = cond.id;

    const head = document.createElement('div');
    head.className = 'cs-head';
    const summary = document.createElement('span');
    summary.className = 'cs-summary';
    summary.textContent = formatSummary(cond.summary);
    const badge = document.createElement('span');
    badge.className = `badge cs-badge badge-${cond.state}`;
    badge.textContent = conditionStatusLabel(cond.state);
    head.append(summary, badge);
    card.appendChild(head);

    if (cond.detail) {
      const detail = document.createElement('p');
      detail.className = 'cs-detail detail';
      detail.textContent = cond.detail;
      card.appendChild(detail);
    }
    const resultEl = renderConditionResultBlock(cond.result);
    if (resultEl) card.appendChild(resultEl);
    if (cond.error) {
      const err = document.createElement('div');
      err.className = 'cs-error banner error';
      err.textContent = `[${cond.error.code}] ${cond.error.message}`;
      card.appendChild(err);
    }
    container.appendChild(card);
  }
}

function renderJobLogs(card: HTMLElement, logs: JobSnapshot['logs']): void {
  const list = card.querySelector<HTMLElement>('.job-logs')!;
  list.replaceChildren();
  for (const entry of logs) {
    const li = document.createElement('li');
    li.className = `log-item log-${entry.level}`;
    li.textContent = `${entry.time} [${entry.level}] ${entry.message}`;
    list.appendChild(li);
  }
  list.scrollTop = list.scrollHeight;
}

function setJobBanner(card: HTMLElement, message: string | null): void {
  const el = card.querySelector<HTMLElement>('.job-error')!;
  if (message) {
    el.hidden = false;
    el.textContent = message;
  } else {
    el.hidden = true;
    el.textContent = '';
  }
}

function createJobCard(job: JobSnapshot): HTMLElement {
  const card = document.createElement('div');
  card.className = 'job-card';
  card.dataset.jobId = job.id;
  card.innerHTML = `
    <div class="job-head">
      <div class="job-title-wrap">
        <strong class="job-title"></strong>
        <span class="badge job-badge"></span>
      </div>
      <div class="job-actions">
        <span class="job-elapsed"></span>
        <button type="button" class="primary job-start">시작</button>
        <button type="button" class="job-stop">중지</button>
        <button type="button" class="job-toggle">접기</button>
        <button type="button" class="btn-remove job-delete">삭제</button>
      </div>
    </div>
    <div class="job-body">
      <p class="job-summary"></p>
      <p class="job-detail detail"></p>
      <div class="job-error banner error" hidden></div>
      <div class="job-conditions"></div>
      <h3 class="log-title">로그</h3>
      <ul class="log-list job-logs"></ul>
    </div>
  `;
  card.querySelector('.job-start')!.addEventListener('click', () => { void runJobAction(job.id, 'start'); });
  card.querySelector('.job-stop')!.addEventListener('click', () => { void runJobAction(job.id, 'stop'); });
  card.querySelector('.job-delete')!.addEventListener('click', () => { void onDeleteJob(job.id); });
  card.querySelector('.job-toggle')!.addEventListener('click', () => {
    jobExpanded.set(job.id, !(jobExpanded.get(job.id) ?? true));
    const current = jobs.find((j) => j.id === job.id);
    if (current) upsertJob(current);
  });
  jobListEl.appendChild(card);
  jobCards.set(job.id, card);
  return card;
}

function renderJobCard(card: HTMLElement, job: JobSnapshot): void {
  const title = card.querySelector<HTMLElement>('.job-title')!;
  title.textContent = `작업 ${jobNumber(job.id)}`;
  const badge = card.querySelector<HTMLElement>('.job-badge')!;
  badge.textContent = statusLabel(job.state);
  badge.className = `badge job-badge badge-${job.state}`;

  const startBtn = card.querySelector<HTMLButtonElement>('.job-start')!;
  const stopBtn = card.querySelector<HTMLButtonElement>('.job-stop')!;
  startBtn.disabled = job.running;
  stopBtn.disabled = !job.running;

  const elapsed = card.querySelector<HTMLElement>('.job-elapsed')!;
  elapsed.textContent = elapsedText(job.id, job.running);

  card.querySelector<HTMLElement>('.job-summary')!.textContent = formatJobSummary(job);
  card.querySelector<HTMLElement>('.job-detail')!.textContent = job.detail ?? '';
  setJobBanner(card, job.error ? `[${job.error.code}] ${job.error.message}` : null);
  renderJobConditions(card.querySelector<HTMLElement>('.job-conditions')!, job.conditions);
  renderJobLogs(card, job.logs);

  const expanded = jobExpanded.get(job.id) ?? true;
  card.querySelector<HTMLElement>('.job-body')!.hidden = !expanded;
  card.querySelector<HTMLElement>('.job-toggle')!.textContent = expanded ? '접기' : '펼치기';
}

function updateEmptyState(): void {
  jobListEmptyEl.hidden = jobs.length > 0;
}

function upsertJob(job: JobSnapshot): void {
  const prev = jobs.find((j) => j.id === job.id);
  if (job.running && !(prev?.running ?? false)) {
    if (!jobStartedAt.has(job.id)) jobStartedAt.set(job.id, Date.now());
    jobFinishedElapsed.delete(job.id);
  } else if (!job.running && (prev?.running ?? false)) {
    const started = jobStartedAt.get(job.id);
    if (started !== undefined) jobFinishedElapsed.set(job.id, (Date.now() - started) / 1000);
    jobStartedAt.delete(job.id);
  }

  if (prev) {
    jobs[jobs.indexOf(prev)] = job;
  } else {
    jobs.push(job);
    jobExpanded.set(job.id, true);
  }
  jobs.sort((a, b) => Number(jobNumber(a.id)) - Number(jobNumber(b.id)));

  let card = jobCards.get(job.id);
  if (!card) card = createJobCard(job);
  renderJobCard(card, job);
  for (const j of jobs) {
    const c = jobCards.get(j.id);
    if (c) jobListEl.appendChild(c);
  }
  updateEmptyState();
}

function removeJobLocally(id: string): void {
  jobs = jobs.filter((j) => j.id !== id);
  const card = jobCards.get(id);
  if (card) card.remove();
  jobCards.delete(id);
  jobExpanded.delete(id);
  jobStartedAt.delete(id);
  jobFinishedElapsed.delete(id);
  updateEmptyState();
}

async function runJobAction(id: string, action: 'start' | 'stop'): Promise<void> {
  const card = jobCards.get(id);
  try {
    if (action === 'start') await startJob(id);
    else await stopJob(id);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (card) setJobBanner(card, message);
  }
}

async function onDeleteJob(id: string): Promise<void> {
  if (!window.confirm(`작업 ${jobNumber(id)}을 삭제할까요? 실행 중이면 중지되고 해당 세션이 닫힙니다.`)) return;
  try {
    await deleteJob(id);
    removeJobLocally(id);
  } catch (err) {
    const card = jobCards.get(id);
    if (card) setJobBanner(card, err instanceof Error ? err.message : String(err));
  }
}

async function onAddJob(): Promise<void> {
  clearFormErrors();
  const result = validateForm(collectForm(), todayISO());
  if (!result.ok) {
    showFormErrors(result.errors);
    return;
  }
  try {
    const job = await createJob(result.config);
    upsertJob(job);
    resetConditionCards();
    clearFormErrors();
  } catch (err) {
    formErrorsEl.textContent = err instanceof Error ? err.message : String(err);
  }
}

let savedCredentials: Credentials[] = [];

function renderSavedCredentials(): void {
  savedCredentialsEl.replaceChildren();
  for (const cred of savedCredentials) {
    const row = document.createElement('div');
    row.className = 'saved-cred-row';
    row.dataset.loginId = cred.loginId;
    const name = document.createElement('span');
    name.className = 'saved-cred-id';
    name.textContent = cred.loginId;
    const selectBtn = document.createElement('button');
    selectBtn.type = 'button';
    selectBtn.className = 'btn-secondary saved-cred-select';
    selectBtn.textContent = '선택';
    selectBtn.addEventListener('click', () => {
      loginIdEl.value = cred.loginId;
      passwordEl.value = cred.password;
      saveCredentialsMsg.textContent = '';
    });
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn-remove saved-cred-delete';
    removeBtn.textContent = '삭제';
    removeBtn.addEventListener('click', () => { void onDeleteCredential(cred.loginId); });
    row.append(name, selectBtn, removeBtn);
    savedCredentialsEl.appendChild(row);
  }
}

async function onSaveCredentials(): Promise<void> {
  const loginId = loginIdEl.value.trim();
  const password = passwordEl.value;
  if (!loginId || !password) {
    saveCredentialsMsg.textContent = '아이디와 비밀번호를 입력하세요.';
    return;
  }
  try {
    savedCredentials = await saveCredentials({ loginId, password });
    renderSavedCredentials();
    saveCredentialsMsg.textContent = '저장됨';
    window.setTimeout(() => {
      if (saveCredentialsMsg.textContent === '저장됨') saveCredentialsMsg.textContent = '';
    }, 2000);
  } catch (err) {
    saveCredentialsMsg.textContent = err instanceof Error ? err.message : String(err);
  }
}

async function onDeleteCredential(loginId: string): Promise<void> {
  try {
    savedCredentials = await deleteCredentials(loginId);
    renderSavedCredentials();
  } catch (err) {
    saveCredentialsMsg.textContent = err instanceof Error ? err.message : String(err);
  }
}

function handleEvent(ev: ServerEvent): void {
  if (ev.type === 'snapshot') {
    const keep = new Set(ev.jobs.map((j) => j.id));
    for (const job of [...jobs]) {
      if (!keep.has(job.id)) removeJobLocally(job.id);
    }
    for (const job of ev.jobs) upsertJob(job);
    updateEmptyState();
    return;
  }
  if (ev.type === 'job') {
    upsertJob(ev.job);
    return;
  }
  if (ev.type === 'job-removed') {
    removeJobLocally(ev.jobId);
  }
}

async function init(): Promise<void> {
  createConditionCard();
  addConditionBtn.addEventListener('click', () => createConditionCard());
  addJobBtn.addEventListener('click', () => { void onAddJob(); });
  saveCredentialsBtn.addEventListener('click', () => { void onSaveCredentials(); });

  subscribeEvents(handleEvent);

  try {
    savedCredentials = await getCredentials();
    renderSavedCredentials();
    if (savedCredentials.length > 0 && !loginIdEl.value) {
      loginIdEl.value = savedCredentials[0].loginId;
      passwordEl.value = savedCredentials[0].password;
    }
  } catch (err) {
    console.error('저장된 로그인 정보 로드 실패', err);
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
    for (const job of await getJobs()) upsertJob(job);
    updateEmptyState();
  } catch (err) {
    console.error('작업 목록 로드 실패', err);
  }

  window.setInterval(() => {
    for (const job of jobs) {
      if (!job.running) continue;
      const card = jobCards.get(job.id);
      const el = card?.querySelector<HTMLElement>('.job-elapsed');
      if (el) el.textContent = elapsedText(job.id, true);
    }
  }, 500);
}

void init();

import type { StartConfig } from './validate';

export interface Station {
  code: string;
  name: string;
}

export interface LogEntry {
  time: string;
  level: string;
  message: string;
}

export interface ConditionSummary {
  from: string;
  to: string;
  date: string;
  timeFrom: string;
  timeTo: string;
  trainGroups: string[];
  seatPref: string;
}

export interface ConfigSummary {
  passengers: number;
  intervalSec: number;
  maxMinutes: number;
  dryRun: boolean;
  conditions: ConditionSummary[];
}

export interface Reservation {
  trainName: string;
  trainNo: string;
  departTime: string;
  arriveTime: string;
  seatClass: string;
  seat: string | null;
  reservationNo: string | null;
  paymentDeadline: string | null;
  url: string;
}

export interface ErrorInfo {
  code: string;
  message: string;
}

export interface ConditionSnapshot {
  id: string;
  summary: ConditionSummary;
  state: string;
  detail: string | null;
  result: Reservation | null;
  error: ErrorInfo | null;
}

export interface JobSnapshot {
  id: string;
  state: string;
  detail: string | null;
  running: boolean;
  logs: LogEntry[];
  conditions: ConditionSnapshot[];
  error: ErrorInfo | null;
  configSummary: ConfigSummary | null;
}

export type ServerEvent =
  | { type: 'snapshot'; jobs: JobSnapshot[] }
  | { type: 'job'; job: JobSnapshot }
  | { type: 'job-removed'; jobId: string };

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data
        ? String((data as { error: unknown }).error)
        : `HTTP ${res.status}`;
    throw new Error(message);
  }
  return data as T;
}

export function getStations(): Promise<Station[]> {
  return requestJson<Station[]>('/api/stations');
}

export interface Credentials {
  loginId: string;
  password: string;
}

export async function getCredentials(): Promise<Credentials[]> {
  const data = await requestJson<{ credentials: Credentials[] }>('/api/credentials');
  return data.credentials ?? [];
}

export async function saveCredentials(credentials: Credentials): Promise<Credentials[]> {
  const data = await requestJson<{ credentials: Credentials[] }>('/api/credentials', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(credentials),
  });
  return data.credentials ?? [];
}

export async function deleteCredentials(loginId: string): Promise<Credentials[]> {
  const data = await requestJson<{ credentials: Credentials[] }>(`/api/credentials/${encodeURIComponent(loginId)}`, {
    method: 'DELETE',
  });
  return data.credentials ?? [];
}

export async function getJobs(): Promise<JobSnapshot[]> {
  const data = await requestJson<{ jobs: JobSnapshot[] }>('/api/status');
  return data.jobs ?? [];
}

export async function createJob(config: StartConfig): Promise<JobSnapshot> {
  const data = await requestJson<{ job: JobSnapshot }>('/api/jobs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(config),
  });
  return data.job;
}

export async function startJob(jobId: string): Promise<void> {
  await requestJson(`/api/jobs/${encodeURIComponent(jobId)}/start`, { method: 'POST' });
}

export async function stopJob(jobId: string): Promise<void> {
  await requestJson(`/api/jobs/${encodeURIComponent(jobId)}/stop`, { method: 'POST' });
}

export async function deleteJob(jobId: string): Promise<void> {
  await requestJson(`/api/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
}

export function subscribeEvents(onEvent: (event: ServerEvent) => void): EventSource {
  const source = new EventSource('/api/events');
  source.onmessage = (e) => {
    try {
      onEvent(JSON.parse(e.data) as ServerEvent);
    } catch (err) {
      console.error('SSE 메시지 파싱 실패', err);
    }
  };
  return source;
}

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

export interface Snapshot {
  state: string;
  detail: string | null;
  running: boolean;
  logs: LogEntry[];
  conditions: ConditionSnapshot[];
  error: ErrorInfo | null;
  configSummary: ConfigSummary | null;
}

export type WorkerEvent =
  | { type: 'state'; state: string; detail?: string }
  | { type: 'condition'; conditionId: string; state: string; detail?: string }
  | { type: 'log'; level: string; message: string }
  | { type: 'result'; conditionId: string; reservation: Reservation }
  | { type: 'error'; code: string; message: string };

export type ServerEvent = WorkerEvent | { type: 'snapshot'; snapshot: Snapshot };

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

export function getStatus(): Promise<Snapshot> {
  return requestJson<Snapshot>('/api/status');
}

export async function startJob(config: StartConfig): Promise<void> {
  await requestJson('/api/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(config),
  });
}

export async function stopJob(): Promise<void> {
  await requestJson('/api/stop', { method: 'POST' });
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

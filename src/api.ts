import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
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

export interface ConfigSummary {
  from: string;
  to: string;
  date: string;
  timeFrom: string;
  timeTo: string;
  trainGroups: string[];
  seatPref: string;
  passengers: number;
  intervalSec: number;
  maxMinutes: number;
  dryRun: boolean;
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

export interface Snapshot {
  state: string;
  detail: string | null;
  running: boolean;
  logs: LogEntry[];
  result: Reservation | null;
  error: { code: string; message: string } | null;
  configSummary: ConfigSummary | null;
}

export type WorkerEvent =
  | { type: 'state'; state: string; detail?: string }
  | { type: 'log'; level: string; message: string }
  | { type: 'result'; reservation: Reservation }
  | { type: 'error'; code: string; message: string };

export function getStations(): Promise<Station[]> {
  return invoke<Station[]>('get_stations');
}

export function getStatus(): Promise<Snapshot> {
  return invoke<Snapshot>('get_status');
}

export function startSearch(config: StartConfig): Promise<void> {
  return invoke('start_search', { config });
}

export function stopSearch(): Promise<void> {
  return invoke('stop_search');
}

export function onWorkerEvent(callback: (event: WorkerEvent) => void): Promise<UnlistenFn> {
  return listen<WorkerEvent>('worker-event', (event) => callback(event.payload));
}

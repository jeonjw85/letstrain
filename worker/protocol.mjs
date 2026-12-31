import { ConfigError } from './errors.mjs';
import { normalizeConfig } from './config.mjs';

export const STATES = ['launching', 'logging_in', 'searching', 'waiting_queue', 'running', 'completed', 'stopped', 'error'];
export const CONDITION_STATES = ['pending', 'searching', 'polling', 'reserving', 'reserved', 'timeout', 'error', 'stopped'];

export function eventState(state, detail) {
  const e = { type: 'state', state };
  if (detail !== undefined && detail !== null) e.detail = detail;
  return e;
}

export function eventCondition(conditionId, state, detail) {
  const e = { type: 'condition', conditionId, state };
  if (detail !== undefined && detail !== null) e.detail = detail;
  return e;
}

export function eventLog(level, message) {
  return { type: 'log', level, message };
}

export function eventResult(conditionId, reservation) {
  return { type: 'result', conditionId, reservation };
}

export function eventError(code, message) {
  return { type: 'error', code, message };
}

export function encodeEvent(event) {
  return JSON.stringify(event) + '\n';
}

export function parseCommand(line) {
  let raw;
  try {
    raw = JSON.parse(line);
  } catch {
    throw new ConfigError('명령을 해석할 수 없습니다.');
  }
  if (!raw || typeof raw !== 'object') throw new ConfigError('명령이 올바르지 않습니다.');
  if (raw.type === 'stop') return { type: 'stop' };
  if (raw.type === 'start') {
    if (!raw.config || typeof raw.config !== 'object') throw new ConfigError('start 명령에는 config가 필요합니다.');
    const config = normalizeConfig(raw.config);
    const diagnosticsDir = raw.paths && typeof raw.paths.diagnosticsDir === 'string' ? raw.paths.diagnosticsDir : null;
    return { type: 'start', config, paths: { diagnosticsDir } };
  }
  throw new ConfigError('알 수 없는 명령입니다.');
}

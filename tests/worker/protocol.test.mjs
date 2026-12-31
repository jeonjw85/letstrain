import { describe, it, expect } from 'vitest';
import {
  parseCommand, encodeEvent, eventState, eventCondition, eventLog, eventResult, eventError,
  STATES, CONDITION_STATES,
} from '../../worker/protocol.mjs';
import { validConfig, validCondition } from './fixtures.mjs';

describe('protocol', () => {
  it('start 명령을 정규화해 파싱한다 (조건 배열)', () => {
    const cmd = parseCommand(JSON.stringify({
      type: 'start',
      config: { ...validConfig, conditions: [{ ...validCondition, from: ' 서울 ' }] },
      paths: { diagnosticsDir: '/tmp/d' },
    }));
    expect(cmd.type).toBe('start');
    expect(cmd.config.conditions[0].from).toBe('서울');
    expect(cmd.paths.diagnosticsDir).toBe('/tmp/d');
  });
  it('stop 명령을 파싱한다', () => {
    expect(parseCommand('{"type":"stop"}')).toEqual({ type: 'stop' });
  });
  it.each(['not json', '{"type":"bogus"}', '{"type":"start"}', '{"type":"start","config":{}}'])('잘못된 명령 %s → INVALID_CONFIG', (line) => {
    try { parseCommand(line); expect.fail('throw expected'); } catch (e) { expect(e.code).toBe('INVALID_CONFIG'); }
  });
  it('state/log/error 이벤트를 인코딩한다', () => {
    expect(encodeEvent(eventState('running', '감시'))).toBe('{"type":"state","state":"running","detail":"감시"}\n');
    expect(encodeEvent(eventLog('info', 'hi')).trim()).toBe('{"type":"log","level":"info","message":"hi"}');
    expect(eventError('TIMEOUT', 'm')).toEqual({ type: 'error', code: 'TIMEOUT', message: 'm' });
  });
  it('condition/result 이벤트를 인코딩한다', () => {
    expect(encodeEvent(eventCondition('c1', 'polling', '재조회'))).toBe('{"type":"condition","conditionId":"c1","state":"polling","detail":"재조회"}\n');
    expect(encodeEvent(eventResult('c1', { trainNo: '101' }))).toBe('{"type":"result","conditionId":"c1","reservation":{"trainNo":"101"}}\n');
    expect(eventCondition('c1', 'reserved')).toEqual({ type: 'condition', conditionId: 'c1', state: 'reserved' });
  });
  it('전체/조건 상태 목록', () => {
    expect(STATES).toContain('running');
    expect(STATES).toContain('completed');
    expect(CONDITION_STATES).toContain('pending');
    expect(CONDITION_STATES).toContain('timeout');
  });
});

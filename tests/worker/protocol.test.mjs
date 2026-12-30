import { describe, it, expect } from 'vitest';
import { parseCommand, encodeEvent, eventState, eventLog, eventResult, eventError } from '../../worker/protocol.mjs';
import { validConfig } from './fixtures.mjs';

describe('protocol', () => {
  it('start 명령을 정규화해 파싱한다', () => {
    const cmd = parseCommand(JSON.stringify({ type: 'start', config: { ...validConfig, from: ' 서울 ' }, paths: { diagnosticsDir: '/tmp/d' } }));
    expect(cmd.type).toBe('start');
    expect(cmd.config.from).toBe('서울');
    expect(cmd.paths.diagnosticsDir).toBe('/tmp/d');
  });
  it('stop 명령을 파싱한다', () => {
    expect(parseCommand('{"type":"stop"}')).toEqual({ type: 'stop' });
  });
  it.each(['not json', '{"type":"bogus"}', '{"type":"start"}', '{"type":"start","config":{}}'])('잘못된 명령 %s → INVALID_CONFIG', (line) => {
    try { parseCommand(line); expect.fail('throw expected'); } catch (e) { expect(e.code).toBe('INVALID_CONFIG'); }
  });
  it('이벤트를 JSON line으로 인코딩한다', () => {
    expect(encodeEvent(eventState('polling', '재조회'))).toBe('{"type":"state","state":"polling","detail":"재조회"}\n');
    expect(encodeEvent(eventLog('info', 'hi')).trim()).toBe('{"type":"log","level":"info","message":"hi"}');
    expect(eventError('TIMEOUT', 'm')).toEqual({ type: 'error', code: 'TIMEOUT', message: 'm' });
    expect(eventResult({ trainNo: '101' })).toEqual({ type: 'result', reservation: { trainNo: '101' } });
  });
});

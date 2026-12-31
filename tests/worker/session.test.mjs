import { describe, it, expect } from 'vitest';
import { createSession } from '../../worker/session.mjs';
import { validConfig } from './fixtures.mjs';

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

describe('createSession', () => {
  it('작업 중 들어온 start는 현재 작업이 끝난 뒤 실행한다', async () => {
    const events = [];
    const d = deferred();
    let calls = 0;
    const session = createSession({
      runJob: async () => { calls += 1; if (calls === 1) await d.promise; return { outcome: 'completed' }; },
      emit: (e) => events.push(e),
    });
    const p1 = session.handleCommand({ type: 'start', config: validConfig, paths: { diagnosticsDir: '/tmp' } });
    const p2 = session.handleCommand({ type: 'start', config: validConfig, paths: { diagnosticsDir: '/tmp' } });
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toBe(1);
    d.resolve();
    await Promise.all([p1, p2]);
    expect(calls).toBe(2);
    expect(events.some((e) => e.type === 'log' && e.level === 'warn')).toBe(true);
  });
  it('stop은 진행 중 작업의 stopSignal을 중단시킨다', async () => {
    const d = deferred();
    let capturedSignal;
    const session = createSession({
      runJob: async (_c, { stopSignal }) => { capturedSignal = stopSignal; await d.promise; return { outcome: 'stopped' }; },
      emit: () => {},
    });
    const p = session.handleCommand({ type: 'start', config: validConfig, paths: { diagnosticsDir: '/tmp' } });
    expect(capturedSignal.aborted).toBe(false);
    await session.handleCommand({ type: 'stop' });
    expect(capturedSignal.aborted).toBe(true);
    d.resolve();
    await p;
  });
  it('작업이 끝나면 다시 start할 수 있다', async () => {
    let calls = 0;
    const session = createSession({
      runJob: async () => { calls += 1; return { outcome: 'stopped' }; },
      emit: () => {},
    });
    await session.handleCommand({ type: 'start', config: validConfig, paths: { diagnosticsDir: '/tmp' } });
    await session.handleCommand({ type: 'start', config: validConfig, paths: { diagnosticsDir: '/tmp' } });
    expect(calls).toBe(2);
  });
});

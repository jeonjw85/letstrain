import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('worker/main.mjs', () => {
  it('잘못된 명령이면 INVALID_CONFIG 오류와 error 상태를 보낸다', async () => {
    const child = spawn(process.execPath, ['worker/main.mjs'], { cwd: root });
    let out = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stdin.write('{"type":"bogus"}\n');
    child.stdin.end();
    await new Promise((resolve, reject) => {
      child.on('close', resolve);
      child.on('error', reject);
    });
    const events = out.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    expect(events.some((e) => e.type === 'error' && e.code === 'INVALID_CONFIG')).toBe(true);
    expect(events.some((e) => e.type === 'state' && e.state === 'error')).toBe(true);
  });
});

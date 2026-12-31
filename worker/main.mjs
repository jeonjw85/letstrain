import readline from 'node:readline';
import { parseCommand, encodeEvent, eventError, eventState } from './protocol.mjs';
import { createSession } from './session.mjs';
import { runJob, closeLeftoverBrowser, forceCloseActiveBrowser } from './job.mjs';

const write = (event) => process.stdout.write(encodeEvent(event));
const session = createSession({ runJob, emit: write });

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let cmd;
  try {
    cmd = parseCommand(trimmed);
  } catch (err) {
    write(eventError('INVALID_CONFIG', err.message));
    write(eventState('error', err.message));
    return;
  }
  session.handleCommand(cmd).catch((err) => process.stderr.write(`worker error: ${err?.message || err}\n`));
});

// 앱 종료/표준입력 종료: 진행 중 작업을 멈추고, 진행 중/성공 후 열어 둔 Chrome 창까지 정리한 뒤 종료한다.
// 서버의 종료 유예(2.5초 이상)보다 짧게 기다려 서버가 강제 종료하기 전에 정리되도록 한다.
async function finishCleanly() {
  await session.handleCommand({ type: 'stop' }).catch(() => {});
  await Promise.race([
    session.waitForIdle(),
    new Promise((resolve) => setTimeout(resolve, 2000)),
  ]);
  await forceCloseActiveBrowser().catch(() => {});
  await closeLeftoverBrowser().catch(() => {});
}

rl.on('close', async () => {
  await finishCleanly();
  process.exit(0);
});

const shutdown = async () => {
  await finishCleanly();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

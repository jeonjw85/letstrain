import { eventLog } from './protocol.mjs';

export function createSession({ runJob, emit }) {
  let active = null;
  let currentJob = null;

  const handleCommand = async (cmd) => {
    if (cmd.type === 'stop') {
      active?.abort();
      return;
    }
    if (cmd.type === 'start') {
      if (active) {
        emit(eventLog('warn', '이미 작업이 진행 중입니다.'));
        return;
      }
      const controller = new AbortController();
      active = controller;
      const run = (async () => {
        try {
          await runJob(cmd.config, {
            emit,
            stopSignal: controller.signal,
            diagnosticsDir: cmd.paths?.diagnosticsDir ?? null,
          });
        } finally {
          if (active === controller) active = null;
          currentJob = null;
        }
      })();
      currentJob = run;
      await run;
    }
  };

  return {
    handleCommand,
    hasActiveJob: () => active !== null,
    waitForIdle: async () => {
      if (currentJob) await currentJob.catch(() => {});
    },
  };
}

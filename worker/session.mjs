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
      // 이전 작업이 종료 상태를 보낸 직후 아직 정리 중일 수 있으므로, 시작 요청을 버리지 않고
      // 현재 작업이 완전히 끝난 뒤 실행한다.
      while (active) {
        emit(eventLog('warn', '이전 작업이 마무리 중입니다. 끝난 뒤 시작합니다.'));
        await currentJob?.catch(() => {});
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

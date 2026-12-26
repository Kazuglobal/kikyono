import { bindings, defineConfig, exports as workerExports, triggers } from 'cf/config';

export default defineConfig(({ mode }) => ({
  worker: {
    name: 'kikyono-violets-monitor',
    compatibilityDate: '2026-12-17',
    compatibilityFlags: ['global_fetch_strictly_public'],
    entrypoint: './worker.mjs',
    workersDev: false,
    previewUrls: false,
    triggers: [triggers.scheduled({ schedule: '* * * * *' })],
    env: mode === 'observe' ? {} : {
      ALERT_RECIPIENT: bindings.secret(),
      EMAIL: bindings.sendEmail({ allowedSenderAddresses: ['monitor@notify.kikyono-violets.xyz'] }),
    },
    exports: {
      MonitorLedger: workerExports.durableObject({ storage: 'sqlite' }),
      ContactEvents: workerExports.worker(),
    },
    observability: {
      enabled: true, redactQueryString: true,
      logs: { enabled: true, invocationLogs: true },
      traces: { enabled: false },
    },
  },
}));

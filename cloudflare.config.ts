import { bindings, defineConfig, exports as workerExports, triggers } from 'cf/config';

export default defineConfig(({ mode }) => ({
  worker: {
    name: 'kikyono-violets',
    compatibilityDate: '2026-12-17',
    entrypoint: './server/worker.mjs',
    // Only attach the two production routes after HTTPS and email are ready.
    ...(mode !== 'bootstrap' && {
      triggers: [
        triggers.fetch({ pattern: 'kikyono-violets.xyz/*', zone: 'kikyono-violets.xyz' }),
        triggers.fetch({ pattern: 'www.kikyono-violets.xyz/*', zone: 'kikyono-violets.xyz' }),
      ],
    }),
    workersDev: mode === 'bootstrap',
    previewUrls: false,
    assets: { notFoundHandling: 'none', runWorkerFirst: ['/api/*', '/assets/sounds/*'] },
    env: {
      ASSETS: bindings.assets(),
      ...(mode !== 'bootstrap' && {
        MONITOR: bindings.worker({ worker: 'kikyono-violets-monitor', exportName: 'ContactEvents' }),
      }),
      CONTACT_RECIPIENT: bindings.secret(),
      CONTACT_SIGNING_KEY: bindings.secret(),
      EMAIL: bindings.sendEmail({ allowedSenderAddresses: ['contact@notify.kikyono-violets.xyz'] }),
      CONTACT_RATE: bindings.rateLimit({ namespace: '18051271', simple: { limit: 8, period: 60 } }),
    },
    exports: {
      ContactQuota: workerExports.durableObject({ storage: 'sqlite' }),
    },
    observability: {
      enabled: true,
      redactQueryString: true,
      logs: { enabled: true, invocationLogs: false },
      traces: { enabled: true, headSamplingRate: 0.01 },
    },
  },
}));

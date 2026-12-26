import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import release from './release.mjs';
import { scan } from './checks.mjs';
import { initialState, recordScan, recordContact, reserve, finish } from './status.mjs';

const paths = [...release.critical, ...release.other].map(file => file.path);

function ledger(ctx) {
  return ctx.exports.MonitorLedger.getByName('production');
}

export class MonitorLedger extends DurableObject {
  #read(at) {
    return this.ctx.storage.kv.get('status') ?? initialState(at);
  }

  async #deliver(state) {
    // Synchronous read/update/lease with no await between them. The DO output
    // gate commits the write before allowing the outbound send to proceed.
    for (let i = 0; i < 2; i++) {
      const mail = reserve(state, Date.now());
      this.ctx.storage.kv.put('status', state);
      if (!mail) break;
      let ok = false;
      try {
        const receipt = await this.env.EMAIL.send({
          from: 'monitor@notify.kikyono-violets.xyz', to: this.env.ALERT_RECIPIENT,
          subject: mail.subject, text: mail.text,
        });
        ok = typeof receipt?.messageId === 'string' && receipt.messageId.trim().length > 0;
      } catch {
        // Provider errors may include addresses. Record only the outcome.
      }
      state = this.#read(Date.now());
      finish(state, mail, ok, Date.now());
      this.ctx.storage.kv.put('status', state);
      console.log('monitor-mail', { kind: mail.kind, attempt: mail.attempts, accepted: ok });
      if (!ok) break;
    }
    return { open: Object.keys(state.open).length, pending: state.pending.length };
  }

  async tick(time, results) {
    const state = this.#read(time);
    recordScan(state, time, results, paths);
    return this.#deliver(state);
  }

  async contact(outcome) {
    const now = Date.now();
    const state = this.#read(now);
    recordContact(state, outcome, now);
    await this.#deliver(state);
  }
}

// Private RPC only. No fetch handler or public status/trigger endpoint.
export class ContactEvents extends WorkerEntrypoint {
  async report(outcome) {
    if (!release.observe) await ledger(this.ctx).contact(outcome);
  }
}

export default {
  async scheduled(controller, env, ctx) {
    const time = controller.scheduledTime;
    const results = await scan(time, release);
    const failed = Object.keys(results).filter(key => !results[key]);
    const status = release.observe ? {} : await ledger(ctx).tick(time, results);
    console.log('monitor-check', { time, observe: release.observe, checks: Object.keys(results), failed, ...status });
  },
};

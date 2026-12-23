import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { AgentNative } from '@azu/app-shell';
import type { AccountResult, AgentLevel, AgentStatus, ValueResult } from '@azu/ui';

/** Assistant access on Windows (src-tauri/src/agents.rs). */

interface Claimed {
  readonly tool: string;
  readonly args: unknown;
  readonly level: AgentLevel;
}

function failure(e: unknown): Extract<AccountResult, { ok: false }> {
  const x = e as { code?: unknown; message?: unknown } | null;
  return {
    ok: false,
    code: typeof x?.code === 'string' ? x.code : 'internal',
    message: typeof x?.message === 'string' ? x.message : String(e),
  };
}

const done = (p: Promise<unknown>): Promise<AccountResult> =>
  p.then(() => ({ ok: true }) as const, failure);

const value = <T>(p: Promise<T>): Promise<ValueResult<T>> =>
  p.then((v) => ({ ok: true, value: v }) as const, failure);

export const tauriAgents: AgentNative = {
  status: () => invoke<AgentStatus>('agent_status'),
  setEnabled: (enabled, password) => done(invoke('agent_set_enabled', { enabled, password })),
  add: (name, level, password) =>
    value(invoke<{ token: string }>('agent_add', { name, level, password })),
  setLevel: (id, level, password) => done(invoke('agent_set_level', { id, level, password })),
  revoke: (id) => done(invoke('agent_revoke', { id })),
  saveBundle: () => value(invoke<boolean>('agent_save_bundle')),
  async serve(run) {
    // One call at a time: each may be several writes, and they should not interleave.
    let queue: Promise<void> = Promise.resolve();
    await listen<number>('agent-request', ({ payload: id }) => {
      queue = queue
        .then(async () => {
          // Claimed only when it is about to run: a request that timed out meanwhile is gone.
          const call = await invoke<Claimed | null>('agent_claim', { id });
          if (!call) return;
          const outcome = await run(call.tool, call.args, call.level);
          await invoke('agent_finish', { id, outcome });
        })
        .catch((e: unknown) => {
          console.error('assistant request failed', e);
        });
    });
    await invoke('agent_ready');
  },
};

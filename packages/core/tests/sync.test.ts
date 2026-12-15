import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  consentPlan,
  entityKey,
  formatHlc,
  matchProfile,
  mergeOps,
  SIMILAR_PROFILE_MESSAGE,
  syncBlocker,
  type EntityKey,
  type EntityState,
  type Hlc,
  type MergeOptions,
  type SyncOp,
} from '../src/index.js';

const h = (ms: number, device = 'a', counter = 0): Hlc =>
  formatHlc({ physicalMs: 1_700_000_000_000 + ms, counter, deviceId: device });

const op = (
  ms: number,
  device: string,
  fields: Record<string, unknown>,
  operation: SyncOp['operation'] = 'upsert',
  id = 't1',
): SyncOp => ({
  entityType: 'task',
  entityId: id,
  operation,
  fields,
  hlc: h(ms, device),
  originDeviceId: device,
});

const opts: MergeOptions = { longTextFields: new Set(['description']), lastSyncHlc: null };
const K = entityKey('task', 't1');
const empty = new Map<EntityKey, EntityState>();
const valueOf = (s: ReadonlyMap<EntityKey, EntityState>, f: string): unknown =>
  s.get(K)?.fields[f]?.value;

describe('mergeOps', () => {
  it('keeps both sides of edits to different fields', () => {
    const r = mergeOps(empty, [op(1, 'a', { title: 'Run' }), op(2, 'b', { done: true })], opts);
    expect(valueOf(r.state, 'title')).toBe('Run');
    expect(valueOf(r.state, 'done')).toBe(true);
  });

  it('newer HLC wins the same field, whatever the arrival order', () => {
    const ops = [op(5, 'a', { title: 'new' }), op(1, 'b', { title: 'old' })];
    expect(valueOf(mergeOps(empty, ops, opts).state, 'title')).toBe('new');
    expect(valueOf(mergeOps(empty, [...ops].reverse(), opts).state, 'title')).toBe('new');
  });

  it('breaks equal-time ties by device id, not by clock luck', () => {
    const r = mergeOps(empty, [op(1, 'b', { title: 'b' }), op(1, 'a', { title: 'a' })], opts);
    expect(valueOf(r.state, 'title')).toBe('b');
  });

  it('is idempotent: replaying ops touches nothing', () => {
    const ops = [op(1, 'a', { title: 'x' }), op(2, 'b', {}, 'delete')];
    const first = mergeOps(empty, ops, opts);
    const again = mergeOps(first.state, ops, opts);
    expect(again.touched.size).toBe(0);
    expect(again.conflicts).toEqual([]);
  });

  it('a later delete wins over earlier edits', () => {
    const r = mergeOps(empty, [op(1, 'a', { title: 'x' }), op(2, 'b', {}, 'delete')], opts);
    expect(r.state.get(K)?.deletedHlc).toBe(h(2, 'b'));
    expect(r.conflicts).toEqual([]);
  });

  it('an edit after a delete does not resurrect the row; it is a conflict', () => {
    const r = mergeOps(empty, [op(1, 'b', {}, 'delete'), op(3, 'a', { title: 'y' })], opts);
    expect(r.state.get(K)?.deletedHlc).toBe(h(1, 'b'));
    expect(r.conflicts).toEqual([
      { kind: 'edited_after_delete', key: K, op: op(3, 'a', { title: 'y' }) },
    ]);
  });

  it('long text changed on both sides keeps the loser as a conflicted copy', () => {
    const r = mergeOps(
      empty,
      [op(1, 'a', { description: 'A' }), op(2, 'b', { description: 'B' })],
      opts,
    );
    expect(valueOf(r.state, 'description')).toBe('B');
    expect(r.conflicts).toMatchObject([
      { kind: 'text_conflict', field: 'description', kept: { value: 'B' }, lost: { value: 'A' } },
    ]);
  });

  it('long text changed only before the last sync is not a conflict', () => {
    const r = mergeOps(
      empty,
      [op(1, 'a', { description: 'A' }), op(5, 'b', { description: 'B' })],
      {
        ...opts,
        lastSyncHlc: h(2, 'z'),
      },
    );
    expect(r.conflicts).toEqual([]);
  });

  it('result does not depend on op order (property)', () => {
    const arbOp = fc
      .record({
        ms: fc.integer({ min: 0, max: 20 }),
        device: fc.constantFrom('a', 'b', 'c'),
        del: fc.boolean(),
        field: fc.constantFrom('title', 'done', 'due'),
        value: fc.integer(),
        id: fc.constantFrom('t1', 't2'),
      })
      .map((r) =>
        op(r.ms, r.device, r.del ? {} : { [r.field]: r.value }, r.del ? 'delete' : 'upsert', r.id),
      );
    fc.assert(
      fc.property(fc.array(arbOp, { maxLength: 12 }), fc.integer(), (ops, seed) => {
        // Same HLC means same event in a real log; drop accidental duplicates with other payloads.
        const unique = [...new Map(ops.map((o) => [`${o.entityId}|${o.hlc}`, o])).values()];
        const shuffled = [...unique].sort(
          (x, y) => ((x.hlc.charCodeAt(14) * seed) % 7) - ((y.hlc.charCodeAt(14) * seed) % 7),
        );
        const a = mergeOps(empty, unique, opts).state;
        const b = mergeOps(empty, shuffled, opts).state;
        expect([...b.entries()].sort()).toEqual([...a.entries()].sort());
      }),
    );
  });
});

describe('matchProfile', () => {
  const local = [{ profileId: 'p1', username: 'neo', hasPassword: true }];

  it('same profileId and username is the same profile', () => {
    expect(matchProfile({ profileId: 'p1', username: 'neo' }, local)).toMatchObject({
      kind: 'same',
    });
  });

  it('unknown profile can be imported', () => {
    expect(matchProfile({ profileId: 'p2', username: 'trin' }, local)).toEqual({ kind: 'new' });
  });

  it('refuses same username with a different profileId', () => {
    expect(matchProfile({ profileId: 'p2', username: 'neo' }, local)).toEqual({
      kind: 'similar_exists',
      message: SIMILAR_PROFILE_MESSAGE,
    });
  });

  it('refuses same profileId under another username', () => {
    expect(matchProfile({ profileId: 'p1', username: 'trin' }, local)).toMatchObject({
      kind: 'mismatch',
    });
  });
});

describe('syncBlocker', () => {
  it('needs a password, then a recovery key', () => {
    expect(syncBlocker({ hasPassword: false, hasRecoveryKey: true })).toBe('no_password');
    expect(syncBlocker({ hasPassword: true, hasRecoveryKey: false })).toBe('no_recovery_key');
    expect(syncBlocker({ hasPassword: true, hasRecoveryKey: true })).toBeNull();
  });
});

describe('consentPlan', () => {
  const none = { projects: 0, tasks: 0, notes: 0, attachments: 0, newestChangeUtc: null };
  const some = { ...none, tasks: 3, newestChangeUtc: 1 };

  it('asks only when both sides have data', () => {
    expect(consentPlan(some, some)).toEqual({
      kind: 'choose',
      choices: ['merge', 'use_other', 'keep_this'],
    });
    expect(consentPlan(some, none)).toEqual({ kind: 'confirm_send' });
    expect(consentPlan(none, some)).toEqual({ kind: 'apply_silently' });
    expect(consentPlan(none, none)).toEqual({ kind: 'nothing_to_do' });
  });
});

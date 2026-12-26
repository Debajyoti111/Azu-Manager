// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { plusToCome, type Plus } from '@azu/app-shell';
import { AzuApp, type AgentLevel, type AgentStatus, type AgentsApi, type AzuApi } from '@azu/ui';
import { claudeCodeCommand, claudeDesktopConfig } from '../../../packages/ui/src/agents/setup.js';
import { testApi } from './support.js';

afterEach(cleanup);

const EXE = 'C:\\Program Files\\Questline\\azu-manager.exe';

function fake(initial: Partial<AgentStatus> = {}) {
  const calls: string[] = [];
  let status: AgentStatus = {
    enabled: false,
    connections: [],
    activity: [],
    exePath: EXE,
    problem: null,
    ...initial,
  };
  const ok = Promise.resolve({ ok: true as const });
  const agents: AgentsApi = {
    status: () => Promise.resolve(status),
    setEnabled: (enabled, password) => {
      calls.push(`enabled:${String(enabled)}:${password ?? '-'}`);
      if (password === 'wrong')
        return Promise.resolve({ ok: false, code: 'wrong_password', message: 'Wrong password.' });
      status = { ...status, enabled };
      return ok;
    },
    add: (name, level: AgentLevel, password) => {
      calls.push(`add:${name}:${level}:${password ?? '-'}`);
      status = {
        ...status,
        connections: [{ id: 'c1', name, level, createdMs: 1, lastUsedMs: null }],
      };
      return Promise.resolve({ ok: true, value: { token: 'qlt_secret' } });
    },
    setLevel: (id, level, password) => {
      calls.push(`level:${id}:${level}:${password ?? '-'}`);
      return ok;
    },
    revoke: (id) => {
      calls.push(`revoke:${id}`);
      status = { ...status, connections: [] };
      return ok;
    },
    saveBundle: () => Promise.resolve({ ok: true, value: true }),
    onChanged: () => () => undefined,
  };
  return { agents, calls };
}

async function open(agents: AgentsApi | undefined, locked = false, plus?: Plus) {
  const { api } = await testApi(undefined, plus ? { plus } : {});
  const profile = { ...api.profile(), hasPassword: locked };
  const shown: AzuApi = { ...api, agents, profile: () => profile };
  render(<AzuApp api={shown} appVersion="test" />);
  fireEvent.click(await screen.findByRole('button', { name: /Profiles and settings/ }));
  fireEvent.click(screen.getByRole('menuitem', { name: /Settings/ }));
  return within(await screen.findByRole('region', { name: 'Connect AI assistants' }));
}

const connection = { id: 'c1', name: 'Claude', level: 'edit', createdMs: 1, lastUsedMs: null };

describe('Connect AI assistants', () => {
  it('pauses them where Plus is still to come, and lets people turn them off', async () => {
    const { agents, calls } = fake({
      enabled: true,
      connections: [{ ...connection, level: 'edit' }],
    });
    const section = await open(agents, false, plusToCome());
    expect(await section.findByText('AI assistants are paused')).toBeTruthy();
    expect(section.getByText('Plus benefits will be coming to Windows soon.')).toBeTruthy();
    expect(section.getByText('Claude')).toBeTruthy();
    expect(section.queryByRole('button', { name: 'Add connection' })).toBeNull();
    expect(section.queryByRole('button', { name: 'See Questline Plus' })).toBeNull();
    expect(calls).toEqual([]);
    fireEvent.click(section.getByRole('button', { name: 'Turn off assistant access' }));
    await vi.waitFor(() => {
      expect(calls).toEqual(['enabled:false:-']);
    });
  });

  it('says it is a Windows feature where there is no support', async () => {
    const section = await open(undefined);
    expect(section.getByText(/works in the Questline app for Windows/)).toBeTruthy();
    expect(section.queryByRole('button')).toBeNull();
  });

  it('turns on, adds a connection and shows its setup text once', async () => {
    const { agents, calls } = fake();
    const section = await open(agents);
    fireEvent.click(await section.findByRole('button', { name: 'Turn on' }));
    fireEvent.click(await section.findByRole('button', { name: 'Add connection' }));
    const command = await section.findByRole<HTMLTextAreaElement>('textbox', { name: 'command' });
    expect(command.value).toBe(claudeCodeCommand(EXE, 'qlt_secret'));
    expect(calls).toEqual(['enabled:true:-', 'add:Claude:edit:-']);
    fireEvent.click(section.getByRole('button', { name: 'Done' }));
    expect(section.queryByRole('textbox', { name: 'command' })).toBeNull();
    expect(section.queryByDisplayValue(/qlt_secret/)).toBeNull();
  });

  it('asks the password before turning on or widening, not before narrowing', async () => {
    const { agents, calls } = fake({ enabled: false });
    const section = await open(agents, true);
    fireEvent.click(await section.findByRole('button', { name: 'Turn on' }));
    expect(calls).toEqual([]);
    const input = section.getByLabelText('Your password');
    fireEvent.change(input, { target: { value: 'wrong' } });
    fireEvent.click(section.getByRole('button', { name: 'Turn on' }));
    expect((await section.findByRole('alert')).textContent).toBe('Wrong password.');
    fireEvent.change(input, { target: { value: 'right' } });
    fireEvent.click(section.getByRole('button', { name: 'Turn on' }));
    await section.findByRole('button', { name: 'Add connection' });
    expect(calls).toEqual(['enabled:true:wrong', 'enabled:true:right']);
  });

  it('changes levels and revokes after a confirmation', async () => {
    const { agents, calls } = fake({ enabled: true, connections: [connection as never] });
    const section = await open(agents, true);
    const level = await section.findByRole('combobox', { name: 'Allowed for Claude' });
    fireEvent.change(level, { target: { value: 'read' } });
    await vi.waitFor(() => {
      expect(calls).toEqual(['level:c1:read:-']);
    });
    fireEvent.change(await section.findByRole('combobox', { name: 'Allowed for Claude' }), {
      target: { value: 'full' },
    });
    expect(section.getByLabelText('Your password')).toBeTruthy();
    fireEvent.click(section.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(section.getByRole('button', { name: 'Revoke Claude' }));
    const ask = screen.getByRole('alertdialog');
    expect(calls).toHaveLength(1);
    fireEvent.click(within(ask).getByRole('button', { name: 'Revoke' }));
    await vi.waitFor(() => {
      expect(calls).toContain('revoke:c1');
    });
  });
});

describe('when things go wrong', () => {
  it('labels how each call ended', async () => {
    const entry = (outcome: 'started' | 'done' | 'failed' | 'unknown', atMs: number) => ({
      atMs,
      connection: 'Claude',
      tool: `t_${outcome}`,
      outcome,
    });
    const { agents } = fake({
      enabled: true,
      activity: [entry('started', 4), entry('done', 3), entry('failed', 2), entry('unknown', 1)],
    });
    const section = await open(agents);
    const rows = (await section.findAllByRole('listitem')).map((li) => li.textContent);
    expect(rows[0]).toMatch(/t started \(running\)$/);
    expect(rows[1]).toMatch(/t done$/);
    expect(rows[2]).toMatch(/t failed \(not done\)$/);
    expect(rows[3]).toMatch(/t unknown \(may have been applied\)$/);
  });

  it('can still turn access off when the settings cannot be read', async () => {
    const { agents, calls } = fake();
    const status = () => Promise.reject(new Error('The assistant access file is damaged.'));
    const section = await open({ ...agents, status });
    fireEvent.click(await section.findByRole('button', { name: 'Turn off assistant access' }));
    expect(calls).toEqual(['enabled:false:-']);
  });
});

describe('setup text', () => {
  it('quotes the path and keeps the token in an environment variable', () => {
    expect(claudeCodeCommand(EXE, 't')).toBe(
      `claude mcp add --env QUESTLINE_TOKEN=t --transport stdio --scope user questline -- "${EXE}" mcp`,
    );
    expect(JSON.parse(claudeDesktopConfig(EXE, 't'))).toEqual({
      mcpServers: {
        questline: { command: EXE, args: ['mcp'], env: { QUESTLINE_TOKEN: 't' } },
      },
    });
  });
});

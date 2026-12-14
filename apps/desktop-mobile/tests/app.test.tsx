import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AzuApp, type BackupsApi } from '@azu/ui';
import { testApi } from './support.js';

afterEach(cleanup);

async function boot() {
  const env = await testApi();
  render(<AzuApp api={env.api} appVersion="test" />);
  await screen.findByRole('heading', { name: 'Wed 9 Dec' });
  return env;
}

async function quickAdd(text: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Quick add' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add' });
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: text } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe('Phase 1 screens on the real api', () => {
  it('shows the empty Today, then a task added through quick-add, and checks it off', async () => {
    await boot();
    expect(screen.getByText('Nothing due today')).toBeTruthy();

    await quickAdd('Water plants today');
    const done = await screen.findByRole('button', { name: 'Mark Water plants done' });
    expect(screen.getByText('0 of 1 done')).toBeTruthy();

    fireEvent.click(done);
    await screen.findByText('1 of 1 done');
    expect(screen.getByText(/\+\d+ XP today/).textContent).not.toBe('+0 XP today');
  });

  it('previews quick-add before creating anything', async () => {
    const env = await boot();
    fireEvent.click(screen.getByRole('button', { name: 'Quick add' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add' });
    fireEvent.change(within(dialog).getByRole('textbox'), {
      target: { value: 'Gym mon wed fri 7am' },
    });
    expect(within(dialog).getByText('Gym')).toBeTruthy();
    expect(within(dialog).getByText(/Habit · Mon Wed Fri 07:00/)).toBeTruthy();
    expect(env.raw.prepare('SELECT count(*) AS n FROM tasks').get()).toEqual({ n: 0 });
  });

  it('deletes from the editor and undoes the delete from the toast', async () => {
    const env = await boot();
    await quickAdd('Call bank today');
    fireEvent.click(await screen.findByRole('button', { name: /^Call bank/ }));
    const editor = await screen.findByRole('dialog', { name: 'Edit' });
    fireEvent.click(await within(editor).findByRole('button', { name: 'Delete' }));
    const undo = await screen.findByRole('button', { name: 'Undo' });
    await screen.findByText('Nothing due today');

    fireEvent.click(undo);
    await screen.findByRole('button', { name: 'Mark Call bank done' });
    expect(env.raw.prepare('SELECT deleted_at_utc AS d FROM tasks').get()).toEqual({ d: null });
    // Delete and restore both tell the reminder window to rebuild (§8.1.1).
    expect(env.reminderChanges.length).toBeGreaterThanOrEqual(2);
  });

  it('back closes the open sheet first', async () => {
    await boot();
    fireEvent.click(screen.getByRole('button', { name: 'Quick add' }));
    await screen.findByRole('dialog', { name: 'Add' });
    act(() => {
      window.history.back();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows habits with their week strip and projects with progress', async () => {
    await boot();
    await quickAdd('Stretch every day');
    fireEvent.click(screen.getByRole('button', { name: 'Habits' }));
    await screen.findByText('Stretch');
    expect(screen.getByText('Wed: still open')).toBeTruthy();
    expect(screen.getByText('Strength 0%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    await screen.findByText('Group tasks into a project');
    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    const sheet = await screen.findByRole('dialog', { name: 'New project' });
    fireEvent.change(within(sheet).getByLabelText('Name'), { target: { value: 'Move house' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Create project' }));
    await screen.findByRole('progressbar', { name: 'Move house progress' });
    expect(screen.getByText('0 of 0 tasks done')).toBeTruthy();
  });

  it('adds and removes a reminder from the editor', async () => {
    const env = await boot();
    await quickAdd('Dentist today 3pm');
    fireEvent.click(await screen.findByRole('button', { name: /^Dentist/ }));
    const editor = await screen.findByRole('dialog', { name: 'Edit' });
    fireEvent.click(await within(editor).findByRole('button', { name: 'Alarm' }));
    fireEvent.click(within(editor).getByRole('button', { name: 'Before start' }));
    fireEvent.change(within(editor).getByLabelText('How long before'), { target: { value: '30' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Add reminder' }));
    await within(editor).findByText('Alarm · 30 min before');
    expect(env.raw.prepare('SELECT delivery, offset_minutes AS m FROM reminders').get()).toEqual({
      delivery: 'alarm',
      m: 30,
    });
    fireEvent.click(within(editor).getByRole('button', { name: 'Remove Alarm · 30 min before' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(within(editor).queryByText('Alarm · 30 min before')).toBeNull();
  });

  it('nudges for a backup once there is progress, and restores only after confirming', async () => {
    const env = await testApi();
    const calls: string[] = [];
    const backups: BackupsApi = {
      status: () => Promise.resolve({ lastBackupUtc: null, folderSet: false }),
      exportNow: () => {
        calls.push('export');
        return Promise.resolve(true);
      },
      restore: () => {
        calls.push('restore');
        return Promise.resolve({ outcome: 'restored', rows: 3 });
      },
      pickFolder: () => Promise.resolve(false),
    };
    render(<AzuApp api={{ ...env.api, backups }} appVersion="test" />);
    await screen.findByRole('heading', { name: 'Wed 9 Dec' });
    expect(screen.queryByRole('note')).toBeNull(); // nothing worth backing up yet

    await quickAdd('Water plants today');
    fireEvent.click(await screen.findByRole('button', { name: 'Mark Water plants done' }));
    const banner = await screen.findByRole('note');
    expect(within(banner).getByText('No backup yet')).toBeTruthy();

    fireEvent.click(within(banner).getByRole('button', { name: 'Back up' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Export backup' }));
    await screen.findByText('Backup saved.');
    fireEvent.click(screen.getByRole('button', { name: 'Restore from backup…' }));
    expect(calls).toEqual(['export']);
    fireEvent.click(screen.getByRole('button', { name: 'Choose backup and replace' }));
    await screen.findByText('Restored 3 items.');
    expect(calls).toEqual(['export', 'restore']);
  });
});

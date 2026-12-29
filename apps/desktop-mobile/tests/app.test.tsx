import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { CivilDate } from '@azu/core';
import { AzuApp, dropOldSteps, type BackupsApi } from '@azu/ui';
import { testApi } from './support.js';

afterEach(cleanup);
// jsdom does no layout, so it has nothing to scroll.
Element.prototype.scrollIntoView = () => undefined;

async function boot() {
  const env = await testApi();
  render(<AzuApp api={env.api} appVersion="test" />);
  await screen.findByRole('heading', { name: /Wed 9 Dec/ });
  return env;
}

async function quickAdd(text: string, kind: 'task' | 'habit' = 'task') {
  fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
  const dialog = await screen.findByRole('dialog', { name: 'New task' });
  if (kind === 'habit') fireEvent.click(within(dialog).getByRole('button', { name: 'Habit' }));
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Title' }), {
    target: { value: text },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: `Add ${kind}` }));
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
    expect(screen.getByText('20 / 100 XP today')).toBeTruthy();
  });

  it('keeps a finished task in its place and announces the sweep and the level it brings', async () => {
    await boot();
    await quickAdd('Water plants today');
    fireEvent.click(await screen.findByRole('button', { name: 'Mark Water plants done' }));
    const unlock = within(await screen.findByRole('dialog', { name: 'Pip' }));
    expect(unlock.getByText('Daily sweep')).toBeTruthy();
    fireEvent.click(unlock.getByRole('button', { name: 'Later' }));
    expect(await screen.findByRole('button', { name: 'Mark Water plants not done' })).toBeTruthy();
  });

  it('ticks a habit off from the Habits tab, and back', async () => {
    const env = await boot();
    await quickAdd('Read every day', 'habit');
    fireEvent.click(screen.getByRole('button', { name: 'Habits' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mark Read done today' }));
    await screen.findByText('1 of 1 done today');
    const states = () =>
      env.raw.prepare('SELECT state AS s FROM task_occurrences WHERE deleted_at_utc IS NULL').all();
    expect(states()).toEqual([{ s: 'done' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Mark Read not done today' }));
    await screen.findByText('0 of 1 done today');
  });

  it('fills the fields from the title before creating anything', async () => {
    const env = await boot();
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
    const dialog = await screen.findByRole('dialog', { name: 'New task' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Gym mon wed fri 7am' },
    });
    // It repeats, but a task becomes a habit only when asked to.
    expect(screen.getByRole('dialog', { name: 'New task' })).toBe(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make it a habit' }));
    expect(
      within(dialog).getByText('Named “Gym”. Shows on Today every Mon, Wed and Fri.'),
    ).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'New habit' })).toBe(dialog);
    expect(
      within(dialog).getByRole('button', { name: 'Monday' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      within(dialog).getByRole('button', { name: 'Tuesday' }).getAttribute('aria-pressed'),
    ).toBe('false');
    expect(env.raw.prepare('SELECT count(*) AS n FROM tasks').get()).toEqual({ n: 0 });
  });

  it('sets start, end and a reminder while creating', async () => {
    const env = await boot();
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
    const dialog = await screen.findByRole('dialog', { name: 'New task' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Dentist' },
    });
    fireEvent.change(within(dialog).getByLabelText('Start time'), { target: { value: '14:00' } });
    fireEvent.change(within(dialog).getByLabelText('End time'), { target: { value: '13:00' } });
    expect(within(dialog).getByText('The end time must be after the start time.')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('End time'), { target: { value: '15:00' } });
    // Moving the start keeps the length.
    fireEvent.change(within(dialog).getByLabelText('Start time'), { target: { value: '15:00' } });
    expect(within(dialog).getByText('Takes 1 h.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /^Advanced/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Before start' }));
    fireEvent.change(within(dialog).getByLabelText('How long before'), { target: { value: '10' } });
    fireEvent.change(within(dialog).getByLabelText(/^Type of the reminder/), {
      target: { value: 'alarm' },
    });
    expect(
      within(dialog).getByText(/An alarm rings 10 min before the start, until you stop it\./),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add task' }));
    await screen.findByRole('button', { name: 'Mark Dentist done' });
    expect(env.raw.prepare('SELECT start_time AS s, end_time AS e FROM tasks').get()).toEqual({
      s: '15:00',
      e: '16:00',
    });
    expect(env.raw.prepare('SELECT delivery, offset_minutes AS m FROM reminders').get()).toEqual({
      delivery: 'alarm',
      m: 10,
    });
  });

  it('the + button makes what the current tab lists', async () => {
    await boot();
    fireEvent.click(screen.getByRole('button', { name: 'Habits' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add habit' }));
    await screen.findByRole('dialog', { name: 'New habit' });
    act(() => {
      window.history.back();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    fireEvent.click(screen.getByRole('button', { name: 'Logs' }));
    fireEvent.click(await screen.findByRole('button', { name: 'New log' }));
    await screen.findByRole('dialog', { name: 'What are you writing?' });
  });

  it('deletes from the editor and undoes the delete from the toast', async () => {
    const env = await boot();
    await quickAdd('Call bank today');
    fireEvent.click(await screen.findByRole('button', { name: /^Call bank/ }));
    const editor = await screen.findByRole('dialog', { name: 'Edit task' });
    fireEvent.click(await within(editor).findByRole('button', { name: 'Move to Trash' }));
    // Cancel keeps it; only the confirm deletes.
    let ask = await screen.findByRole('alertdialog', { name: 'Move “Call bank” to Trash?' });
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(env.raw.prepare('SELECT deleted_at_utc AS d FROM tasks').get()).toEqual({ d: null });
    fireEvent.click(within(editor).getByRole('button', { name: 'Move to Trash' }));
    ask = await screen.findByRole('alertdialog', { name: 'Move “Call bank” to Trash?' });
    expect(
      within(ask).getByRole('button', { name: 'Move to Trash' }).querySelector('svg'),
    ).toBeTruthy();
    fireEvent.click(within(ask).getByRole('button', { name: 'Move to Trash' }));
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
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
    await screen.findByRole('dialog', { name: 'New task' });
    act(() => {
      window.history.back();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('back closes a menu before the page under it', async () => {
    const { api } = await boot();
    await api.createProject({
      title: 'Thesis',
      dates: { start: '2026-12-01' as CivilDate, end: null },
    });
    const back = async () => {
      act(() => {
        window.history.back();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
    };
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    fireEvent.click(await screen.findByRole('button', { name: /Thesis/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add to this project' }));
    // The first touch of Android's edge swipe is not a tap beside the menu.
    fireEvent.pointerDown(document.body);
    expect(screen.getByRole('menu')).toBeTruthy();
    await back();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add to this project' })).toBeTruthy();
    await back();
    expect(screen.queryByRole('button', { name: 'Add to this project' })).toBeNull();
  });

  it('forgets the steps of before when the page restarts', async () => {
    const { api } = await boot();
    await api.createProject({
      title: 'Thesis',
      dates: { start: '2026-12-01' as CivilDate, end: null },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    fireEvent.click(await screen.findByRole('button', { name: /Thesis/ }));
    await screen.findByRole('button', { name: 'Add to this project' });
    expect(window.history.state).not.toBeNull();
    cleanup();
    await dropOldSteps();
    expect(window.history.state).toBeNull();
  });

  it('shows habits with their week strip and projects with progress', async () => {
    await boot();
    await quickAdd('Stretch every day', 'habit');
    fireEvent.click(screen.getByRole('button', { name: 'Habits' }));
    await screen.findByText('Stretch');
    expect(screen.getByText('Wed: still open')).toBeTruthy();
    expect(screen.getByText('Strength 0%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    await screen.findByText('Start a project');
    fireEvent.click(screen.getByRole('button', { name: 'New project' }));
    const sheet = await screen.findByRole('dialog', { name: 'New project' });
    fireEvent.change(within(sheet).getByLabelText('Name'), { target: { value: 'Move house' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Create project' }));
    // A new project opens at once; its card waits on the Projects page.
    await screen.findByRole('heading', { name: 'Move house' });
    act(() => {
      window.history.back();
    });
    const card = await screen.findByRole('button', { name: /Move house.*0%\s*of tasks\s*done/ });
    expect(within(card).getByText('No tasks yet')).toBeTruthy();
  });

  it('shows another day from the rail and the calendar, and filters Today by project', async () => {
    const env = await testApi();
    const thesis = await env.api.createProject({
      title: 'Thesis',
      dates: { start: '2026-12-01' as CivilDate, end: null },
    });
    if (!thesis.ok) throw new Error('project');
    const at = (date: string) => ({
      kind: 'once' as const,
      horizon: 'dated' as const,
      date: date as CivilDate,
      startTime: null,
      endTime: null,
    });
    await env.api.createTask({
      title: 'Write intro',
      schedule: at('2026-12-09'),
      projectId: thesis.value.id,
    });
    await env.api.createTask({ title: 'Buy milk', schedule: at('2026-12-09') });
    await env.api.createTask({ title: 'Book dentist', schedule: at('2026-12-10') });
    render(<AzuApp api={env.api} appVersion="test" />);
    await screen.findByRole('button', { name: 'Today, Wed 9 Dec' });
    await screen.findByText('Write intro');

    fireEvent.click(await screen.findByRole('button', { name: 'Thesis' }));
    await screen.findByText('0 of 1 done');
    expect(screen.queryByText('Buy milk')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    await screen.findByText('Buy milk');

    fireEvent.click(screen.getByRole('button', { name: /^Thu 10 Dec/ }));
    await screen.findByRole('button', { name: 'Thu 10 Dec' });
    await screen.findByText('Book dentist');
    expect(screen.queryByText('Write intro')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to today' }));
    await screen.findByRole('button', { name: 'Today, Wed 9 Dec' });

    fireEvent.click(screen.getByRole('button', { name: 'Today, Wed 9 Dec' }));
    const map = await screen.findByRole('dialog', { name: 'Quest map' });
    fireEvent.click(within(map).getByRole('button', { name: 'Tomorrow' }));
    await screen.findByText('Book dentist');
    expect(screen.queryByRole('dialog', { name: 'Quest map' })).toBeNull();
  });

  it('sets, changes and takes off reminders in the editor with one tap each', async () => {
    const env = await boot();
    await quickAdd('Dentist today 3pm');
    fireEvent.click(await screen.findByRole('button', { name: /^Dentist/ }));
    const editor = await screen.findByRole('dialog', { name: 'Edit task' });
    const live = () =>
      env.raw
        .prepare(
          `SELECT delivery AS d, trigger_mode AS t, offset_minutes AS b, after_minutes AS a
           FROM reminders WHERE deleted_at_utc IS NULL ORDER BY trigger_mode, after_minutes`,
        )
        .all();
    const e = within(editor);
    expect(e.queryByRole('button', { name: /Add reminder/ })).toBeNull();
    fireEvent.click(await e.findByRole('button', { name: 'Before start' }));
    await e.findByText(/14:45/);
    // A second tap before the first one shows changes nothing.
    fireEvent.click(e.getByRole('button', { name: 'After start' }));
    fireEvent.click(e.getByRole('button', { name: 'After start' }));
    await e.findByText(/15:15/);
    expect(live()).toEqual([
      { d: 'notification', t: 'at_start', b: null, a: 15 },
      { d: 'notification', t: 'minutes_before', b: 15, a: null },
    ]);
    fireEvent.change(e.getByLabelText('How long before'), { target: { value: '30' } });
    await e.findByText(/14:30/);
    fireEvent.change(e.getByLabelText('Type of the reminder 30 min before the start'), {
      target: { value: 'alarm' },
    });
    await e.findByText('An alarm rings until you stop it.');
    fireEvent.click(e.getByRole('button', { name: 'After start' }));
    await screen.findByText('Reminder removed.');
    await waitFor(() => {
      expect(e.queryByText(/15:15/)).toBeNull();
    });
    expect(live()).toEqual([{ d: 'alarm', t: 'minutes_before', b: 30, a: null }]);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await e.findByText(/15:15/);
  });

  it('adds another reminder of the same kind, up to five, and each keeps its place', async () => {
    const env = await boot();
    await quickAdd('Dentist today 3pm');
    fireEvent.click(await screen.findByRole('button', { name: /^Dentist/ }));
    const e = within(await screen.findByRole('dialog', { name: 'Edit task' }));
    expect(e.queryByRole('button', { name: 'Add another reminder' })).toBeNull();
    fireEvent.click(await e.findByRole('button', { name: 'Before start' }));
    await e.findByText(/14:45/);
    const more = async (label: string, shows: RegExp) => {
      env.clock.advance(1000);
      fireEvent.click(e.getByRole('button', { name: 'Add another reminder' }));
      const group = within(e.getByRole('group', { name: 'Another reminder' }));
      fireEvent.click(group.getByRole('button', { name: label }));
      await e.findByText(shows);
      expect(e.queryByRole('group', { name: 'Another reminder' })).toBeNull();
    };
    await more('Before start', /14:30/);
    fireEvent.change(e.getByLabelText('How long before'), { target: { value: '120' } });
    await e.findByText(/13:00/);
    expect(e.getByLabelText<HTMLSelectElement>('How long before').value).toBe('120');
    expect(e.getByLabelText<HTMLSelectElement>('How long before, reminder 2').value).toBe('30');
    await more('At start', /15:00/);
    await more('At start', /An alarm rings until you stop it/);
    await more('After start', /15:15/);
    e.getByText('That is the most: five reminders.');
    expect(e.queryByRole('button', { name: 'Add another reminder' })).toBeNull();
    fireEvent.click(e.getByRole('button', { name: 'Remove the reminder 30 min before the start' }));
    await waitFor(() => {
      expect(e.queryByText(/14:30/)).toBeNull();
    });
    expect(
      env.raw.prepare('SELECT count(*) AS n FROM reminders WHERE deleted_at_utc IS NULL').get(),
    ).toEqual({ n: 4 });
  });

  it('asks for the time a reminder needs and says it is not set until then', async () => {
    const env = await boot();
    const { api } = env;
    await quickAdd('Read every day', 'habit');
    const id = env.raw.prepare('SELECT id FROM tasks').get()?.['id'] as never;
    fireEvent.click(screen.getByRole('button', { name: 'Habits' }));
    const open = async () => {
      fireEvent.click(await screen.findByRole('button', { name: /^Read/ }));
      return within(await screen.findByRole('dialog', { name: 'Edit habit' }));
    };
    let e = await open();
    fireEvent.click(e.getByRole('button', { name: 'At end' }));
    expect(e.getByText('Not set yet. Fill this in to be reminded:')).toBeTruthy();
    fireEvent.click(e.getByRole('button', { name: 'Save' }));
    await e.findByText(/Your reminder is not set: it needs a start and an end time/);
    fireEvent.change(e.getByLabelText('Start time for the reminder'), {
      target: { value: '07:00' },
    });
    fireEvent.change(e.getByLabelText('End time for the reminder'), { target: { value: '08:00' } });
    expect(e.queryByText(/Not set yet/)).toBeNull();
    fireEvent.click(e.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved. Reminder: Notification at the end.');
    expect((await api.task(id))?.reminders.map((r) => r.trigger)).toEqual([{ mode: 'at_due' }]);

    // Taking the time away says what it does to the reminder.
    e = await open();
    fireEvent.click(e.getByRole('button', { name: 'Clear end time' }));
    expect(e.getByText(/Off: it needs an end time/)).toBeTruthy();
    fireEvent.click(e.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved. Reminder off, its time is gone: Notification at the end.');
  });

  it('lets a reminder that lost its time be changed together with the new time', async () => {
    const env = await boot();
    await quickAdd('Dentist today 3pm');
    const id = env.raw.prepare('SELECT id FROM tasks').get()?.['id'] as never;
    await env.api.addReminder(id, {
      delivery: 'notification',
      trigger: { mode: 'minutes_before', offsetMinutes: 15 },
    });
    const task = (await env.api.task(id))?.task;
    if (task?.schedule.horizon !== 'dated') throw new Error('not dated');
    await env.api.updateTask(id, { schedule: { ...task.schedule, startTime: null } });
    fireEvent.click(screen.getByRole('button', { name: 'Habits' }));
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Dentist/ }));
    const e = within(await screen.findByRole('dialog', { name: 'Edit task' }));
    fireEvent.change(e.getByLabelText('How long before'), { target: { value: '30' } });
    await e.findByText('30 min before the start');
    fireEvent.change(e.getByLabelText('Start time for the reminder'), {
      target: { value: '16:00' },
    });
    fireEvent.click(e.getByRole('button', { name: 'Save' }));
    await waitFor(async () => {
      expect((await env.api.task(id))?.reminders.map((r) => r.trigger)).toEqual([
        { mode: 'minutes_before', offsetMinutes: 30 },
      ]);
    });
  });

  it('keeps a reminder at a clock time that an earlier version set', async () => {
    const env = await boot();
    await quickAdd('Vitamins every day', 'habit');
    const id = env.raw.prepare('SELECT id FROM tasks').get()?.['id'] as never;
    await env.api.addReminder(id, {
      delivery: 'alarm',
      trigger: { mode: 'custom_time', customDate: null, customTime: '20:00' as never },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Habits' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Vitamins/ }));
    const e = within(await screen.findByRole('dialog', { name: 'Edit habit' }));
    expect(e.getByText('At 20:00')).toBeTruthy();
    fireEvent.change(e.getByLabelText('Type of the reminder at 20:00'), {
      target: { value: 'notification' },
    });
    await waitFor(async () => {
      expect((await env.api.task(id))?.reminders).toMatchObject([
        { delivery: 'notification', trigger: { mode: 'custom_time', customTime: '20:00' } },
      ]);
    });
  });

  it('does not add a task while its reminder lacks a time', async () => {
    const env = await boot();
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
    const e = within(await screen.findByRole('dialog', { name: 'New task' }));
    fireEvent.change(e.getByRole('textbox', { name: 'Title' }), { target: { value: 'Post' } });
    fireEvent.click(e.getByRole('button', { name: /^Advanced/ }));
    fireEvent.click(e.getByRole('button', { name: 'At start' }));
    fireEvent.click(e.getByRole('button', { name: 'Add task' }));
    await e.findByText(/Your reminder is not set: it needs a start time/);
    expect(env.raw.prepare('SELECT count(*) AS n FROM tasks').get()).toEqual({ n: 0 });
    fireEvent.change(e.getByLabelText('Start time for the reminder'), {
      target: { value: '18:00' },
    });
    fireEvent.click(e.getByRole('button', { name: 'After start' }));
    fireEvent.click(e.getByRole('button', { name: 'Add task' }));
    await waitFor(() => {
      expect(
        env.raw.prepare('SELECT after_minutes AS a FROM reminders ORDER BY after_minutes').all(),
      ).toEqual([{ a: null }, { a: 15 }]);
    });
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
    await screen.findByRole('heading', { name: /Wed 9 Dec/ });
    expect(screen.queryByRole('note')).toBeNull(); // nothing worth backing up yet

    await quickAdd('Water plants today');
    fireEvent.click(await screen.findByRole('button', { name: 'Mark Water plants done' }));
    // The first cleared day is also the second level.
    fireEvent.click(await screen.findByRole('button', { name: 'Later' }));
    // Not on the first day, where it would push the list away under the first ticks.
    expect(screen.queryByRole('note')).toBeNull();
    env.clock.set(env.clock.nowUtcMs() + 86_400_000);
    fireEvent.click(await screen.findByRole('button', { name: 'Habits' }));
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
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

  it('asks for the password or recovery key of a locked backup', async () => {
    const env = await testApi();
    const tried: string[] = [];
    const backups: BackupsApi = {
      status: () => Promise.resolve({ lastBackupUtc: null, folderSet: false }),
      exportNow: () => Promise.resolve(true),
      restore: () => Promise.resolve({ outcome: 'locked' }),
      unlock: (secret) => {
        tried.push(secret);
        return Promise.resolve(
          secret === 'right'
            ? { outcome: 'restored', rows: 2 }
            : {
                outcome: 'failed',
                message: 'That password or recovery key does not open this backup.',
              },
        );
      },
    };
    render(<AzuApp api={{ ...env.api, backups }} appVersion="test" />);
    await screen.findByRole('heading', { name: /Wed 9 Dec/ });
    fireEvent.click(screen.getByRole('button', { name: /Profiles and settings/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Restore from backup…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose backup and replace' }));
    const field = await screen.findByLabelText('Password or recovery key');
    fireEvent.change(field, { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock and restore' }));
    await screen.findByText('That password or recovery key does not open this backup.');
    fireEvent.change(screen.getByLabelText('Password or recovery key'), {
      target: { value: 'right' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock and restore' }));
    await screen.findByText('Restored 2 items.');
    expect(tried).toEqual(['wrong', 'right']);
    expect(screen.queryByLabelText('Password or recovery key')).toBeNull();
  });

  it('adds to the project and the day in view, and shows the Inbox for a later day', async () => {
    const env = await testApi();
    const thesis = await env.api.createProject({
      title: 'Thesis',
      dates: { start: '2026-12-01' as CivilDate, end: null },
    });
    if (!thesis.ok) throw new Error('project');
    render(<AzuApp api={env.api} appVersion="test" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Thesis' }));
    fireEvent.click(screen.getByRole('button', { name: /^Fri 11 Dec/ }));
    await screen.findByRole('button', { name: 'Fri 11 Dec' });

    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
    const dialog = await screen.findByRole('dialog', { name: /task/i });
    expect(within(dialog).getByText(/Inbox, under Planned/).textContent).toContain('Thesis');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Write intro' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add task' }));

    // The day in view shows it, so the page stays; the message leads to the Inbox.
    fireEvent.click(await screen.findByRole('button', { name: 'Open Inbox' }));
    const inbox = await screen.findByRole('region', { name: 'Inbox' });
    await within(inbox).findByText('Write intro');
    expect(env.raw.prepare('SELECT project_id AS p, start_date AS d FROM tasks').get()).toEqual({
      p: thesis.value.id,
      d: '2026-12-11',
    });
  });

  it('moves a task through the stages with one button, and back with Undo', async () => {
    const env = await testApi();
    const thesis = await env.api.createProject({
      title: 'Thesis',
      dates: { start: '2026-12-01' as CivilDate, end: null },
    });
    if (!thesis.ok) throw new Error('project');
    await env.api.createTask({
      title: 'Write intro',
      projectId: thesis.value.id,
      schedule: { kind: 'once', horizon: 'unscheduled' },
    });
    const status = () => env.raw.prepare('SELECT status AS s FROM tasks').get();
    render(<AzuApp api={env.api} appVersion="test" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Projects' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Thesis|Thesis.*done/ }));
    fireEvent.click(await screen.findByRole('tab', { name: /Tasks/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Start: Write intro' }));
    const undo = await screen.findByRole('button', { name: 'Undo' });
    expect(status()).toEqual({ s: 'in_progress' });
    fireEvent.click(undo);
    await screen.findByRole('button', { name: 'Start: Write intro' });
    expect(status()).toEqual({ s: 'pending' });
  });

  it('saves a note and goes back with Done', async () => {
    const env = await boot();
    fireEvent.click(screen.getByRole('button', { name: 'Logs' }));
    fireEvent.click(await screen.findByRole('button', { name: 'New log' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Note/ }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Title' }), {
      target: { value: 'Packing list' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await screen.findByText('Note saved.');
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    });
    expect(env.raw.prepare('SELECT title AS t FROM notes').all()).toEqual([{ t: 'Packing list' }]);
  });

  it('keeps what was edited when the editor is closed, and Undo takes it back', async () => {
    const env = await boot();
    await quickAdd('Call bank today');
    fireEvent.click(await screen.findByRole('button', { name: /^Call bank/ }));
    const editor = await screen.findByRole('dialog', { name: 'Edit task' });
    fireEvent.change(await within(editor).findByLabelText('Title'), {
      target: { value: 'Call the bank' },
    });
    fireEvent.change(within(editor).getByLabelText('New subtask'), {
      target: { value: 'Find the number' },
    });
    const close = within(editor).getAllByRole('button', { name: 'Close' })[0];
    if (!close) throw new Error('no close button');
    fireEvent.click(close);
    const undo = await screen.findByRole('button', { name: 'Undo' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Edit task' })).toBeNull();
    });
    const title = () => env.raw.prepare('SELECT title AS t FROM tasks').get();
    expect(title()).toEqual({ t: 'Call the bank' });
    expect(env.raw.prepare('SELECT text AS t FROM subtasks').get()).toEqual({
      t: 'Find the number',
    });
    fireEvent.click(undo);
    await waitFor(() => {
      expect(title()).toEqual({ t: 'Call bank' });
    });
  });

  it('saves a chosen reminder at once, before Save', async () => {
    const env = await boot();
    await quickAdd('Dentist today 3pm');
    fireEvent.click(await screen.findByRole('button', { name: /^Dentist/ }));
    const editor = await screen.findByRole('dialog', { name: 'Edit task' });
    fireEvent.click(await within(editor).findByRole('button', { name: 'At start' }));
    await waitFor(() => {
      expect(env.raw.prepare('SELECT delivery AS d FROM reminders').all()).toEqual([
        { d: 'notification' },
      ]);
    });
  });

  it('finds notes and projects in the one search', async () => {
    const env = await testApi();
    await env.api.createProject({
      title: 'Goa trip',
      dates: { start: '2026-12-01' as CivilDate, end: null },
    });
    await env.api.saveNote({
      kind: 'note',
      title: 'Packing list',
      format: 'markdown',
      body: 'Charger for goa',
    });
    render(<AzuApp api={env.api} appVersion="test" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Search' }));
    fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'goa' } });
    await screen.findByRole('button', { name: /^Goa trip/ });
    fireEvent.click(screen.getByRole('button', { name: /^Packing list/ }));
    await screen.findByRole('region', { name: 'Note' });
  });

  it('brings overdue tasks to today, and does not celebrate a deleted one', async () => {
    const env = await testApi();
    const at = (date: string) => ({
      kind: 'once' as const,
      horizon: 'dated' as const,
      date: date as CivilDate,
      startTime: null,
      endTime: null,
    });
    const done = await env.api.createTask({ title: 'Water plants', schedule: at('2026-12-09') });
    if (!done.ok) throw new Error('task');
    await env.api.setCompleted(done.value.id, true);
    await env.api.createTask({ title: 'Pay rent', schedule: at('2026-12-07') });
    render(<AzuApp api={env.api} appVersion="test" />);
    await screen.findByText('Pay rent');
    fireEvent.click(screen.getByRole('button', { name: 'Move to today' }));
    await screen.findByText('1 task moved to today.');
    expect(
      env.raw.prepare("SELECT start_date AS d FROM tasks WHERE title = 'Pay rent'").get(),
    ).toEqual({ d: '2026-12-09' });

    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Overdue' })).toBeNull();
    });
    fireEvent.click(await screen.findByRole('button', { name: /Pay rent(?! done)/ }));
    const editor = await screen.findByRole('dialog', { name: 'Edit task' });
    fireEvent.click(await within(editor).findByRole('button', { name: 'Move to Trash' }));
    const ask = await screen.findByRole('alertdialog');
    fireEvent.click(within(ask).getByRole('button', { name: 'Move to Trash' }));
    await screen.findByText('1 of 1 done');
    expect(screen.queryByText('Daily sweep!')).toBeNull();
  });

  it('keeps what a level unlocked, and reaches each level once', async () => {
    const { api } = await testApi();
    expect(api.reachLevel(5)).toBe(true);
    expect(api.reachLevel(5)).toBe(false);
    expect(api.reachLevel(3)).toBe(false);
    expect(api.keptLooks().length).toBeGreaterThan(0);
  });

  it('keeps the reminder and the step when the editor is closed, and Undo takes both back', async () => {
    const { api } = await boot();
    await quickAdd('Milk today');
    const [item] = (await api.today()).view.anytime;
    const id = item?.task.id;
    if (!id) throw new Error('not added');
    fireEvent.click(screen.getByRole('button', { name: /^Milk/ }));
    const editor = within(await screen.findByRole('dialog', { name: 'Edit task' }));
    fireEvent.change(editor.getByRole('textbox', { name: 'New subtask' }), {
      target: { value: 'Two litres' },
    });
    fireEvent.click(editor.getByRole('button', { name: 'At start' }));
    fireEvent.change(editor.getByLabelText('Start time for the reminder'), {
      target: { value: '17:00' },
    });
    fireEvent.click(editor.getByRole('button', { name: 'Close' }));
    await screen.findByText(/Reminder: Notification at the start\./);
    const saved = await api.task(id);
    expect([saved?.subtasks.length, saved?.reminders.length]).toEqual([1, 1]);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(async () => {
      const back = await api.task(id);
      expect([back?.subtasks.length, back?.reminders.length]).toEqual([0, 0]);
    });
  });

  it('offers a closed draft again, and lets the date typed last win', async () => {
    await boot();
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
    const open = async () => within(await screen.findByRole('dialog', { name: 'New task' }));
    let form = await open();
    fireEvent.click(form.getByRole('button', { name: 'In a week' }));
    expect(form.getByLabelText<HTMLInputElement>('Date').value).toBe('2026-12-16');
    fireEvent.change(form.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Pay rent friday' },
    });
    expect(form.getByLabelText<HTMLInputElement>('Date').value).toBe('2026-12-11');
    fireEvent.click(form.getByRole('button', { name: 'Close' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Keep writing' }));
    form = await open();
    expect(form.getByRole<HTMLInputElement>('textbox', { name: 'Title' }).value).toBe(
      'Pay rent friday',
    );
    expect(form.getByLabelText<HTMLInputElement>('Date').value).toBe('2026-12-11');
  });

  it('asks a habit for its name and keeps the days and time that were typed', async () => {
    await boot();
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
    const form = within(await screen.findByRole('dialog', { name: 'New task' }));
    fireEvent.click(form.getByRole('button', { name: 'Habit' }));
    fireEvent.change(form.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'every monday 7am' },
    });
    expect(form.getByText('Add a name, such as “Yoga”.')).toBeTruthy();
    expect(form.getByLabelText<HTMLInputElement>('Start time').value).toBe('07:00');
  });
});

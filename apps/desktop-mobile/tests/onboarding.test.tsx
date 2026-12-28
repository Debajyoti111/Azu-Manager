import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AzuApp, type DeviceApi, type NotificationsApi } from '@azu/ui';
import { testApi } from './support.js';

afterEach(cleanup);

const notifications: NotificationsApi = {
  status: () =>
    Promise.resolve({ notificationsEnabled: true, exactAlarms: false, fullScreen: true }),
  requestPermission: () => Promise.resolve(true),
  openExactAlarmSettings: () => Promise.resolve(),
  openNotificationSettings: () => Promise.resolve(),
  openFullScreenSettings: () => Promise.resolve(),
};

function fakeDevice(shared: string[]): DeviceApi {
  return {
    info: () => Promise.resolve({ maker: 'xiaomi', osVersion: '14' }),
    share: (text) => {
      shared.push(text);
      return Promise.resolve();
    },
    openAppSettings: () => Promise.resolve(),
    setBarStyle: () => Promise.resolve(),
  };
}

describe('first run and tester report', () => {
  it('reaches a checked-off first habit through onboarding, with the battery tip', async () => {
    const env = await testApi(undefined, { onboarded: false });
    render(<AzuApp api={{ ...env.api, notifications, device: fakeDevice([]) }} appVersion="t" />);

    await screen.findByRole('heading', { name: 'Welcome to Questline' });
    fireEvent.click(screen.getByRole('button', { name: 'Add these habits' }));
    await screen.findByRole('heading', { name: 'Never miss a quest' });
    expect(await screen.findByText(/dontkillmyapp\.com\/xiaomi/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Allow notifications' }));
    await screen.findByText('Notifications are on.');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    // The tour that follows has its own tests.
    fireEvent.keyDown(document.body, { key: 'Escape' });

    fireEvent.click(
      await screen.findByRole('button', { name: 'Mark Drink a glass of water done' }),
    );
    await screen.findByText('1 of 2 done');
    expect(await env.api.onboardingNeeded()).toBe(false);
  });

  it('skips onboarding for someone who already has tasks', async () => {
    const env = await testApi(undefined, { onboarded: false });
    await env.api.createTask({
      title: 'Old task',
      schedule: { kind: 'once', horizon: 'unscheduled' },
    });
    expect(await env.api.onboardingNeeded()).toBe(false);
  });

  it('shares a tester report with counts and times but no task titles', async () => {
    const env = await testApi();
    const shared: string[] = [];
    await env.api.createTask({
      title: 'Secret project Falcon',
      schedule: { kind: 'once', horizon: 'unscheduled' },
    });
    const [task] = await env.api.inbox();
    if (!task) throw new Error('no task');
    await env.api.setCompleted(task.id, true);
    // One firing delivered 5 minutes late, one never delivered.
    const at = Date.parse('2026-12-08T09:00:00Z');
    env.raw.exec(
      `INSERT INTO reminder_firings (reminder_id, occurrence_key, state, fire_at_utc, delivered_at_utc, updated_at_utc)
       VALUES ('r1', 'k1', 'fired', ${String(at)}, ${String(at + 5 * 60_000)}, 1),
              ('r1', 'k2', 'scheduled', ${String(at + 3_600_000)}, NULL, 1)`,
    );

    render(
      <AzuApp api={{ ...env.api, notifications, device: fakeDevice(shared) }} appVersion="9.9" />,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Profiles and settings/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Share tester report' }));
    const report = await screen.findByLabelText('Tester report text');
    const text = report.textContent;
    expect(text).toContain('App version: 9.9');
    expect(text).toContain('Phone: xiaomi, Android 14');
    expect(text).toContain('Days with something completed (last 30): 1');
    expect(text).toContain('Late reminders (over 2 minutes): 1');
    expect(text).toContain('Missed reminders: 1');
    expect(text).not.toContain('Falcon');
    expect(shared).toEqual([text]);
    // Reminders help shows what is off and offers the fix.
    const help = screen.getByRole('region', { name: 'Reminders not arriving?' });
    expect(within(help).getByText('Alarms on time: off')).toBeTruthy();
  });
});

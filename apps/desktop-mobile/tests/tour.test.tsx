import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AzuApp } from '@azu/ui';
import { placeBeside } from '../../../packages/ui/src/tour/place.js';
import { testApi } from './support.js';

beforeEach(() => {
  // jsdom lays nothing out: everything counts as shown.
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
    new DOMRect(),
  ] as unknown as DOMRectList);
  HTMLElement.prototype.scrollIntoView = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const press = (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
};

describe('the first-time tour', () => {
  it('walks through Today after the first run, once', async () => {
    const env = await testApi(undefined, { onboarded: false });
    const { unmount } = render(<AzuApp api={env.api} appVersion="t" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add these habits' }));
    // This api has no reminders, backup or sync, so the first run ends here.
    await screen.findByRole('dialog', { name: 'Your quest for today' });
    const titles: string[] = [];
    for (;;) {
      const dialog = await screen.findByRole('dialog');
      titles.push(dialog.querySelector('h2')?.textContent ?? '');
      if (screen.queryByRole('button', { name: 'Start' })) break;
      press('Next');
    }
    expect(titles).toEqual([
      'Your quest for today',
      'Look at any day',
      'Add something new',
      'Habits',
      'Projects',
      'Logs',
      'You',
    ]);
    press('Start');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(env.api.takeTour()).toBe(false);

    unmount();
    render(<AzuApp api={env.api} appVersion="t" />);
    await screen.findByRole('button', { name: /Drink a glass of water done/ });
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('can be skipped at the first popup', async () => {
    const env = await testApi(undefined, { onboarded: false });
    render(<AzuApp api={env.api} appVersion="t" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Skip' }));
    // No task yet, so it starts at the days.
    await screen.findByRole('dialog', { name: 'Look at any day' });
    press('Skip');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('still comes when the app was closed during the first run', async () => {
    const env = await testApi(undefined, { onboarded: false });
    expect(await env.api.onboardingNeeded()).toBe(true);
    env.api.finishOnboarding();
    render(<AzuApp api={env.api} appVersion="t" />);
    await screen.findByRole('dialog', { name: 'Look at any day' });
  });

  it('is not shown to a profile from before there was a tour', async () => {
    const env = await testApi();
    expect(await env.api.onboardingNeeded()).toBe(false);
    expect(env.api.takeTour()).toBe(false);
  });
});

describe('placeBeside', () => {
  const phone = { width: 360, height: 740 };
  const popup = { width: 320, height: 150 };

  it('goes under a target at the top and over one at the bottom, arrow in line with it', () => {
    const top = placeBeside({ left: 300, top: 40, width: 48, height: 48 }, popup, phone);
    expect(top).toEqual({ side: 'below', fits: true, left: 28, top: 106, arrow: 296 });
    const tab = placeBeside({ left: 10, top: 680, width: 60, height: 56 }, popup, phone);
    expect(tab).toEqual({ side: 'above', fits: true, left: 12, top: 512, arrow: 28 });
  });

  it('goes beside a sidebar button on a wide screen', () => {
    const at = placeBeside({ left: 8, top: 200, width: 200, height: 48 }, popup, {
      width: 1280,
      height: 800,
    });
    expect(at).toEqual({ side: 'right', fits: true, left: 226, top: 149, arrow: 75 });
  });

  it('stays on the screen when it fits nowhere', () => {
    const at = placeBeside(
      { left: 0, top: 100, width: 360, height: 500 },
      { width: 336, height: 400 },
      phone,
    );
    expect(at.fits).toBe(false);
    expect(at.top).toBeGreaterThanOrEqual(12);
    expect(at.top + 400).toBeLessThanOrEqual(728);
  });
});

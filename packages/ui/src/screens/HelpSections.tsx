import { useEffect, useState } from 'react';
import type { DeviceInfo, ReminderAccess } from '../api.js';
import { useApp } from '../context.js';
import { batteryTipFor, testerReportText } from '../onboarding.js';
import { legalPage } from '../site.js';

/** "Reminders not arriving?" (§8.1.1 item 6): what the phone allows, and where to fix it. */
export function RemindersHelp() {
  const { api } = useApp();
  const n = api.notifications;
  const [access, setAccess] = useState<ReminderAccess | null>(null);
  const [device, setDevice] = useState<DeviceInfo | null>(null);

  useEffect(() => {
    let live = true;
    n?.status().then(
      (a) => {
        if (live) setAccess(a);
      },
      () => undefined,
    );
    api.device?.info().then(
      (d) => {
        if (live) setDevice(d);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, n]);

  if (!n) return null;
  const tip = device ? batteryTipFor(device.maker) : null;
  const row = (ok: boolean | undefined, label: string, fix: () => Promise<unknown>) => (
    <li className="azu-card-item">
      <span>
        {label}: {ok === undefined ? '…' : ok ? 'on' : 'off'}
      </span>
      {ok === false && (
        <button type="button" className="azu-text-button" onClick={() => void fix()}>
          Turn on
        </button>
      )}
    </li>
  );

  return (
    <section className="azu-group" aria-labelledby="azu-rem-help">
      <h2 id="azu-rem-help" className="azu-group-title">
        Reminders not arriving?
      </h2>
      {n.limitation && <p className="azu-hero">{n.limitation}</p>}
      <ul className="azu-list">
        {row(access?.notificationsEnabled, 'Notifications', () => n.openNotificationSettings())}
        {row(access?.exactAlarms, 'Alarms on time', () => n.openExactAlarmSettings())}
        {row(access?.fullScreen, 'Full-screen alarms', () => n.openFullScreenSettings())}
      </ul>
      {tip && (
        <p className="azu-muted">
          {device?.maker} phones may stop Questline in the background. Set battery use to
          Unrestricted; steps at {tip}.
        </p>
      )}
      {api.device && (
        <button
          type="button"
          className="azu-text-button"
          onClick={() => void api.device?.openAppSettings()}
        >
          Open Questline&apos;s system settings
        </button>
      )}
    </section>
  );
}

/** Version and the legal pages. Google Play wants the privacy policy reachable inside the app. */
export function About({ version }: { readonly version: string }) {
  const { api } = useApp();
  const [error, setError] = useState<string | null>(null);
  const page = (name: 'privacy' | 'terms') => () => {
    void api.openLink(legalPage(name, api.tips)).then((r) => {
      setError(r.ok ? null : r.message);
    });
  };
  return (
    <section className="azu-group" aria-labelledby="azu-about">
      <h2 id="azu-about" className="azu-group-title">
        About
      </h2>
      <p className="azu-muted">
        Questline {version}. What you write stays on this device unless you turn on sync.
      </p>
      <div className="azu-links">
        <button type="button" className="azu-text-button" onClick={page('privacy')}>
          Privacy policy
        </button>
        <button type="button" className="azu-text-button" onClick={page('terms')}>
          Terms
        </button>
      </div>
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** "Share tester report" (§11.1): the tester sees the text and picks where it goes. */
export function TesterReport({ version }: { readonly version: string }) {
  const { api } = useApp();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const build = async () => {
    const [facts, device] = await Promise.all([
      api.testerFacts(),
      api.device ? api.device.info().catch(() => null) : Promise.resolve(null),
    ]);
    return testerReportText(facts, version, device);
  };

  return (
    <section className="azu-group" aria-labelledby="azu-tester">
      <h2 id="azu-tester" className="azu-group-title">
        Tester report
      </h2>
      <p className="azu-muted">
        Counts and times only: no task names. You choose whether and where to send it.
      </p>
      <button
        type="button"
        className="azu-button"
        onClick={() => {
          setError(null);
          build().then(
            (t) => {
              setText(t);
              if (api.device) void api.device.share(t).catch(() => undefined);
            },
            (e: unknown) => {
              setError(e instanceof Error ? e.message : String(e));
            },
          );
        }}
      >
        Share tester report
      </button>
      {error && <p role="alert">{error}</p>}
      {text && (
        <pre className="azu-report" aria-label="Tester report text">
          {text}
        </pre>
      )}
    </section>
  );
}

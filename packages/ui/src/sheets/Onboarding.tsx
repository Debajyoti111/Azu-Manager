import { useEffect, useState } from 'react';
import type { DeviceInfo } from '../api.js';
import { useApp } from '../context.js';
import { QuestPath } from '../components/QuestPath.js';
import { batteryTipFor } from '../onboarding.js';
import { CloudSection } from '../sync/CloudSection.js';
import { useCloudView } from '../sync/cloud-view.js';
import { SyncProgress } from '../sync/SyncProgress.js';
import { SampleHabits } from './SampleHabits.js';

type Step = 'habits' | 'reminders' | 'backup' | 'sync';

/**
 * The 30-second first run (§11.1 item 8): sample habits, then on a phone the notification
 * permission with the maker's battery tip, then the backup folder. Every step can be skipped.
 */
export function Onboarding({ onFinish }: { readonly onFinish: () => void }) {
  const { api } = useApp();
  const cloud = useCloudView(api.cloud);
  const [signing, setSigning] = useState(false);
  const steps: Step[] = [
    'habits',
    ...(api.notifications ? (['reminders'] as const) : []),
    ...(api.backups?.pickFolder ? (['backup'] as const) : []),
    ...(cloud.state !== 'unavailable' ? (['sync'] as const) : []),
  ];
  const [index, setIndex] = useState(0);
  const [device, setDevice] = useState<DeviceInfo | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const step = steps[index];

  useEffect(() => {
    let live = true;
    api.device?.info().then(
      (d) => {
        if (live) setDevice(d);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api]);

  const next = () => {
    setNote(null);
    if (index + 1 >= steps.length) onFinish();
    else setIndex(index + 1);
  };
  const tip = device ? batteryTipFor(device.maker) : null;

  const titles: Record<Step, string> = {
    habits: 'Habits',
    reminders: 'Reminders',
    backup: 'Backup',
    sync: 'Sync',
  };
  // Sync needs a profile password, so a Google sign-in now would lead nowhere.
  const sync =
    cloud.state === 'ready'
      ? 'on'
      : !api.profile().hasPassword
        ? 'later'
        : cloud.state === 'setup'
          ? 'finish'
          : 'connect';
  const connect = () => {
    setNote(null);
    setSigning(true);
    void api.cloud?.connect().then((r) => {
      setSigning(false);
      if (!r.ok && r.code !== 'cancelled') setNote(r.message);
    });
  };

  return (
    <div
      className="azu-screen azu-onboarding"
      role="dialog"
      aria-modal="true"
      aria-labelledby="azu-onb-title"
    >
      <div className="azu-content">
        <ol
          className="azu-onb-dots"
          aria-label={`Step ${String(index + 1)} of ${String(steps.length)}`}
        >
          {steps.map((s, i) => (
            <li
              key={s}
              className={i < index ? 'is-done' : i === index ? 'is-current' : undefined}
              aria-current={i === index ? 'step' : undefined}
            >
              <span>{titles[s]}</span>
            </li>
          ))}
        </ol>
        <div className="azu-onb-card" key={step}>
          {step === 'habits' ? <QuestPath icon="star" /> : step && <OnbIcon step={step} />}
          {step === 'habits' && (
            <>
              <h1 id="azu-onb-title">Welcome to Questline</h1>
              <p className="azu-lead">
                Start with a habit or two. You can change or remove them any time.
              </p>
              <SampleHabits onDone={next} />
            </>
          )}
          {step === 'reminders' && api.notifications && (
            <>
              <h1 id="azu-onb-title">Never miss a quest</h1>
              <p className="azu-lead">
                Questline can remind you and ring alarms for tasks with a time. It needs your OK
                first.
              </p>
              {api.notifications.limitation && (
                <p className="azu-callout">{api.notifications.limitation}</p>
              )}
              <button
                type="button"
                className="azu-button azu-onb-main"
                onClick={() => {
                  void api.notifications?.requestPermission().then((granted) => {
                    setNote(
                      granted ? 'Notifications are on.' : 'You can turn them on later in Settings.',
                    );
                  });
                }}
              >
                Allow notifications
              </button>
              {tip && (
                <div className="azu-callout">
                  <p>
                    Phones from {device?.maker} often stop apps in the background, which delays
                    reminders. Set Questline&apos;s battery use to <strong>Unrestricted</strong>.
                    Steps for your phone: {tip}
                  </p>
                  {api.device && (
                    <button
                      type="button"
                      className="azu-text-button"
                      onClick={() => void api.device?.openAppSettings()}
                    >
                      Open Questline&apos;s settings
                    </button>
                  )}
                </div>
              )}
            </>
          )}
          {step === 'backup' && api.backups?.pickFolder && (
            <>
              <h1 id="azu-onb-title">Keep a safe copy</h1>
              <p className="azu-lead">
                Your data lives only on this device. Pick a folder, for example one your cloud drive
                syncs, and Questline saves a backup there every day you use it.
              </p>
              <button
                type="button"
                className="azu-button azu-onb-main"
                onClick={() => {
                  void api.backups?.pickFolder?.().then(
                    (picked) => {
                      if (picked) next();
                    },
                    () => {
                      setNote('That folder could not be used. Try another one.');
                    },
                  );
                }}
              >
                Pick a backup folder
              </button>
            </>
          )}
          {step === 'sync' && (
            <>
              <h1 id="azu-onb-title">
                {
                  {
                    connect: 'Sign in with Google to sync',
                    finish: 'One step left',
                    on: 'Sync is on',
                    later: 'Sync your devices later',
                  }[sync]
                }
              </h1>
              {/* Signing in alone turns nothing on, so the rest of the setup is done here too. */}
              {sync === 'finish' ? (
                <CloudSection />
              ) : (
                <p className="azu-lead">
                  {
                    {
                      connect:
                        'Keep your phone and PC the same. Encrypted, in your own Google Drive. After you sign in, one short step turns sync on.',
                      on: 'You are all set. To upload changes by themselves, turn on Auto-sync in Settings, under Google Drive sync.',
                      later:
                        'Sync needs a password on this profile. When you want it, set one in Settings under Account, then sign in with Google there.',
                    }[sync]
                  }
                </p>
              )}
              {cloud.state === 'ready' &&
                (cloud.activity ? (
                  <SyncProgress activity={cloud.activity} />
                ) : (
                  cloud.error && (
                    <p className="azu-error" role="alert">
                      {cloud.error.message}
                    </p>
                  )
                ))}
              {sync === 'connect' && (
                <button
                  type="button"
                  className="azu-button azu-onb-main"
                  disabled={signing}
                  onClick={connect}
                >
                  {signing ? 'Waiting for Google…' : 'Connect'}
                </button>
              )}
            </>
          )}
          {note && (
            <p className="azu-ok" role="status">
              {note}
            </p>
          )}
        </div>
        <div className="azu-actions">
          <button type="button" className="azu-text-button" onClick={next}>
            {step === 'habits'
              ? 'Skip'
              : step === 'sync' && sync === 'connect'
                ? 'Not now'
                : step === 'sync' && sync === 'finish'
                  ? 'Finish later'
                  : index + 1 >= steps.length
                    ? 'Done'
                    : 'Next'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A line icon per step; decoration only. */
function OnbIcon({ step }: { readonly step: Step }) {
  const paths: Record<Step, string> = {
    habits: 'M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z',
    reminders: 'M6 16V11a6 6 0 1112 0v5l2 2H4zM10 20a2 2 0 004 0',
    backup:
      'M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2zM12 10v6M9 13l3 3 3-3',
    sync: 'M4 11a8 8 0 0114-4l2 2M20 4v5h-5M20 13a8 8 0 01-14 4l-2-2M4 20v-5h5',
  };
  return (
    <span className="azu-onb-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="28" height="28">
        <path
          d={paths[step]}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

import { useEffect, useState } from 'react';
import type { DeviceInfo } from '../api.js';
import { useApp } from '../context.js';
import { batteryTipFor } from '../onboarding.js';
import { SampleHabits } from './SampleHabits.js';

type Step = 'habits' | 'reminders' | 'backup';

/**
 * The 30-second first run (§11.1 item 8): sample habits, then on a phone the notification
 * permission with the maker's battery tip, then the backup folder. Every step can be skipped.
 */
export function Onboarding({ onFinish }: { readonly onFinish: () => void }) {
  const { api } = useApp();
  const steps: Step[] = [
    'habits',
    ...(api.notifications ? (['reminders'] as const) : []),
    ...(api.backups?.pickFolder ? (['backup'] as const) : []),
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

  return (
    <div
      className="azu-screen azu-onboarding"
      role="dialog"
      aria-modal="true"
      aria-labelledby="azu-onb-title"
    >
      <div className="azu-content">
        <p className="azu-muted">
          Step {index + 1} of {steps.length}
        </p>
        {step === 'habits' && (
          <>
            <h1 id="azu-onb-title">Welcome to Questline</h1>
            <p>Start with a habit or two. You can change or remove them any time.</p>
            <SampleHabits onDone={next} />
          </>
        )}
        {step === 'reminders' && api.notifications && (
          <>
            <h1 id="azu-onb-title">Reminders</h1>
            <p>
              Questline can remind you and ring alarms for tasks with a time. It needs your OK
              first.
            </p>
            {api.notifications.limitation && (
              <p className="azu-muted">{api.notifications.limitation}</p>
            )}
            <button
              type="button"
              className="azu-button"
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
              <div className="azu-hero">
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
            <h1 id="azu-onb-title">Keep a copy</h1>
            <p>
              Your data lives only on this device. Pick a folder, for example one your cloud drive
              syncs, and Questline saves a backup there every day you use it.
            </p>
            <button
              type="button"
              className="azu-button"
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
        {note && <p role="status">{note}</p>}
        <div className="azu-actions">
          <button type="button" className="azu-text-button" onClick={next}>
            {step === 'habits' ? 'Skip' : index + 1 >= steps.length ? 'Done' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  );
}

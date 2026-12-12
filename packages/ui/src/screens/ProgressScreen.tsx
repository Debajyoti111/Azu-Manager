import { useData } from '../context.js';
import { useNav } from '../navigation.js';
import { Loading, ProgressBar, Screen } from '../components/Screen.js';
import { Heatmap } from '../components/Heatmap.js';
import { AppearanceSection } from './AppearanceSection.js';
import { BackupSection } from './BackupSection.js';
import { RemindersHelp, TesterReport } from './HelpSections.js';

/** Progress & Settings (§11.2): level, backups, reminders help, tester report, about. */
export function ProgressScreen({ version }: { readonly version: string }) {
  const nav = useNav();
  const data = useData((a) => a.stats(), 'stats');
  const history = useData((a) => a.xpHistory(), 'xpHistory');
  return (
    <Screen title="Progress & Settings" onBack={nav.close}>
      {data.state === 'loading' && <Loading />}
      {data.state === 'error' && <p role="alert">{data.error}</p>}
      {data.state === 'ready' && (
        <section className="azu-hero">
          <p className="azu-hero-line">Level {data.data.level}</p>
          <ProgressBar
            value={data.data.xpIntoLevel / data.data.xpForNextLevel}
            label={`Level ${String(data.data.level)} progress`}
          />
          <p className="azu-muted">
            {data.data.xpIntoLevel} / {data.data.xpForNextLevel} XP to level {data.data.level + 1} ·{' '}
            {data.data.totalXp} XP in total · +{data.data.xpToday} today
          </p>
        </section>
      )}
      {history.state === 'ready' && (
        <section className="azu-group" aria-labelledby="azu-activity">
          <h2 id="azu-activity" className="azu-group-title">
            Activity
          </h2>
          <Heatmap days={history.data} />
        </section>
      )}
      <button
        type="button"
        className="azu-link-row"
        onClick={() => {
          nav.open({ kind: 'trash' });
        }}
      >
        Trash
      </button>
      <AppearanceSection />
      <BackupSection />
      <section className="azu-group" aria-labelledby="azu-sync">
        <h2 id="azu-sync" className="azu-group-title">
          Sync across devices
        </h2>
        <p className="azu-muted">
          Google Drive sync is built into Azu&apos;s storage but not switched on in this version:
          it needs a Google sign-in set up for the app. Until then, move data with a backup file.
        </p>
        <button type="button" className="azu-button" disabled>
          Connect Google Drive (coming soon)
        </button>
      </section>
      <RemindersHelp />
      <TesterReport version={version} />
      <section className="azu-group">
        <h2 className="azu-group-title">About</h2>
        <p className="azu-muted">Azu Manager {version}. Your data stays on this device.</p>
      </section>
    </Screen>
  );
}

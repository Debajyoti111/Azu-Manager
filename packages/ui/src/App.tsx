import type { AzuApi } from './api.js';
import { AppProvider, useApp } from './context.js';
import { NavigationProvider, useNav, type Overlay, type Tab } from './navigation.js';
import { ToastProvider } from './components/UndoToast.js';
import { HabitsScreen } from './screens/HabitsScreen.js';
import { InboxScreen } from './screens/InboxScreen.js';
import { ProgressScreen } from './screens/ProgressScreen.js';
import { ProjectScreen, ProjectsScreen } from './screens/ProjectsScreen.js';
import { TodayScreen } from './screens/TodayScreen.js';
import { NewProjectSheet } from './sheets/NewProjectSheet.js';
import { QuickAddSheet } from './sheets/QuickAddSheet.js';
import { TaskEditorSheet } from './sheets/TaskEditorSheet.js';
import { Onboarding } from './sheets/Onboarding.js';
import { useEffect, useState } from 'react';

const TABS: readonly { tab: Tab; label: string }[] = [
  { tab: 'today', label: 'Today' },
  { tab: 'habits', label: 'Habits' },
  { tab: 'projects', label: 'Projects' },
];

function OverlayView({
  overlay,
  appVersion,
}: {
  readonly overlay: Overlay;
  readonly appVersion: string;
}) {
  const nav = useNav();
  const { refresh } = useApp();
  const created = () => {
    refresh();
    nav.close();
  };
  switch (overlay.kind) {
    case 'inbox':
      return <InboxScreen />;
    case 'progress':
      return <ProgressScreen version={appVersion} />;
    case 'project':
      return <ProjectScreen projectId={overlay.projectId} />;
    case 'quickAdd':
      return (
        <QuickAddSheet
          projectId={overlay.projectId}
          initialText={overlay.text}
          onClose={nav.close}
          onCreated={created}
        />
      );
    case 'editor':
      return <TaskEditorSheet taskId={overlay.taskId} onClose={nav.close} />;
    case 'newProject':
      return <NewProjectSheet onClose={nav.close} onCreated={created} />;
  }
}

function Shell({ appVersion }: { readonly appVersion: string }) {
  const nav = useNav();
  const { api, refresh } = useApp();
  const [onboarding, setOnboarding] = useState(false);
  useEffect(() => {
    let live = true;
    api.onboardingNeeded().then(
      (needed) => {
        if (live) setOnboarding(needed);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api]);
  const covered = nav.stack.length > 0;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !onboarding && !covered) {
        e.preventDefault();
        nav.open({ kind: 'quickAdd' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [covered, nav, onboarding]);
  if (onboarding)
    return (
      <div className="azu-app">
        <Onboarding
          onFinish={() => {
            api.finishOnboarding();
            setOnboarding(false);
            refresh();
          }}
        />
      </div>
    );
  return (
    <div className="azu-app">
      {/* Kept mounted under overlays so scroll position survives; hidden from assistive tech. */}
      <main className="azu-main" aria-hidden={covered} inert={covered}>
        {nav.tab === 'today' && <TodayScreen />}
        {nav.tab === 'habits' && <HabitsScreen />}
        {nav.tab === 'projects' && <ProjectsScreen />}
      </main>
      <nav className="azu-tabs" aria-label="Main" aria-hidden={covered} inert={covered}>
        {TABS.map(({ tab, label }) => (
          <TabButton key={tab} tab={tab} label={label} />
        ))}
      </nav>
      <button
        type="button"
        className="azu-fab"
        aria-label="Quick add"
        aria-hidden={covered}
        inert={covered}
        onClick={() => {
          nav.open({ kind: 'quickAdd' });
        }}
      >
        +
      </button>
      {nav.stack.map((o, i) => (
        <div key={i} className="azu-overlay" inert={i < nav.stack.length - 1}>
          <OverlayView overlay={o} appVersion={appVersion} />
        </div>
      ))}
    </div>
  );
}

function TabButton({ tab, label }: { readonly tab: Tab; readonly label: string }) {
  const nav = useNav();
  const current = nav.tab === tab;
  return (
    <button
      type="button"
      className="azu-tab"
      aria-current={current ? 'page' : undefined}
      onClick={() => {
        nav.setTab(tab);
      }}
    >
      {label}
    </button>
  );
}

/** The whole Phase 1 UI. The app injects the platform-backed api. */
export function AzuApp({
  api,
  appVersion,
  now = Date.now,
}: {
  readonly api: AzuApi;
  readonly appVersion: string;
  readonly now?: () => number;
}) {
  return (
    <AppProvider api={api} now={now}>
      <NavigationProvider>
        <ToastProvider>
          <Shell appVersion={appVersion} />
        </ToastProvider>
      </NavigationProvider>
    </AppProvider>
  );
}

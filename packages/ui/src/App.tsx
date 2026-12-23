import type { AzuApi } from './api.js';
import { AppProvider, useApp } from './context.js';
import { NavigationProvider, useNav, type Overlay, type Tab } from './navigation.js';
import { ToastProvider } from './components/UndoToast.js';
import { ConfirmProvider } from './components/Confirm.js';
import { Avatar, useAvatar } from './components/Avatar.js';
import { AccountMenu } from './components/AccountMenu.js';
import { Intro } from './components/Intro.js';
import { HabitsScreen } from './screens/HabitsScreen.js';
import { InboxScreen } from './screens/InboxScreen.js';
import { ProgressScreen } from './screens/ProgressScreen.js';
import { SearchScreen } from './screens/SearchScreen.js';
import { NotesScreen } from './screens/NotesScreen.js';
import { NoteSheet } from './sheets/NoteSheet.js';
import { NewMilestoneSheet } from './sheets/NewMilestoneSheet.js';
import { useSavedTheme } from './screens/AppearanceSection.js';
import { TrashScreen } from './screens/TrashScreen.js';
import { ProjectScreen, ProjectsScreen } from './screens/ProjectsScreen.js';
import { TodayScreen } from './screens/TodayScreen.js';
import { NewProjectSheet } from './sheets/NewProjectSheet.js';
import { QuickAddSheet } from './sheets/QuickAddSheet.js';
import { TaskEditorSheet } from './sheets/TaskEditorSheet.js';
import { Onboarding } from './sheets/Onboarding.js';
import { useEffect, useState } from 'react';

/** 24px stroke icons; decorative, so the label carries the name. */
const ICONS: Record<Tab, string> = {
  today:
    'M4 7h16M4 7v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7M4 7V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v1M8 2v4M16 2v4M9 14l2 2 4-4',
  habits: 'M12 21a9 9 0 1 1 9-9M12 7v5l3 2M17 17l2 2 3-4',
  projects: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  notes: 'M6 3h9l4 4v14H6zM15 3v4h4M9 12h7M9 16h5',
  profile: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
};

const TABS: readonly { tab: Tab; label: string }[] = [
  { tab: 'today', label: 'Today' },
  { tab: 'habits', label: 'Habits' },
  { tab: 'projects', label: 'Projects' },
  { tab: 'notes', label: 'Notes' },
  // Shown in the wide layout's sidebar only; phones reach Profile from Today's level badge.
  { tab: 'profile', label: 'Profile' },
];

/** The + button makes the thing the current tab lists. */
const ADD: Record<Exclude<Tab, 'profile'>, { label: string; overlay: Overlay }> = {
  today: { label: 'Add task', overlay: { kind: 'quickAdd' } },
  habits: { label: 'Add habit', overlay: { kind: 'quickAdd', habit: true } },
  projects: { label: 'Add project', overlay: { kind: 'newProject' } },
  notes: { label: 'Add note', overlay: { kind: 'note' } },
};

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
          habit={overlay.habit}
          onClose={nav.close}
          onCreated={created}
        />
      );
    case 'editor':
      return <TaskEditorSheet taskId={overlay.taskId} onClose={nav.close} />;
    case 'newProject':
      return <NewProjectSheet onClose={nav.close} onCreated={created} />;
    case 'newMilestone':
      return (
        <NewMilestoneSheet projectId={overlay.projectId} onClose={nav.close} onCreated={created} />
      );
    case 'note':
      return <NoteSheet noteId={overlay.noteId} onClose={nav.close} />;
    case 'trash':
      return <TrashScreen />;
    case 'search':
      return <SearchScreen />;
  }
}

function Shell({ appVersion, intro }: { readonly appVersion: string; readonly intro: boolean }) {
  const nav = useNav();
  const { api, refresh } = useApp();
  useSavedTheme();
  useEffect(() => api.cloud?.onRemoteRows(refresh), [api, refresh]);
  useEffect(() => api.agents?.onChanged(refresh), [api, refresh]);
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
  const add = nav.tab === 'profile' ? null : ADD[nav.tab];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Escape closes the top sheet or screen, as the back gesture does on Android.
      if (e.key === 'Escape' && covered && !e.defaultPrevented) {
        e.preventDefault();
        nav.close();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && !onboarding && !covered) {
        e.preventDefault();
        nav.open({ kind: 'search' });
        return;
      }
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
        {nav.tab === 'notes' && <NotesScreen />}
        {nav.tab === 'profile' && <ProgressScreen version={appVersion} asTab />}
      </main>
      <nav className="azu-tabs" aria-label="Main" aria-hidden={covered} inert={covered}>
        <div className="azu-brand" aria-hidden="true">
          <span className="azu-brand-mark">Q</span>
          Questline
        </div>
        {TABS.map(({ tab, label }) =>
          tab === 'profile' ? (
            <ProfileMenuTab key={tab} />
          ) : (
            <TabButton key={tab} tab={tab} label={label} />
          ),
        )}
      </nav>
      {add && (
        <div className="azu-fab-dock" aria-hidden={covered} inert={covered}>
          <span className="azu-fab-halo" aria-hidden="true" />
          <button
            type="button"
            className="azu-fab"
            aria-label={add.label}
            title={add.label}
            onClick={() => {
              nav.open(add.overlay);
            }}
          >
            +
          </button>
        </div>
      )}
      {nav.stack.map((o, i) => (
        <div key={i} className="azu-overlay" inert={i < nav.stack.length - 1}>
          <OverlayView overlay={o} appVersion={appVersion} />
        </div>
      ))}
      {intro && <Intro />}
    </div>
  );
}

/** The sidebar's foot (wide screens): the account menu, with Settings opening the Profile tab. */
function ProfileMenuTab() {
  const nav = useNav();
  const { api } = useApp();
  const avatar = useAvatar();
  return (
    <AccountMenu
      className="azu-tab"
      current={nav.tab === 'profile'}
      placement="up"
      label={`${api.profile().nickname}: profiles and settings`}
      onSettings={() => {
        nav.setTab('profile');
      }}
    >
      {avatar.kind !== 'none' ? (
        <Avatar pref={avatar} size="sm" />
      ) : (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d={ICONS.profile} />
        </svg>
      )}
      <span className="azu-tab-name">{api.profile().nickname}</span>
    </AccountMenu>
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
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={ICONS[tab]} />
      </svg>
      {label}
    </button>
  );
}

/** The whole Phase 1 UI. The app injects the platform-backed api. */
export function AzuApp({
  api,
  appVersion,
  now = Date.now,
  intro = false,
}: {
  readonly api: AzuApi;
  readonly appVersion: string;
  readonly now?: () => number;
  /** The opening animation; the installed apps show it, the web app and tests do not. */
  readonly intro?: boolean;
}) {
  return (
    <AppProvider api={api} now={now}>
      <NavigationProvider>
        <ToastProvider>
          <ConfirmProvider>
            <Shell appVersion={appVersion} intro={intro} />
          </ConfirmProvider>
        </ToastProvider>
      </NavigationProvider>
    </AppProvider>
  );
}

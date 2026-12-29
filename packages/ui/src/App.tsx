import type { CivilDate, EntityId, Task } from '@azu/core';
import type { AzuApi } from './api.js';
import { TipButton, TipSheet } from './tips/tips.js';
import { AppProvider, useApp, useData } from './context.js';
import { NavigationProvider, useNav, type Overlay, type Tab } from './navigation.js';
import { ToastProvider, useToast } from './components/UndoToast.js';
import { ConfirmProvider } from './components/Confirm.js';
import { Avatar, useAvatar } from './components/Avatar.js';
import { AccountMenu } from './components/AccountMenu.js';
import { Hud } from './components/Hud.js';
import { Icon } from './components/Icon.js';
import { Dial } from './components/Dial.js';
import { Intro } from './components/Intro.js';
import { Logo } from './components/Logo.js';
import { HabitsScreen } from './screens/HabitsScreen.js';
import { InboxScreen } from './screens/InboxScreen.js';
import { SettingsScreen } from './screens/SettingsScreen.js';
import { ProgressScreen } from './screens/ProgressScreen.js';
import { SearchScreen } from './screens/SearchScreen.js';
import { PictureScreen } from './screens/PictureScreen.js';
import { DiaryDetailsSheet } from './logs/DiaryDetailsSheet.js';
import { DiaryScreen } from './logs/DiaryScreen.js';
import { LogsScreen } from './logs/LogsScreen.js';
import { NewLogSheet } from './logs/NewLogSheet.js';
import { NoteScreen } from './logs/NoteScreen.js';
import { useFieldAboveKeyboard } from './keyboard.js';
import { useSavedTheme } from './screens/AppearanceSection.js';
import { TrashScreen } from './screens/TrashScreen.js';
import { levelShare } from './levels/ranks.js';
import { LevelsScreen } from './levels/LevelsScreen.js';
import { UnlockScreen } from './levels/UnlockScreen.js';
import { LooksScreen } from './avatars/LooksScreen.js';
import { LinkSheet } from './projects/LinksTab.js';
import { MilestoneSheet } from './projects/MilestoneSheet.js';
import { ProjectScreen } from './projects/ProjectScreen.js';
import { ProjectSettings } from './projects/ProjectSettings.js';
import { ProjectsScreen } from './projects/ProjectsScreen.js';
import { HOME, type Home, TodayScreen } from './screens/TodayScreen.js';
import { NewProjectSheet } from './sheets/NewProjectSheet.js';
import { QuickAddSheet } from './sheets/QuickAddSheet.js';
import { placeOf as whereIs } from './sheets/what-happens.js';
import { TaskEditorSheet } from './sheets/TaskEditorSheet.js';
import { Onboarding } from './sheets/Onboarding.js';
import { Tour } from './tour/Tour.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

const TABS: readonly { tab: Tab; label: string }[] = [
  { tab: 'today', label: 'Today' },
  { tab: 'habits', label: 'Habits' },
  { tab: 'projects', label: 'Projects' },
  { tab: 'logs', label: 'Logs' },
  // Shown in the wide layout's sidebar only; phones reach Profile from Today's level badge.
  { tab: 'profile', label: 'Profile' },
];

/** What a new item on Today is: what the chips show, on the day on screen. */
function addOnToday({ picked, lens }: Home, today: CivilDate): { label: string; overlay: Overlay } {
  if (lens.kind === 'habits')
    return { label: 'Add habit', overlay: { kind: 'quickAdd', make: 'habit' } };
  if (lens.kind === 'all')
    return { label: 'Add task', overlay: { kind: 'quickAdd', day: picked ?? today } };
  return {
    label: 'Add task',
    overlay: {
      kind: 'quickAdd',
      make: 'task',
      projectId: lens.id,
      ...(lens.milestone ? { milestoneId: lens.milestone } : {}),
      day: picked ?? today,
    },
  };
}

/** The + button makes the thing the current tab lists. */
function addOn(tab: Tab, home: Home, today: CivilDate): { label: string; overlay: Overlay } {
  switch (tab) {
    case 'today':
      return addOnToday(home, today);
    case 'habits':
      return { label: 'Add habit', overlay: { kind: 'quickAdd', make: 'habit' } };
    case 'projects':
      return { label: 'Add project', overlay: { kind: 'newProject' } };
    case 'logs':
      return { label: 'New log', overlay: { kind: 'newLog' } };
    case 'profile':
      return { label: 'Add task', overlay: { kind: 'quickAdd' } };
  }
}

const placeOf = (tab: Tab): number => TABS.findIndex((t) => t.tab === tab);

function OverlayView({
  overlay,
  appVersion,
}: {
  readonly overlay: Overlay;
  readonly appVersion: string;
}) {
  const nav = useNav();
  const toast = useToast();
  const { api, refresh } = useApp();
  /** Says where the new task went, and shows it there when this page does not. */
  const added = (task: Task, muted: boolean) => {
    refresh();
    const { place, text: where } = whereIs(task, api.quickAddContext().today);
    const text = muted ? `${where} Notifications are blocked, so it can not remind you.` : where;
    const settings = {
      label: 'Open settings',
      run: () => void api.notifications?.openNotificationSettings(),
    };
    const onProject = nav.stack.some((o) => o.overlay.kind === 'project');
    const onInbox = nav.stack.some((o) => o.overlay.kind === 'inbox');
    const shown =
      onProject ||
      onInbox ||
      (overlay.kind === 'quickAdd' &&
        task.schedule.horizon === 'dated' &&
        task.schedule.date === overlay.day &&
        overlay.day > api.quickAddContext().today);
    if (place === 'inbox' && !shown) {
      nav.replace({ kind: 'inbox', added: task.id });
      toast({ message: text, ...(muted ? { action: settings } : {}) });
      return;
    }
    nav.close();
    toast({
      message: text,
      ...(muted
        ? { action: settings }
        : place === 'inbox' && !onInbox
          ? {
              action: {
                label: 'Open Inbox',
                run: () => {
                  nav.open({ kind: 'inbox', added: task.id });
                },
              },
            }
          : place === 'habits' && nav.tab !== 'habits' && !onProject
            ? {
                action: {
                  label: 'Open Habits',
                  run: () => {
                    nav.setTab('habits');
                  },
                },
              }
            : {}),
    });
  };
  const projectMade = (id: EntityId) => {
    refresh();
    // Straight into it: that is where its first task is added.
    nav.replace({ kind: 'project', projectId: id });
  };
  switch (overlay.kind) {
    case 'inbox':
      return <InboxScreen added={overlay.added} />;
    case 'progress':
      return <ProgressScreen />;
    case 'settings':
      return <SettingsScreen version={appVersion} at={overlay.at} />;
    case 'project':
      return <ProjectScreen projectId={overlay.projectId} />;
    case 'quickAdd':
      return (
        <QuickAddSheet
          projectId={overlay.projectId}
          milestoneId={overlay.milestoneId}
          initialText={overlay.text}
          kind={overlay.make}
          day={overlay.day}
          draft={overlay.draft}
          onClose={nav.close}
          onCreated={added}
          onDropped={(draft) => {
            toast({
              message: `“${draft.text.trim()}” was not added.`,
              action: {
                label: 'Keep writing',
                run: () => {
                  nav.open({ ...overlay, draft });
                },
              },
            });
          }}
        />
      );
    case 'editor':
      return <TaskEditorSheet taskId={overlay.taskId} onClose={nav.close} />;
    case 'newProject':
      return <NewProjectSheet onClose={nav.close} onCreated={projectMade} />;
    case 'milestone':
      return <MilestoneSheet projectId={overlay.projectId} milestoneId={overlay.milestoneId} />;
    case 'link':
      return (
        <LinkSheet
          projectId={overlay.projectId}
          linkId={overlay.linkId}
          insteadOf={overlay.insteadOf}
        />
      );
    case 'projectSettings':
      return <ProjectSettings projectId={overlay.projectId} />;
    case 'newLog':
      return <NewLogSheet projectId={overlay.projectId} diaries={overlay.diaries} />;
    case 'note':
      return <NoteScreen noteId={overlay.noteId} projectId={overlay.projectId} />;
    case 'diary':
      return (
        <DiaryScreen diaryId={overlay.diaryId} write={overlay.write} pageId={overlay.pageId} />
      );
    case 'diaryDetails':
      return <DiaryDetailsSheet diaryId={overlay.diaryId} projectId={overlay.projectId} />;
    case 'picture':
      return <PictureScreen fileId={overlay.fileId} />;
    case 'trash':
      return <TrashScreen />;
    case 'search':
      return <SearchScreen />;
    case 'levels':
      return <LevelsScreen />;
    case 'looks':
      return <LooksScreen />;
    case 'tip':
      return <TipSheet onClose={nav.close} />;
    case 'tour':
      return <Tour onClose={nav.close} />;
    case 'unlock':
      return <UnlockScreen from={overlay.from} to={overlay.to} also={overlay.also} />;
  }
}

function Shell({ appVersion, intro }: { readonly appVersion: string; readonly intro: boolean }) {
  const nav = useNav();
  const { open } = nav;
  const { api, refresh } = useApp();
  useSavedTheme();
  useFieldAboveKeyboard();
  useEffect(() => api.cloud?.onRemoteRows(refresh), [api, refresh]);
  useEffect(() => api.agents?.onChanged(refresh), [api, refresh]);
  const [onboarding, setOnboarding] = useState(false);
  useEffect(() => {
    let live = true;
    api.onboardingNeeded().then(
      (needed) => {
        if (!live) return;
        setOnboarding(needed);
        // The first run was left before its end, last time.
        if (!needed && api.takeTour()) open({ kind: 'tour' });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, open]);
  const covered = nav.stack.length > 0;
  // Which way the new tab comes in from: the side its button is on.
  const [shown, setShown] = useState<{ tab: Tab; from: 'left' | 'right' | null }>({
    tab: nav.tab,
    from: null,
  });
  // What Today shows is kept here, because the + button starts a new item from it.
  const [home, setHome] = useState<Home>(HOME);
  if (shown.tab !== nav.tab) {
    setShown({ tab: nav.tab, from: placeOf(nav.tab) > placeOf(shown.tab) ? 'right' : 'left' });
    setHome(HOME);
  }
  const add = addOn(nav.tab, home, api.quickAddContext().today);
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
        nav.open(nav.tab === 'today' || nav.tab === 'habits' ? add.overlay : { kind: 'quickAdd' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [add.overlay, covered, nav, onboarding]);
  if (onboarding)
    return (
      <div className="azu-app">
        <Onboarding
          onFinish={() => {
            api.finishOnboarding();
            setOnboarding(false);
            if (api.takeTour()) open({ kind: 'tour' });
            refresh();
          }}
        />
      </div>
    );
  return (
    <div className="azu-app">
      {/* Kept mounted under overlays so scroll position survives; hidden from assistive tech. */}
      <main
        className="azu-main"
        data-from={shown.from ?? undefined}
        aria-hidden={covered}
        inert={covered}
      >
        {nav.tab === 'today' && (
          <TodayScreen
            home={home}
            onHome={setHome}
            onAdd={() => {
              nav.open(add.overlay);
            }}
          />
        )}
        {nav.tab === 'habits' && <HabitsScreen />}
        {nav.tab === 'projects' && <ProjectsScreen />}
        {nav.tab === 'logs' && <LogsScreen />}
        {nav.tab === 'profile' && <ProgressScreen asTab />}
      </main>
      <TabBar covered={covered} add={add} />
      {[...nav.stack, ...(nav.leaving ? [nav.leaving] : [])].map((o, i) => {
        const gone = o === nav.leaving;
        return (
          <div
            key={o.id}
            className={`azu-overlay${gone ? ' is-leaving' : ''}`}
            inert={gone || i < nav.stack.length - 1}
            aria-hidden={gone || undefined}
          >
            <OverlayView overlay={o.overlay} appVersion={appVersion} />
          </div>
        );
      })}
      <Hud />
      {intro && <Intro />}
    </div>
  );
}

/**
 * Makes the names in the bar as much smaller as the widest one needs. The phone's own text size
 * comes on top of any size set in CSS, so only a measurement can tell.
 */
function fitLabels(bar: HTMLElement | null): void {
  if (!bar || typeof Range.prototype.getBoundingClientRect !== 'function') return;
  bar.style.removeProperty('--azu-tab-fit');
  const wide = [...bar.querySelectorAll<HTMLElement>('[data-tab]')].map((tab) => {
    const name = document.createRange();
    if (tab.lastChild) name.selectNode(tab.lastChild);
    return tab.clientWidth === 0 ? 0 : name.getBoundingClientRect().width / (tab.clientWidth - 6);
  });
  const most = Math.max(...wide);
  if (most > 1) bar.style.setProperty('--azu-tab-fit', (1 / most).toFixed(3));
}

/** The bar at the bottom on phones, the sidebar on wide screens. + makes what the tab lists. */
function TabBar({
  covered,
  add,
}: {
  readonly covered: boolean;
  readonly add: { readonly label: string; readonly overlay: Overlay };
}) {
  const nav = useNav();
  const bar = useRef<HTMLElement>(null);
  const glow = useRef<HTMLSpanElement>(null);
  const { style } = useApp().api.profile();
  // One lit shape slides between the tabs. Measured, so it fits both layouts and any text size.
  useLayoutEffect(() => {
    const place = () => {
      fitLabels(bar.current);
      const at = bar.current?.querySelector<HTMLElement>('[data-tab][aria-current="page"]');
      const g = glow.current;
      if (!g) return;
      g.style.opacity = at ? '1' : '0';
      if (!at) return;
      g.style.width = `${String(at.offsetWidth)}px`;
      g.style.height = `${String(at.offsetHeight)}px`;
      g.style.transform = `translate(${String(at.offsetLeft)}px, ${String(at.offsetTop)}px)`;
    };
    place();
    // The style's own typeface can arrive after the first drawing. The test DOM has no fonts.
    (document.fonts as FontFaceSet | undefined)?.ready.then(place, () => undefined);
    if (typeof ResizeObserver !== 'function' || !bar.current) return;
    const watch = new ResizeObserver(place);
    watch.observe(bar.current);
    return () => {
      watch.disconnect();
    };
  }, [nav.tab, style]);
  const tabs = TABS.filter((t) => t.tab !== 'profile').map(({ tab, label }) => (
    <TabButton key={tab} tab={tab} label={label} />
  ));
  return (
    <nav ref={bar} className="azu-tabs" aria-label="Main" aria-hidden={covered} inert={covered}>
      <span ref={glow} className="azu-tab-glow" aria-hidden="true" />
      <div className="azu-brand" aria-hidden="true">
        <Logo />
        Questline
      </div>
      {tabs.slice(0, 2)}
      <button
        type="button"
        className="azu-fab"
        data-tour="add"
        aria-label={add.label}
        title={add.label}
        onClick={() => {
          nav.open(add.overlay);
        }}
      >
        <Icon name="plus" />
        <span className="azu-fab-label">{add.label}</span>
      </button>
      {tabs.slice(2)}
      <TipButton place="sidebar" />
      <ProfileMenuTab />
    </nav>
  );
}

/** The sidebar's foot (wide screens): the account menu, with Settings opening the Profile tab. */
function ProfileMenuTab() {
  const nav = useNav();
  const { api } = useApp();
  const avatar = useAvatar();
  const stats = useData((a) => a.stats(), 'stats');
  const s = stats.state === 'ready' ? stats.data : null;
  return (
    <AccountMenu
      className="azu-tab azu-tab-me"
      current={nav.tab === 'profile'}
      placement="up"
      label={`${api.profile().nickname}: profiles and settings`}
      onProfile={() => {
        nav.setTab('profile');
      }}
    >
      <Dial
        done={s ? levelShare(s) : 0}
        total={1}
        smooth
        label={`Level ${String(s?.level ?? 1)} progress`}
      >
        {avatar.kind !== 'none' ? <Avatar pref={avatar} size="sm" /> : (s?.level ?? 1)}
      </Dial>
      <span className="azu-tab-who">
        <span className="azu-tab-name">{api.profile().nickname}</span>
        {s && (
          <span className="azu-muted">
            Level {s.level} ·{' '}
            {s.xpForNextLevel === null
              ? 'the highest'
              : `${String(s.xpIntoLevel)} of ${String(s.xpForNextLevel)} XP`}
          </span>
        )}
      </span>
    </AccountMenu>
  );
}

function TabButton({ tab, label }: { readonly tab: Tab; readonly label: string }) {
  const nav = useNav();
  return (
    <button
      type="button"
      className="azu-tab"
      data-tab={tab}
      data-tour={tab}
      aria-current={nav.tab === tab ? 'page' : undefined}
      onClick={() => {
        nav.setTab(tab);
      }}
    >
      <Icon name={tab === 'logs' ? 'notes' : tab} />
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

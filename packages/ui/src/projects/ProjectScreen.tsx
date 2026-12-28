import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { describeSchedule, type EntityId, isPicture, type ProjectPage, type Task } from '@azu/core';
import { useComplete } from '../components/complete.js';
import { Cover, hueOf } from '../components/Cover.js';
import { Icon, type IconName } from '../components/Icon.js';
import { Menu, type MenuItem } from '../components/Menu.js';
import { Empty, Loading } from '../components/Screen.js';
import { TaskRow } from '../components/TaskRow.js';
import { useApp, useData } from '../context.js';
import { plural, timeLeft } from '../dates.js';
import { tick } from '../haptics.js';
import { Book, NoteCard, NoteColumns } from '../logs/LogCard.js';
import { useNav } from '../navigation.js';
import { Board } from './Board.js';
import { FilesTab } from './FilesTab.js';
import { groupByMilestone } from './groups.js';
import { LinkRow, LinksTab } from './LinksTab.js';
import { Road } from './Road.js';
import { useAddFiles } from './use-add-files.js';

type Part = 'overview' | 'tasks' | 'logs' | 'files' | 'links';
const UP_NEXT = 3;

export function ProjectScreen({ projectId }: { readonly projectId: EntityId }) {
  const nav = useNav();
  const data = useData((a) => a.projectPage(projectId), `page:${projectId}`);
  const gone = data.state === 'ready' && data.data === null;
  const left = useRef(false);
  // Its own page has nothing more to show, so it makes way for the list.
  useEffect(() => {
    if (!gone || left.current) return;
    left.current = true;
    nav.close();
  }, [gone, nav]);
  if (data.state === 'ready' && data.data) return <Page page={data.data} />;
  return (
    <div className="azu-screen-layer" role="region" aria-label="Project">
      <header className="azu-header azu-screen-head">
        <button type="button" className="azu-icon-button" aria-label="Back" onClick={nav.close}>
          <Icon name="back" />
        </button>
      </header>
      <div className="azu-content">
        {data.state === 'loading' && <Loading />}
        {data.state === 'error' && <p role="alert">{data.error}</p>}
        {data.state === 'ready' && <p className="azu-muted">This project was deleted.</p>}
      </div>
    </div>
  );
}

function Page({ page }: { readonly page: ProjectPage }) {
  const { api } = useApp();
  const nav = useNav();
  const { project, doneTasks, openTasks, coverThumb } = page.view;
  const { today } = api.quickAddContext();
  const [part, setPart] = useState<Part>('overview');
  const [from, setFrom] = useState<'left' | 'right' | null>(null);
  const files = useAddFiles(project.id);
  const picker = useRef<HTMLInputElement>(null);
  const tabs = useRef<HTMLDivElement>(null);

  const logs = project.diariesOn ? page.logs : page.logs.filter((l) => l.note.kind !== 'diary');
  const parts: readonly { readonly part: Part; readonly label: string; readonly n?: number }[] = [
    { part: 'overview', label: 'Overview' },
    { part: 'tasks', label: 'Tasks', n: openTasks },
    { part: 'logs', label: 'Logs', n: logs.length },
    ...(project.attachmentsOn
      ? [{ part: 'files' as const, label: 'Files', n: page.files.length }]
      : []),
    { part: 'links', label: 'Links', n: page.links.length },
  ];
  // Files can be switched off while its tab is open.
  const shown = parts.some((p) => p.part === part) ? part : 'overview';
  const place = (p: Part) => parts.findIndex((x) => x.part === p);
  const show = (p: Part) => {
    setFrom(place(p) > place(shown) ? 'right' : 'left');
    setPart(p);
  };
  const onTabKey = (e: KeyboardEvent) => {
    const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const next = by === 0 ? undefined : parts[(place(shown) + by + parts.length) % parts.length];
    if (!next) return;
    e.preventDefault();
    show(next.part);
    tabs.current?.querySelector<HTMLElement>(`[data-part="${next.part}"]`)?.focus();
  };

  const pick = () => {
    picker.current?.click();
  };
  const addTask = () => {
    nav.open({ kind: 'quickAdd', make: 'task', projectId: project.id });
  };
  const newLog = () => {
    nav.open({ kind: 'newLog', projectId: project.id, diaries: project.diariesOn });
  };
  const add: readonly MenuItem[] = [
    { label: 'Task', icon: 'check', run: addTask },
    {
      label: 'Milestone',
      icon: 'flag',
      run: () => {
        nav.open({ kind: 'milestone', projectId: project.id });
      },
    },
    { label: project.diariesOn ? 'Note or diary' : 'Note', icon: 'notes', run: newLog },
    ...(project.attachmentsOn
      ? [{ label: 'File or picture', icon: 'file' as const, run: pick }]
      : []),
    {
      label: 'Link',
      icon: 'link',
      run: () => {
        nav.open({ kind: 'link', projectId: project.id });
      },
    },
  ];

  return (
    <div
      className="azu-screen-layer azu-project-page"
      role="region"
      aria-label={project.title}
      style={hueOf(project.id)}
    >
      <header className={`azu-project-top${shown === 'overview' ? ' has-cover' : ''}`}>
        {shown === 'overview' && <Cover id={project.id} thumb={coverThumb} />}
        <button type="button" className="azu-icon-button" aria-label="Back" onClick={nav.close}>
          <Icon name="back" />
        </button>
        <div className="azu-project-title">
          <h1>{project.title}</h1>
          {shown === 'overview' && (
            <p>
              {timeLeft(project.dates, today)}
              {doneTasks + openTasks > 0 &&
                ` · ${String(doneTasks)} of ${plural(doneTasks + openTasks, 'task')} done`}
            </p>
          )}
        </div>
        <button
          type="button"
          className="azu-icon-button"
          aria-label="Project settings"
          title="Project settings"
          onClick={() => {
            nav.open({ kind: 'projectSettings', projectId: project.id });
          }}
        >
          <Icon name="tune" />
        </button>
      </header>
      <div
        ref={tabs}
        className="azu-parts"
        role="tablist"
        aria-label="Parts of the project"
        onKeyDown={onTabKey}
      >
        {parts.map((p) => (
          <button
            key={p.part}
            type="button"
            role="tab"
            id={`azu-part-${p.part}`}
            data-part={p.part}
            aria-selected={shown === p.part}
            aria-controls="azu-part"
            tabIndex={shown === p.part ? 0 : -1}
            onClick={() => {
              show(p.part);
            }}
          >
            {p.label}
            {p.n ? <span>{p.n}</span> : null}
          </button>
        ))}
      </div>
      <div
        key={shown}
        id="azu-part"
        role="tabpanel"
        aria-labelledby={`azu-part-${shown}`}
        className="azu-part"
        data-from={from ?? undefined}
      >
        {shown === 'overview' && <Overview page={page} logs={logs} onShow={show} onAdd={addTask} />}
        {shown === 'tasks' && <Tasks page={page} onAdd={addTask} />}
        {shown === 'logs' && <Logs logs={logs} onNew={newLog} />}
        {shown === 'files' && <FilesTab files={page.files} busy={files.busy} onPick={pick} />}
        {shown === 'links' && <LinksTab projectId={project.id} links={page.links} />}
      </div>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        aria-label="Add files"
        onChange={(e) => {
          const picked = [...(e.target.files ?? [])];
          e.target.value = '';
          void files.add(picked);
        }}
      />
      <div className="azu-page-add">
        <Menu label="Add to this project" className="azu-fab" up items={add}>
          <Icon name="plus" />
        </Menu>
      </div>
    </div>
  );
}

function TaskLine({
  task,
  detail,
  next = false,
}: {
  readonly task: Task;
  readonly detail: string | undefined;
  readonly next?: boolean;
}) {
  const { refresh } = useApp();
  const nav = useNav();
  const complete = useComplete();
  const done = task.status === 'completed';
  return (
    <TaskRow
      title={task.title}
      detail={detail}
      done={done}
      next={next}
      onToggle={
        task.schedule.kind === 'once'
          ? () => {
              if (!done) tick();
              void complete(task, done ? 'pending' : 'completed').then((changed) => {
                if (changed) refresh();
              });
            }
          : undefined
      }
      onOpen={() => {
        nav.open({ kind: 'editor', taskId: task.id });
      }}
    />
  );
}

/** Without "Inbox": in a project, a task without a date is not waiting to be sorted. */
const whenOf = (t: Task): string =>
  t.schedule.horizon === 'unscheduled' ? 'No date' : describeSchedule(t.schedule);

function Overview({
  page,
  logs,
  onShow,
  onAdd,
}: {
  readonly page: ProjectPage;
  readonly logs: ProjectPage['logs'];
  readonly onShow: (p: Part) => void;
  readonly onAdd: () => void;
}) {
  const { api } = useApp();
  const nav = useNav();
  const { view, tasks, files, links } = page;
  const open = tasks.filter((t) => t.status !== 'completed' && t.schedule.kind === 'once');
  const pictures = files.filter((f) => isPicture(f.mime) && f.thumb).slice(0, 3);
  const log = logs[0];
  const link = links[0];
  const { today } = api.quickAddContext();
  const nameOf = (t: Task) =>
    view.milestones.find((m) => m.milestone.id === t.milestoneId)?.milestone.shortName;
  const over = view.project.dates.end !== null && view.project.dates.end < today;
  return (
    <>
      <Road view={view} />
      <div className="azu-overview">
        <section aria-label="Up next">
          <Heading
            title="Up next"
            more={open.length > UP_NEXT ? 'All tasks' : null}
            onMore={() => {
              onShow('tasks');
            }}
          />
          {open.length > 0 ? (
            <ul className="azu-list">
              {open.slice(0, UP_NEXT).map((t, i) => (
                <TaskLine
                  key={t.id}
                  task={t}
                  next={i === 0}
                  detail={[nameOf(t), whenOf(t)].filter(Boolean).join(' · ')}
                />
              ))}
            </ul>
          ) : (
            <Hint
              text={
                tasks.length === 0
                  ? 'What is the first step?'
                  : over
                    ? 'Every task is done.'
                    : 'Every task is done. What comes next?'
              }
              icon="plus"
              action="Add a task"
              onAction={onAdd}
            />
          )}
        </section>
        {log && (
          <section aria-label="Latest log">
            <Heading
              title="Latest log"
              more={logs.length > 1 ? 'All logs' : null}
              onMore={() => {
                onShow('logs');
              }}
            />
            {log.note.kind === 'diary' ? <Book log={log} /> : <NoteCard log={log} plain />}
          </section>
        )}
        {((view.project.attachmentsOn && pictures.length > 0) || link) && (
          <section aria-label="Files and links">
            <Heading
              title="Files and links"
              more={view.project.attachmentsOn && files.length > 0 ? 'All files' : null}
              onMore={() => {
                onShow('files');
              }}
            />
            {view.project.attachmentsOn && pictures.length > 0 && (
              <ul className="azu-list azu-strip">
                {pictures.map((f) => (
                  <li key={f.id}>
                    <button
                      type="button"
                      aria-label={`Open ${f.name}`}
                      onClick={() => {
                        nav.open({ kind: 'picture', fileId: f.id });
                      }}
                    >
                      <img src={f.thumb} alt="" decoding="async" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {link && (
              <ul className="azu-list azu-things">
                <LinkRow link={link} />
              </ul>
            )}
          </section>
        )}
      </div>
    </>
  );
}

function Heading({
  title,
  more,
  onMore,
}: {
  readonly title: string;
  readonly more: string | null;
  readonly onMore: () => void;
}) {
  return (
    <div className="azu-heading">
      <h2 className="azu-group-title">{title}</h2>
      {more && (
        <button type="button" className="azu-text-button" onClick={onMore}>
          {more}
        </button>
      )}
    </div>
  );
}

function Hint({
  text,
  icon,
  action,
  onAction,
}: {
  readonly text: string;
  readonly icon: IconName;
  readonly action: string;
  readonly onAction: () => void;
}) {
  return (
    <div className="azu-hint">
      <p>{text}</p>
      <button type="button" className="azu-outline-button" onClick={onAction}>
        <Icon name={icon} />
        {action}
      </button>
    </div>
  );
}

function Tasks({ page, onAdd }: { readonly page: ProjectPage; readonly onAdd: () => void }) {
  const nav = useNav();
  const [as, setAs] = useState<'milestones' | 'board'>('board');
  const milestones = page.view.milestones.map((m) => m.milestone);
  const once = page.tasks.filter((t) => t.schedule.kind === 'once');
  const repeating = page.tasks.length - once.length;
  const choice = (value: typeof as, label: string, icon: IconName) => (
    <button
      type="button"
      aria-pressed={as === value}
      onClick={() => {
        setAs(value);
      }}
    >
      <Icon name={icon} />
      {label}
    </button>
  );
  return (
    <>
      <div className="azu-segmented azu-task-views" role="group" aria-label="Show tasks as">
        {choice('board', 'Board', 'board')}
        {choice('milestones', 'Milestones', 'flag')}
      </div>
      {as === 'board' ? (
        <>
          <Board tasks={once} steps={page.steps} milestones={milestones} onAdd={onAdd} />
          {repeating > 0 && (
            <p className="azu-muted">
              {plural(repeating, 'habit')} of this project {repeating === 1 ? 'is' : 'are'} under
              Milestones.
            </p>
          )}
        </>
      ) : (
        <>
          {page.tasks.length + milestones.length === 0 && (
            <Empty icon="projects" title="No tasks in this project yet" />
          )}
          {page.tasks.length + milestones.length > 0 &&
            groupByMilestone(page.tasks, milestones).map((g) => {
              const done = g.tasks.filter((t) => t.status === 'completed').length;
              const { milestone } = g;
              return (
                <section key={g.key} className="azu-group" aria-label={g.label}>
                  <div className="azu-heading">
                    <h2 className="azu-group-title">
                      {g.label}
                      {g.tasks.length > 0 && (
                        <span className="azu-muted">
                          {' '}
                          {done}/{g.tasks.length}
                        </span>
                      )}
                      {g.range && <span className="azu-range">{g.range}</span>}
                    </h2>
                    {milestone && (
                      <button
                        type="button"
                        className="azu-icon-button"
                        aria-label={`Edit milestone ${g.label}`}
                        onClick={() => {
                          nav.open({
                            kind: 'milestone',
                            projectId: milestone.projectId,
                            milestoneId: milestone.id,
                          });
                        }}
                      >
                        <Icon name="edit" />
                      </button>
                    )}
                  </div>
                  <ul className="azu-list">
                    {g.tasks.map((t) => (
                      <TaskLine key={t.id} task={t} detail={whenOf(t)} />
                    ))}
                  </ul>
                  <button
                    type="button"
                    className="azu-text-button azu-add-line"
                    onClick={() => {
                      if (milestone)
                        nav.open({
                          kind: 'quickAdd',
                          make: 'task',
                          projectId: milestone.projectId,
                          milestoneId: milestone.id,
                        });
                      else onAdd();
                    }}
                  >
                    <Icon name="plus" />
                    Add task
                  </button>
                </section>
              );
            })}
          <button
            type="button"
            className="azu-outline-button"
            onClick={() => {
              nav.open({ kind: 'milestone', projectId: page.view.project.id });
            }}
          >
            <Icon name="flag" />
            Add a milestone
          </button>
        </>
      )}
    </>
  );
}

function Logs({ logs, onNew }: { readonly logs: ProjectPage['logs']; readonly onNew: () => void }) {
  const diaries = logs.filter((l) => l.note.kind === 'diary');
  const notes = logs.filter((l) => l.note.kind !== 'diary');
  if (logs.length === 0)
    return (
      <Empty icon="notes" title="Write down how it goes">
        <p className="azu-muted">Notes for plans and ideas, a diary for the days on it.</p>
        <button type="button" className="azu-button" onClick={onNew}>
          Write something
        </button>
      </Empty>
    );
  return (
    <div className="azu-logs">
      {diaries.length > 0 && (
        <section className="azu-shelf" aria-label="Diaries">
          <ul className="azu-list azu-books">
            {diaries.map((d) => (
              <li key={d.note.id}>
                <Book log={d} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {notes.length > 0 && <NoteColumns logs={notes} plain />}
    </div>
  );
}

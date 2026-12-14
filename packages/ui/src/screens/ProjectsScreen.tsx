import type { EntityId } from '@azu/core';
import { describeSchedule, describeDate, type Milestone, type Task } from '@azu/core';
import { errorText } from '../api.js';
import { useApp, useData } from '../context.js';
import { tick } from '../haptics.js';
import { useNav } from '../navigation.js';
import { Empty, Loading, ProgressBar, Screen } from '../components/Screen.js';
import { TaskRow } from '../components/TaskRow.js';
import { useToast } from '../components/UndoToast.js';

export function ProjectsScreen() {
  const nav = useNav();
  const data = useData((a) => a.projects(), 'projects');
  if (data.state === 'loading') return <Loading />;
  if (data.state === 'error') return <p role="alert">Could not load projects: {data.error}</p>;
  const add = (
    <button
      type="button"
      className="azu-outline-button"
      onClick={() => {
        nav.open({ kind: 'newProject' });
      }}
    >
      New project
    </button>
  );
  return (
    <>
      <header className="azu-header">
        <h1>Projects</h1>
        {data.data.length > 0 && add}
      </header>
      <div className="azu-content">
        {data.data.length === 0 ? (
          <Empty title="Group tasks into a project">
            <p className="azu-muted">For example “Move house”, with its tasks and dates.</p>
            {add}
          </Empty>
        ) : (
          <ul className="azu-list">
            {data.data.map((p) => (
              <li key={p.project.id} className="azu-card-item">
                <button
                  type="button"
                  className="azu-card"
                  onClick={() => {
                    nav.open({ kind: 'project', projectId: p.project.id });
                  }}
                >
                  <span className="azu-row-title">{p.project.title}</span>
                  <ProgressBar value={p.progress} label={`${p.project.title} progress`} />
                  <span className="azu-row-detail">
                    {p.doneTasks} of {p.doneTasks + p.openTasks} tasks done
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

export function ProjectScreen({ projectId }: { readonly projectId: EntityId }) {
  const { api, refresh } = useApp();
  const nav = useNav();
  const toast = useToast();
  const projects = useData((a) => a.projects(), 'projects');
  const tasks = useData((a) => a.projectTasks(projectId), `project:${projectId}`);
  const milestones = useData((a) => a.milestones(projectId), `milestones:${projectId}`);
  const title =
    projects.state === 'ready'
      ? (projects.data.find((p) => p.project.id === projectId)?.project.title ?? 'Project')
      : 'Project';
  return (
    <Screen
      title={title}
      onBack={nav.close}
      actions={
        <>
          <button
            type="button"
            className="azu-outline-button"
            onClick={() => {
              nav.open({ kind: 'newMilestone', projectId });
            }}
          >
            Milestone
          </button>
          <button
            type="button"
            className="azu-outline-button"
            onClick={() => {
              nav.open({ kind: 'quickAdd', projectId });
            }}
          >
            Add task
          </button>
        </>
      }
    >
      {tasks.state === 'loading' && <Loading />}
      {tasks.state === 'error' && <p role="alert">{tasks.error}</p>}
      {tasks.state === 'ready' &&
        (tasks.data.length === 0 &&
        (milestones.state !== 'ready' || milestones.data.length === 0) ? (
          <Empty title="No tasks in this project yet" />
        ) : (
          groupByMilestone(tasks.data, milestones.state === 'ready' ? milestones.data : []).map(
            (g) => {
              const done = g.tasks.filter((t) => t.status === 'completed').length;
              return (
                <section key={g.key} className="azu-group" aria-label={g.label}>
                  <h2 className="azu-group-title azu-milestone-title">
                    <span>{g.label}</span>
                    {g.tasks.length > 0 && (
                      <span className="azu-muted">
                        {done}/{g.tasks.length}
                      </span>
                    )}
                  </h2>
                  {g.range && <p className="azu-muted azu-milestone-range">{g.range}</p>}
                  {g.tasks.length === 0 ? (
                    <p className="azu-muted">No tasks yet. Pick this milestone in a task.</p>
                  ) : (
                    <ul className="azu-list">
                      {g.tasks.map((t) => {
                        const isDone = t.status === 'completed';
                        return (
                          <TaskRow
                            key={t.id}
                            title={t.title}
                            detail={describeSchedule(t.schedule)}
                            done={isDone}
                            onToggle={
                              t.schedule.kind === 'once'
                                ? () => {
                                    if (!isDone) tick();
                                    void api.setCompleted(t.id, !isDone).then((r) => {
                                      if (r.ok) refresh();
                                      else toast({ message: errorText(r.error) });
                                    });
                                  }
                                : undefined
                            }
                            onOpen={() => {
                              nav.open({ kind: 'editor', taskId: t.id });
                            }}
                          />
                        );
                      })}
                    </ul>
                  )}
                </section>
              );
            },
          )
        ))}
    </Screen>
  );
}

interface Group {
  readonly key: string;
  readonly label: string;
  readonly range: string | null;
  readonly tasks: readonly Task[];
}

/** Milestones in order, then tasks without one; an empty "Other" group is left out. */
export function groupByMilestone(
  tasks: readonly Task[],
  milestones: readonly Milestone[],
): Group[] {
  const groups: Group[] = milestones.map((m) => ({
    key: m.id,
    label: m.shortName,
    range: `${describeDate(m.start)} – ${describeDate(m.end)}`,
    tasks: tasks.filter((t) => t.milestoneId === m.id),
  }));
  const known = new Set(milestones.map((m) => m.id));
  const rest = tasks.filter((t) => !t.milestoneId || !known.has(t.milestoneId));
  if (rest.length > 0 || groups.length === 0)
    groups.push({
      key: 'none',
      label: groups.length ? 'Other tasks' : 'Tasks',
      range: null,
      tasks: rest,
    });
  return groups;
}

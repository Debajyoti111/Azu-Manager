import type { CSSProperties } from 'react';
import type { EntityId } from '@azu/core';
import { describeSchedule, describeDate, type Milestone, type Task } from '@azu/core';
import { errorText } from '../api.js';
import { useApp, useData } from '../context.js';
import { tick } from '../haptics.js';
import { useNav } from '../navigation.js';
import { Dial } from '../components/Dial.js';
import { Icon } from '../components/Icon.js';
import { projectHue } from '../components/Lens.js';
import { Empty, Loading, Screen } from '../components/Screen.js';
import { TabHeader } from '../components/TabHeader.js';
import { TaskRow } from '../components/TaskRow.js';
import { useToast } from '../components/UndoToast.js';

/** The project's own colour, for its ring and edge. Never for text: not every hue is readable. */
const hueOf = (id: EntityId) => ({ '--azu-hue': projectHue(id) }) as CSSProperties;

export function ProjectsScreen() {
  const nav = useNav();
  const data = useData((a) => a.projects(), 'projects');
  if (data.state === 'loading') return <Loading />;
  if (data.state === 'error') return <p role="alert">Could not load projects: {data.error}</p>;
  const open = data.data.reduce((n, p) => n + p.openTasks, 0);
  return (
    <>
      <TabHeader
        title="Projects"
        subtitle={
          data.data.length > 0
            ? `${String(open)} open ${open === 1 ? 'task' : 'tasks'} in ${String(data.data.length)} ${data.data.length === 1 ? 'project' : 'projects'}`
            : undefined
        }
      />
      <div className="azu-content">
        {data.data.length === 0 ? (
          <Empty icon="projects" title="Group tasks into a project">
            <p className="azu-muted">For example “Move house”, with its tasks and dates.</p>
            <button
              type="button"
              className="azu-button"
              onClick={() => {
                nav.open({ kind: 'newProject' });
              }}
            >
              New project
            </button>
          </Empty>
        ) : (
          <ul className="azu-list azu-card-grid">
            {data.data.map((p) => (
              <li key={p.project.id} className="azu-card-item">
                <button
                  type="button"
                  className="azu-card azu-project-card"
                  style={hueOf(p.project.id)}
                  onClick={() => {
                    nav.open({ kind: 'project', projectId: p.project.id });
                  }}
                >
                  <Dial smooth done={p.progress} total={1} label={`${p.project.title} progress`}>
                    <strong aria-hidden="true">{Math.round(p.progress * 100)}%</strong>
                  </Dial>
                  <span className="azu-project-text">
                    <span className="azu-row-title">{p.project.title}</span>
                    <span className="azu-row-detail">
                      {p.doneTasks} of {p.doneTasks + p.openTasks} tasks done
                    </span>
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
  const all = tasks.state === 'ready' ? tasks.data : [];
  const done = all.filter((t) => t.status === 'completed').length;
  const groups = groupByMilestone(all, milestones.state === 'ready' ? milestones.data : []);
  const next = groups
    .flatMap((g) => g.tasks)
    .find((t) => t.status !== 'completed' && t.schedule.kind === 'once');
  return (
    <Screen title={title} onBack={nav.close}>
      {all.length > 0 && (
        <section className="azu-hero azu-day-hero" style={hueOf(projectId)} aria-label="Progress">
          <Dial done={done} total={all.length} label="Tasks done">
            <strong aria-hidden="true">{Math.round((done / all.length) * 100)}%</strong>
          </Dial>
          <div className="azu-day-hero-text">
            <p className="azu-hero-line">
              {done} of {all.length} tasks done
            </p>
            {next && <p className="azu-muted">Next: {next.title}</p>}
          </div>
        </section>
      )}
      {tasks.state === 'loading' && <Loading />}
      {tasks.state === 'error' && <p role="alert">{tasks.error}</p>}
      {tasks.state === 'ready' &&
        (tasks.data.length === 0 &&
        (milestones.state !== 'ready' || milestones.data.length === 0) ? (
          <Empty icon="projects" title="No tasks in this project yet" />
        ) : (
          groups.map((g) => {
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
                          next={t === next}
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
          })
        ))}
      <div className="azu-project-actions">
        <button
          type="button"
          className="azu-outline-button"
          onClick={() => {
            nav.open({ kind: 'newMilestone', projectId });
          }}
        >
          <Icon name="flag" />
          Add a milestone
        </button>
        <button
          type="button"
          className="azu-button"
          onClick={() => {
            nav.open({ kind: 'quickAdd', projectId });
          }}
        >
          <Icon name="plus" />
          Add task
        </button>
      </div>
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

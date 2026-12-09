import type { EntityId } from '@azu/core';
import { describeSchedule } from '@azu/core';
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
      className="azu-text-button"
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
  const title =
    projects.state === 'ready'
      ? (projects.data.find((p) => p.project.id === projectId)?.project.title ?? 'Project')
      : 'Project';
  return (
    <Screen
      title={title}
      onBack={nav.close}
      actions={
        <button
          type="button"
          className="azu-text-button"
          onClick={() => {
            nav.open({ kind: 'quickAdd', projectId });
          }}
        >
          Add task
        </button>
      }
    >
      {tasks.state === 'loading' && <Loading />}
      {tasks.state === 'error' && <p role="alert">{tasks.error}</p>}
      {tasks.state === 'ready' &&
        (tasks.data.length === 0 ? (
          <Empty title="No tasks in this project yet" />
        ) : (
          <ul className="azu-list">
            {tasks.data.map((t) => {
              const done = t.status === 'completed';
              return (
                <TaskRow
                  key={t.id}
                  title={t.title}
                  detail={describeSchedule(t.schedule)}
                  done={done}
                  onToggle={
                    t.schedule.kind === 'once'
                      ? () => {
                          if (!done) tick();
                          void api.setCompleted(t.id, !done).then((r) => {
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
        ))}
    </Screen>
  );
}

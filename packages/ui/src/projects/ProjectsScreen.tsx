import type { CSSProperties } from 'react';
import type { ProjectView } from '@azu/core';
import { Cover, hueOf } from '../components/Cover.js';
import { Empty, Loading } from '../components/Screen.js';
import { TabHeader } from '../components/TabHeader.js';
import { useApp, useData } from '../context.js';
import { plural, timeLeft } from '../dates.js';
import { useNav } from '../navigation.js';
import { roadShare } from './groups.js';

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
            ? `${plural(open, 'open task')} in ${plural(data.data.length, 'project')}`
            : undefined
        }
      />
      <div className="azu-content">
        {data.data.length === 0 ? (
          <Empty icon="projects" title="Start a project">
            <p className="azu-muted">
              For something with more than a few tasks: a trip, an exam, a move.
            </p>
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
                <ProjectCard view={p} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

function ProjectCard({ view }: { readonly view: ProjectView }) {
  const { api } = useApp();
  const nav = useNav();
  const { project, milestones, doneTasks, openTasks } = view;
  const { today } = api.quickAddContext();
  const share = roadShare(milestones, view.progress);
  return (
    <button
      type="button"
      className="azu-card azu-project"
      style={hueOf(project.id)}
      onClick={() => {
        nav.open({ kind: 'project', projectId: project.id });
      }}
    >
      <Cover id={project.id} title={project.title} thumb={view.coverThumb} />
      <span className="azu-project-head">
        <span className="azu-project-name">{project.title}</span>
        <strong className="azu-project-share">
          {Math.round(view.progress * 100)}%
          <small>
            {' '}
            of tasks<span className="azu-sr"> done</span>
          </small>
        </strong>
      </span>
      <span
        className="azu-trail"
        aria-hidden="true"
        style={{ '--at': share, '--done': view.progress } as CSSProperties}
      >
        <span className="azu-trail-lit" />
        {milestones.map((m, i) => (
          <span
            key={m.milestone.id}
            className={`azu-trail-stop${m.done ? ' is-done' : ''}`}
            style={{ left: `${String(((i + 1) / (milestones.length + 1)) * 100)}%` }}
          />
        ))}
        <span
          className={`azu-trail-stop is-goal${share >= 1 ? ' is-done' : ''}`}
          style={{ left: '100%' }}
        />
      </span>
      <span className="azu-project-foot">
        <span>
          {view.next
            ? `Next: ${view.next}`
            : doneTasks + openTasks === 0
              ? 'No tasks yet'
              : `${String(doneTasks)} of ${plural(doneTasks + openTasks, 'task')} done`}
        </span>
        <span>{timeLeft(project.dates, today)}</span>
      </span>
    </button>
  );
}

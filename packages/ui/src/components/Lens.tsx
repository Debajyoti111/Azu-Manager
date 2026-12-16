import type { EntityId, Task } from '@azu/core';
import { useData } from '../context.js';

/** What Today is narrowed to. Milestone `null` means the whole project. */
export type LensValue =
  | { readonly kind: 'all' }
  | { readonly kind: 'habits' }
  | { readonly kind: 'project'; readonly id: EntityId; readonly milestone: EntityId | null };

export const ALL: LensValue = { kind: 'all' };

export function matchesLens(task: Task, lens: LensValue): boolean {
  switch (lens.kind) {
    case 'all':
      return true;
    case 'habits':
      return task.schedule.kind === 'recurring';
    case 'project':
      return (
        task.projectId === lens.id &&
        (lens.milestone === null || task.milestoneId === lens.milestone)
      );
  }
}

/** Project colours come from a fixed set, chosen by id so a project keeps its colour. */
const HUES = ['#22e6ff', '#ffb547', '#8b7bff', '#ff3dbd', '#4ade80', '#60a5fa'] as const;
export function projectHue(id: EntityId): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length] ?? HUES[0];
}

/**
 * The "lens" chips over Today: everything, habits only, or one project; a chosen project
 * opens a second row with its milestones.
 */
export function Lens({
  value,
  onChange,
}: {
  readonly value: LensValue;
  readonly onChange: (v: LensValue) => void;
}) {
  const projects = useData((a) => a.projects(), 'lens-projects');
  const projectId = value.kind === 'project' ? value.id : null;
  const milestones = useData(
    (a) => (projectId ? a.milestones(projectId) : Promise.resolve([])),
    `lens-ms-${projectId ?? ''}`,
  );
  const list =
    projects.state === 'ready' ? projects.data.filter((p) => p.project.status !== 'archived') : [];
  const ms = milestones.state === 'ready' && projectId ? milestones.data : [];
  return (
    <div className="azu-lens">
      <div className="azu-lens-row" role="group" aria-label="Show tasks from">
        <span className="azu-lens-label" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <circle cx="11" cy="11" r="6" />
            <path d="m20 20-4.5-4.5" />
          </svg>
          Lens
        </span>
        <button
          type="button"
          className="azu-chip"
          aria-pressed={value.kind === 'all'}
          onClick={() => {
            onChange(ALL);
          }}
        >
          All
        </button>
        <button
          type="button"
          className="azu-chip"
          aria-pressed={value.kind === 'habits'}
          aria-label="Only habits"
          onClick={() => {
            onChange({ kind: 'habits' });
          }}
        >
          Habits
        </button>
        {list.map((p) => (
          <button
            key={p.project.id}
            type="button"
            className="azu-chip"
            aria-pressed={projectId === p.project.id}
            onClick={() => {
              onChange(
                projectId === p.project.id
                  ? ALL
                  : { kind: 'project', id: p.project.id, milestone: null },
              );
            }}
          >
            <span
              className="azu-chip-dot"
              style={{ background: projectHue(p.project.id) }}
              aria-hidden="true"
            />
            {p.project.title}
          </button>
        ))}
      </div>
      {value.kind === 'project' && ms.length > 0 && (
        <div className="azu-lens-row azu-lens-sub" role="group" aria-label="Milestone">
          <button
            type="button"
            className="azu-chip azu-chip-sub"
            aria-pressed={value.milestone === null}
            onClick={() => {
              onChange({ ...value, milestone: null });
            }}
          >
            Whole project
          </button>
          {ms.map((m) => (
            <button
              key={m.id}
              type="button"
              className="azu-chip azu-chip-sub"
              aria-pressed={value.milestone === m.id}
              onClick={() => {
                onChange({ ...value, milestone: value.milestone === m.id ? null : m.id });
              }}
            >
              ◆ {m.title || m.shortName}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

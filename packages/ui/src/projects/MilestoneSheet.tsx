import { useState, type SyntheticEvent } from 'react';
import { addDays, type EntityId, type MilestoneView, parseCivilDate } from '@azu/core';
import { errorText } from '../api.js';
import { Icon } from '../components/Icon.js';
import { useRemove } from '../components/remove.js';
import { Sheet } from '../components/Sheet.js';
import { useToast } from '../components/UndoToast.js';
import { useApp, useData } from '../context.js';
import { sparkBurst } from '../effects.js';
import { tick } from '../haptics.js';
import { useNav } from '../navigation.js';

/** Adds a milestone, or changes one: its name, its dates, and whether it is reached. */
export function MilestoneSheet({
  projectId,
  milestoneId,
}: {
  readonly projectId: EntityId;
  readonly milestoneId?: EntityId | undefined;
}) {
  const nav = useNav();
  const projects = useData((a) => a.projects(), 'projects');
  const project =
    projects.state === 'ready' ? projects.data.find((p) => p.project.id === projectId) : undefined;
  const own = project?.milestones.find((m) => m.milestone.id === milestoneId) ?? null;
  return (
    <Sheet title={milestoneId === undefined ? 'New milestone' : 'Milestone'} onClose={nav.close}>
      {project && (milestoneId === undefined || own) && (
        <Fields
          projectId={projectId}
          view={own}
          after={project.milestones.at(-1)?.milestone.end ?? null}
          onClose={nav.close}
        />
      )}
    </Sheet>
  );
}

function Fields({
  projectId,
  view,
  after,
  onClose,
}: {
  readonly projectId: EntityId;
  readonly view: MilestoneView | null;
  /** The day the last milestone ends: a new one starts the day after. */
  readonly after: MilestoneView['milestone']['end'] | null;
  readonly onClose: () => void;
}) {
  const { api, refresh } = useApp();
  const toast = useToast();
  const remove = useRemove();
  const { today } = api.quickAddContext();
  const m = view?.milestone;
  const first = after !== null && after >= today ? addDays(after, 1) : today;
  const [shortName, setShortName] = useState(m?.shortName ?? '');
  const [start, setStart] = useState<string>(m?.start ?? first);
  const [end, setEnd] = useState<string>(m?.end ?? addDays(first, 7));
  const [error, setError] = useState<string | null>(null);

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const s = parseCivilDate(start);
    const en = parseCivilDate(end);
    if (!s.ok || !en.ok) {
      setError('Pick a start and an end date.');
      return;
    }
    const draft = {
      shortName,
      // A longer title that an assistant wrote stays.
      ...(m && m.title !== m.shortName ? { title: m.title } : {}),
      start: s.value,
      end: en.value,
    };
    void (m ? api.updateMilestone(m.id, draft) : api.createMilestone(projectId, draft)).then(
      (r) => {
        if (!r.ok) {
          setError(errorText(r.error));
          return;
        }
        refresh();
        onClose();
      },
    );
  };

  const marked = m !== undefined && m.doneAtUtc !== null;
  return (
    <form onSubmit={submit} className="azu-form">
      <label className="azu-field">
        <span>Name</span>
        <input
          autoFocus={!m}
          className="azu-input"
          maxLength={32}
          placeholder="e.g. Design"
          value={shortName}
          onChange={(e) => {
            setShortName(e.target.value);
          }}
        />
      </label>
      <div className="azu-inline">
        <label className="azu-field">
          <span>Starts</span>
          <input
            type="date"
            className="azu-input"
            value={start}
            onChange={(e) => {
              setStart(e.target.value);
            }}
          />
        </label>
        <label className="azu-field">
          <span>Ends</span>
          <input
            type="date"
            className="azu-input"
            value={end}
            onChange={(e) => {
              setEnd(e.target.value);
            }}
          />
        </label>
      </div>
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="azu-button" disabled={shortName.trim() === ''}>
        {m ? 'Save' : 'Add milestone'}
      </button>
      {m && (
        <div className="azu-sheet-more">
          {(marked || !view.done) && (
            <button
              type="button"
              className="azu-outline-button"
              onClick={(e) => {
                if (!marked) {
                  tick();
                  sparkBurst(e.currentTarget);
                }
                void api.setMilestoneDone(m.id, !marked).then((r) => {
                  if (!r.ok) {
                    setError(errorText(r.error));
                    return;
                  }
                  refresh();
                  onClose();
                  toast({
                    message: marked
                      ? `“${m.shortName}” is open again.`
                      : `Milestone reached: “${m.shortName}”. Well done!`,
                  });
                });
              }}
            >
              {marked ? 'Not reached yet' : 'Mark as reached'}
            </button>
          )}
          <button
            type="button"
            className="azu-text-button azu-danger"
            onClick={() => {
              void remove('milestone', m.id, 'Milestone').then((done) => {
                if (done) onClose();
              });
            }}
          >
            <Icon name="trash" />
            Move to Trash
          </button>
        </div>
      )}
    </form>
  );
}

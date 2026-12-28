import { useState } from 'react';
import { type EntityId, parseCivilDate, type ProjectEdit, type ProjectView } from '@azu/core';
import { errorText } from '../api.js';
import { useConfirm } from '../components/Confirm.js';
import { Cover } from '../components/Cover.js';
import { Icon } from '../components/Icon.js';
import { useRemove } from '../components/remove.js';
import { Loading, Screen } from '../components/Screen.js';
import { useApp, useData } from '../context.js';
import { readPicture } from '../files.js';
import { useNav } from '../navigation.js';

export function ProjectSettings({ projectId }: { readonly projectId: EntityId }) {
  const nav = useNav();
  const data = useData((a) => a.projects(), 'projects');
  const view =
    data.state === 'ready' ? data.data.find((p) => p.project.id === projectId) : undefined;
  return (
    <Screen title="Project settings" onBack={nav.close}>
      {data.state === 'loading' && <Loading />}
      {data.state === 'error' && <p role="alert">{data.error}</p>}
      {view && <Settings view={view} />}
    </Screen>
  );
}

function Settings({ view }: { readonly view: ProjectView }) {
  const { api, refresh } = useApp();
  const nav = useNav();
  const confirm = useConfirm();
  const remove = useRemove();
  const { project } = view;
  const [title, setTitle] = useState(project.title);
  const [start, setStart] = useState<string>(project.dates.start);
  const [end, setEnd] = useState<string>(project.dates.end ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = (edit: ProjectEdit) => {
    void api.updateProject(project.id, edit).then((r) => {
      setError(r.ok ? null : errorText(r.error));
      if (r.ok) refresh();
    });
  };
  const saveDates = (from: string, to: string) => {
    const s = parseCivilDate(from);
    const e = to === '' ? null : parseCivilDate(to);
    // While a date is being typed it is not one yet.
    if (!s.ok || (e && !e.ok)) return;
    save({ dates: { start: s.value, end: e?.value ?? null } });
  };
  const changePicture = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      const read = await readPicture(file);
      if (!read.ok) {
        setError(
          read.problem === 'too_big'
            ? 'That picture is over 10 MB. Pick a smaller one.'
            : 'That kind of picture cannot be shown. Pick a JPG or PNG.',
        );
        return;
      }
      const r = await api.addFile({ projectId: project.id, role: 'cover' }, read.file);
      if (r.ok) refresh();
      else setError(errorText(r.error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="azu-project-settings">
      <div className="azu-cover-frame">
        <Cover id={project.id} title={project.title} thumb={view.coverThumb} />
        <div className="azu-cover-actions">
          {project.coverId && (
            <button
              type="button"
              className="azu-outline-button"
              onClick={() => {
                void api.removeCover(project.id).then((r) => {
                  if (r.ok) refresh();
                  else setError(errorText(r.error));
                });
              }}
            >
              Remove
            </button>
          )}
          <label className="azu-outline-button azu-file-button">
            {busy ? 'Adding…' : 'Change picture'}
            <input
              type="file"
              accept="image/*"
              className="azu-sr"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void changePicture(file);
              }}
            />
          </label>
        </div>
      </div>
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
      <label className="azu-field azu-title-field">
        <span>Name</span>
        <input
          className="azu-input"
          maxLength={200}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
          }}
          onBlur={() => {
            if (title.trim() === '') setTitle(project.title);
            else if (title.trim() !== project.title) save({ title });
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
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
              saveDates(e.target.value, end);
            }}
          />
        </label>
        <label className="azu-field">
          <span>Ends (optional)</span>
          <input
            type="date"
            className="azu-input"
            value={end}
            onChange={(e) => {
              setEnd(e.target.value);
              saveDates(start, e.target.value);
            }}
          />
        </label>
      </div>
      <Toggle
        label="Files and pictures"
        detail="Show the Files tab in this project"
        on={project.attachmentsOn}
        onChange={(attachmentsOn) => {
          save({ attachmentsOn });
        }}
      />
      <Toggle
        label="Diaries"
        detail="Allow diaries in the Logs tab"
        on={project.diariesOn}
        onChange={(diariesOn) => {
          save({ diariesOn });
        }}
      />
      <button
        type="button"
        className="azu-text-button azu-danger"
        onClick={() => {
          void confirm({
            title: `Move “${project.title}” to Trash?`,
            message:
              'Its tasks, milestones, logs, files and links go with it. You can restore it for 30 days.',
            confirmLabel: 'Move to Trash',
            icon: 'trash',
          }).then(async (yes) => {
            if (yes && (await remove('project', project.id, 'Project'))) nav.close();
          });
        }}
      >
        <Icon name="trash" />
        Move project to Trash
      </button>
    </div>
  );
}

function Toggle({
  label,
  detail,
  on,
  onChange,
}: {
  readonly label: string;
  readonly detail: string;
  readonly on: boolean;
  readonly onChange: (on: boolean) => void;
}) {
  return (
    <label className="azu-toggle-row">
      <span>
        {label}
        <small className="azu-muted">{detail}</small>
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={on}
        onChange={(e) => {
          onChange(e.target.checked);
        }}
      />
    </label>
  );
}

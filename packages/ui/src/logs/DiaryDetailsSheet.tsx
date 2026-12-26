import { useState, type SyntheticEvent } from 'react';
import type { EntityId, Note } from '@azu/core';
import { errorText } from '../api.js';
import { Sheet } from '../components/Sheet.js';
import { useApp, useData } from '../context.js';
import { useNav } from '../navigation.js';
import { useRoom } from '../levels/use-unlocks.js';
import { RoomAsk } from '../plus/PlusAsk.js';
import { ProjectPicker } from './NoteScreen.js';

/** A diary's name, line below it and project. A new diary opens on its first page. */
export function DiaryDetailsSheet({
  diaryId,
  projectId,
}: {
  readonly diaryId?: EntityId | undefined;
  readonly projectId?: EntityId | undefined;
}) {
  const nav = useNav();
  const data = useData(
    (a) => (diaryId === undefined ? Promise.resolve(null) : a.note(diaryId)),
    `diary:${diaryId ?? 'new'}`,
  );
  const room = useRoom();
  const logs = useData((a) => a.logs(), 'logs');
  const full =
    diaryId === undefined &&
    logs.state === 'ready' &&
    room !== null &&
    logs.data.diaries.length >= room.limits.diaries;
  return (
    <Sheet title={diaryId === undefined ? 'New diary' : 'Diary'} onClose={nav.close}>
      {full && <RoomAsk what="diaries" level={room.level} />}
      {!full && room && data.state === 'ready' && logs.state !== 'loading' && (
        <Details diary={data.data} projectId={projectId} />
      )}
    </Sheet>
  );
}

function Details({
  diary,
  projectId,
}: {
  readonly diary: Note | null;
  readonly projectId: EntityId | undefined;
}) {
  const { api, refresh } = useApp();
  const nav = useNav();
  const [title, setTitle] = useState(diary?.title ?? '');
  const [subtitle, setSubtitle] = useState(diary?.subtitle ?? '');
  const [project, setProject] = useState<EntityId | null>(diary?.projectId ?? projectId ?? null);
  const [error, setError] = useState<string | null>(null);
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    void api
      .saveNote(
        { title, subtitle, projectId: project, ...(diary ? {} : { kind: 'diary' }) },
        diary?.id,
      )
      .then((r) => {
        if (!r.ok) {
          setError(errorText(r.error));
          return;
        }
        refresh();
        if (diary) nav.close();
        else nav.replace({ kind: 'diary', diaryId: r.value.id, write: true });
      });
  };
  return (
    <form onSubmit={submit} className="azu-form">
      <label className="azu-field azu-title-field">
        <span className="azu-sr">Name</span>
        <input
          className="azu-input"
          autoFocus
          maxLength={200}
          placeholder="Name, like My days"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
          }}
        />
      </label>
      <label className="azu-field">
        <span>Subtitle (optional)</span>
        <input
          className="azu-input"
          maxLength={200}
          value={subtitle}
          onChange={(e) => {
            setSubtitle(e.target.value);
          }}
        />
      </label>
      <ProjectPicker value={project} onChange={setProject} />
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="azu-button" disabled={title.trim() === ''}>
        {diary ? 'Save' : 'Open the first page'}
      </button>
    </form>
  );
}

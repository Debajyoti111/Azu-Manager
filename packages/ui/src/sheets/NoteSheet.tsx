import { useState, type SyntheticEvent } from 'react';
import type { EntityId, Note } from '@azu/core';
import { errorText } from '../api.js';
import { useApp, useData } from '../context.js';
import { useConfirm } from '../components/Confirm.js';
import { Sheet } from '../components/Sheet.js';
import { useToast } from '../components/UndoToast.js';

function NoteForm({ note, onClose }: { readonly note: Note | null; readonly onClose: () => void }) {
  const { api, refresh } = useApp();
  const toast = useToast();
  const confirm = useConfirm();
  const [title, setTitle] = useState(note?.title ?? '');
  const [body, setBody] = useState(note?.body ?? '');
  const [pinned, setPinned] = useState(note?.pinned ?? false);
  const [error, setError] = useState<string | null>(null);

  const save = (e: SyntheticEvent) => {
    e.preventDefault();
    void api
      .saveNote({ title, body, pinned, projectId: note?.projectId ?? null }, note?.id)
      .then((r) => {
        if (!r.ok) {
          setError(errorText(r.error));
          return;
        }
        refresh();
        onClose();
      });
  };

  const remove = async (id: EntityId) => {
    const sure = await confirm({
      title: `Delete “${note?.title ?? 'this note'}”?`,
      message: 'You can undo it right after.',
      confirmLabel: 'Delete',
    });
    if (!sure) return;
    void api.setNoteDeleted(id, true).then((r) => {
      if (!r.ok) {
        setError(errorText(r.error));
        return;
      }
      refresh();
      onClose();
      toast({
        message: 'Note deleted.',
        undo: () => {
          void api.setNoteDeleted(id, false).then(() => {
            refresh();
          });
        },
      });
    });
  };

  return (
    <Sheet title={note ? 'Note' : 'New note'} onClose={onClose}>
      <form onSubmit={save} className="azu-form">
        <label className="azu-field">
          <span>Title</span>
          <input
            data-autofocus
            className="azu-input"
            maxLength={200}
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
            }}
          />
        </label>
        <label className="azu-field">
          <span>Note</span>
          <textarea
            className="azu-input azu-note-body"
            rows={10}
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
            }}
          />
        </label>
        <label className="azu-check-line">
          <input
            type="checkbox"
            checked={pinned}
            onChange={(e) => {
              setPinned(e.target.checked);
            }}
          />
          Pin to the top
        </label>
        {error && (
          <p className="azu-error" role="alert">
            {error}
          </p>
        )}
        <div className="azu-actions">
          {note ? (
            <button
              type="button"
              className="azu-text-button azu-danger"
              onClick={() => {
                void remove(note.id);
              }}
            >
              Delete
            </button>
          ) : (
            <span />
          )}
          <button type="submit" className="azu-button" disabled={title.trim() === ''}>
            Save
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/** Opens an existing note once loaded, or an empty form for a new one. */
export function NoteSheet({
  noteId,
  onClose,
}: {
  readonly noteId?: EntityId | undefined;
  readonly onClose: () => void;
}) {
  const notes = useData((a) => a.notes(), 'notes');
  if (noteId === undefined) return <NoteForm note={null} onClose={onClose} />;
  if (notes.state !== 'ready') return null;
  const note = notes.data.find((n) => n.id === noteId) ?? null;
  return <NoteForm note={note} onClose={onClose} />;
}

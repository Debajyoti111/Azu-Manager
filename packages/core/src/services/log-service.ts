import { err, ok, type Result } from '../result.js';
import { validation, type DomainError } from '../errors.js';
import type { EntityId } from '../value-objects/entity-id.js';
import type { IdPort } from '../ports/id.js';
import type { StoragePort, UnitOfWork } from '../ports/storage.js';
import { newSyncMeta } from '../entities/sync-meta.js';
import { validateNoteDraft, type Note, type NoteDraft } from '../entities/note.js';
import {
  ATTACHMENT,
  isPicture,
  validateAttachmentDraft,
  type Attachment,
  type AttachmentDraft,
  type AttachmentOwner,
} from '../entities/attachment.js';
import { noteBlocks, pictureIds } from '../rich-text.js';

export interface LogServiceDeps {
  readonly storage: StoragePort;
  readonly ids: IdPort;
}

/** Notes, diaries and their pages, and stored files. One transaction per call. */
export class LogService {
  constructor(private readonly deps: LogServiceDeps) {}

  /** Creates a note, diary or page, or with `id` changes the fields the draft has. */
  async saveNote(draft: NoteDraft, id?: EntityId): Promise<Result<Note, DomainError>> {
    return this.deps.storage.runInTransaction(async (uow): Promise<Result<Note, DomainError>> => {
      const old = id === undefined ? null : await uow.getNote(id);
      if (id !== undefined && old?.deletedAtUtc !== null)
        return err({ kind: 'not_found', entity: 'note', id });
      const pageDate = draft.pageDate ?? old?.pageDate;
      const checked = validateNoteDraft(
        old
          ? {
              title: draft.title,
              kind: old.kind,
              ...(old.bookId === null ? {} : { bookId: old.bookId }),
              ...(pageDate ? { pageDate } : {}),
              subtitle: draft.subtitle ?? old.subtitle,
              body: draft.body ?? old.body,
              format: draft.format ?? old.format,
              pinned: draft.pinned ?? old.pinned,
              projectId: draft.projectId === undefined ? old.projectId : draft.projectId,
            }
          : draft,
      );
      if (!checked.ok) return checked;
      const d = checked.value;
      const kind = d.kind ?? 'note';
      if (d.bookId !== undefined) {
        const book = await uow.getNote(d.bookId);
        if (book?.kind !== 'diary' || book.deletedAtUtc !== null)
          return err({ kind: 'not_found', entity: 'diary', id: d.bookId });
      }
      const projectId =
        kind === 'page' ? null : (d.projectId ?? null);
      if (projectId !== null && projectId !== old?.projectId) {
        const p = await uow.getProject(projectId);
        if (p?.deletedAtUtc !== null)
          return err({ kind: 'not_found', entity: 'project', id: projectId });
        if (kind === 'diary' && !p.diariesOn)
          return err(validation('projectId', 'diaries are turned off for this project'));
      }
      const hlc = await uow.nextHlc();
      const note: Note = {
        ...(old ?? newSyncMeta(uow.nowUtcMs, hlc)),
        id: old?.id ?? this.deps.ids.newId(),
        kind,
        bookId: d.bookId ?? null,
        pageDate: d.pageDate ?? null,
        projectId,
        title: d.title,
        subtitle: (d.subtitle ?? '').trim(),
        body: d.body ?? '',
        format: d.format ?? 'plain',
        pinned: d.pinned ?? false,
        updatedAtUtc: uow.nowUtcMs,
        hlc,
      };
      await uow.putNote(note);
      if (old && old.body !== note.body) await keepUsedPictures(uow, note);
      return ok(note);
    });
  }

  /** Stores a file. A cover takes the place of the project's earlier picture. */
  async addAttachment(
    owner: AttachmentOwner,
    draft: AttachmentDraft,
  ): Promise<Result<Attachment, DomainError>> {
    const checked = validateAttachmentDraft(draft);
    if (!checked.ok) return checked;
    const d = checked.value;
    if (owner.role !== 'file' && !isPicture(d.mime))
      return err(validation('mime', 'pick a PNG, JPEG, WebP or GIF picture'));
    return this.deps.storage.runInTransaction(
      async (uow): Promise<Result<Attachment, DomainError>> => {
        const project = 'projectId' in owner ? await uow.getProject(owner.projectId) : null;
        if ('projectId' in owner) {
          if (project?.deletedAtUtc !== null)
            return err({ kind: 'not_found', entity: 'project', id: owner.projectId });
          if (owner.role === 'file' && !project.attachmentsOn)
            return err(validation('project', 'files are turned off for this project'));
        } else {
          const note = await uow.getNote(owner.noteId);
          if (note?.deletedAtUtc !== null)
            return err({ kind: 'not_found', entity: 'note', id: owner.noteId });
        }
        const used = await uow.attachmentBytes();
        if (used.live + d.size > ATTACHMENT.maxTotal)
          return err(
            validation('size', 'your 60 MB for files is full; delete some or add a link instead'),
          );
        if (used.stored + d.size > ATTACHMENT.maxStored)
          return err(
            validation(
              'size',
              'deleted files still take up space for 30 days; add a link instead for now',
            ),
          );
        const attachment: Attachment = {
          ...newSyncMeta(uow.nowUtcMs, await uow.nextHlc()),
          id: this.deps.ids.newId(),
          projectId: 'projectId' in owner ? owner.projectId : null,
          noteId: 'noteId' in owner ? owner.noteId : null,
          role: owner.role,
          name: d.name,
          mime: d.mime,
          size: d.size,
          width: d.width ?? null,
          height: d.height ?? null,
          thumb: d.thumb ?? '',
          chunkCount: d.chunks.length,
        };
        await uow.addAttachment(attachment, d.chunks);
        if (owner.role === 'cover' && project) {
          if (project.coverId !== null)
            await uow.softDeleteTree({ type: 'attachment', id: project.coverId });
          await uow.putProject({
            ...project,
            coverId: attachment.id,
            updatedAtUtc: uow.nowUtcMs,
            hlc: await uow.nextHlc(),
          });
        }
        return ok(attachment);
      },
    );
  }
}

/**
 * A picture taken out of a text goes to the Trash with that edit, and comes back when an undo
 * puts it in again, so its space is freed without a separate step.
 */
async function keepUsedPictures(uow: UnitOfWork, note: Note): Promise<void> {
  const used = new Set(pictureIds(noteBlocks(note)));
  for (const a of await uow.listInlineAttachments(note.id)) {
    const root = { type: 'attachment', id: a.id } as const;
    if (used.has(a.id) && a.deletedAtUtc !== null) await uow.restoreTree(root);
    else if (!used.has(a.id) && a.deletedAtUtc === null) await uow.softDeleteTree(root);
  }
}

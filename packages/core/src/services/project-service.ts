import { err, ok, type Result } from '../result.js';
import { validation, type DomainError, type RangeConflict } from '../errors.js';
import type { EntityId } from '../value-objects/entity-id.js';
import type { ClockPort } from '../ports/clock.js';
import type { IdPort } from '../ports/id.js';
import type { StoragePort, TreeRoot, UnitOfWork } from '../ports/storage.js';
import { newSyncMeta } from '../entities/sync-meta.js';
import {
  validateProjectDraft,
  type Project,
  type ProjectDates,
  type ProjectDraft,
  type ProjectEdit,
} from '../entities/project.js';
import {
  validateMilestoneDraft,
  type Milestone,
  type MilestoneDraft,
} from '../entities/milestone.js';
import { validateLinkDraft, type LinkDraft, type ProjectLink } from '../entities/project-link.js';
import { fitScheduleToProject } from '../entities/task.js';

export interface ProjectServiceDeps {
  readonly storage: StoragePort;
  readonly clock: ClockPort;
  readonly ids: IdPort;
}

/** Fixed-width, so text order is time order; new items go last. */
const sortAt = (nowUtcMs: number): string => String(nowUtcMs).padStart(15, '0');

/** Projects and what hangs directly on them: milestones and links. One transaction per call. */
export class ProjectService {
  constructor(private readonly deps: ProjectServiceDeps) {}

  async createProject(draft: ProjectDraft): Promise<Result<Project, DomainError>> {
    const checked = validateProjectDraft(draft);
    if (!checked.ok) return checked;
    const d = checked.value;
    return this.deps.storage.runInTransaction(
      async (uow): Promise<Result<Project, DomainError>> => {
        const project: Project = {
          ...newSyncMeta(uow.nowUtcMs, await uow.nextHlc()),
          id: this.deps.ids.newId(),
          title: d.title,
          description: d.description ?? '',
          dates: d.dates,
          status: 'active',
          colorToken: d.colorToken ?? 'indigo',
          iconToken: d.iconToken ?? 'folder',
          coverId: null,
          attachmentsOn: true,
          diariesOn: true,
        };
        await uow.putProject(project);
        return ok(project);
      },
    );
  }

  /** New dates must still hold every task and milestone (§6.1); otherwise nothing changes. */
  async updateProject(id: EntityId, edit: ProjectEdit): Promise<Result<Project, DomainError>> {
    return this.deps.storage.runInTransaction(
      async (uow): Promise<Result<Project, DomainError>> => {
        const old = await liveProject(uow, id);
        if (!old.ok) return old;
        const next: Project = {
          ...old.value,
          ...edit,
          updatedAtUtc: uow.nowUtcMs,
          hlc: await uow.nextHlc(),
        };
        const checked = validateProjectDraft(next);
        if (!checked.ok) return checked;
        if (edit.dates) {
          const conflicts = await outside(uow, id, edit.dates);
          if (conflicts.length) return err({ kind: 'range_conflict', conflicts });
        }
        const project = { ...next, title: checked.value.title };
        await uow.putProject(project);
        return ok(project);
      },
    );
  }

  /** Takes the project's picture away; `LogService.addAttachment` sets a new one. */
  async removeCover(id: EntityId): Promise<Result<null, DomainError>> {
    return this.deps.storage.runInTransaction(async (uow): Promise<Result<null, DomainError>> => {
      const old = await liveProject(uow, id);
      if (!old.ok) return old;
      if (old.value.coverId === null) return ok(null);
      await uow.softDeleteTree({ type: 'attachment', id: old.value.coverId });
      await uow.putProject({
        ...old.value,
        coverId: null,
        updatedAtUtc: uow.nowUtcMs,
        hlc: await uow.nextHlc(),
      });
      return ok(null);
    });
  }

  async createMilestone(
    projectId: EntityId,
    draft: MilestoneDraft,
  ): Promise<Result<Milestone, DomainError>> {
    return this.deps.storage.runInTransaction(
      async (uow): Promise<Result<Milestone, DomainError>> => {
        const project = await liveProject(uow, projectId);
        if (!project.ok) return project;
        const checked = validateMilestoneDraft(draft, project.value.dates);
        if (!checked.ok) return checked;
        const existing = await uow.listMilestones(projectId);
        // After the last one, which stays right when an earlier milestone was deleted.
        const last = Number(existing.at(-1)?.sortKey ?? -1);
        const milestone: Milestone = {
          ...newSyncMeta(uow.nowUtcMs, await uow.nextHlc()),
          id: this.deps.ids.newId(),
          projectId,
          shortName: checked.value.shortName,
          title: checked.value.title ?? '',
          start: checked.value.start,
          end: checked.value.end,
          // Fixed-width so text order is creation order.
          sortKey: String((Number.isSafeInteger(last) ? last : existing.length) + 1).padStart(
            6,
            '0',
          ),
          doneAtUtc: null,
        };
        await uow.putMilestone(milestone);
        return ok(milestone);
      },
    );
  }

  async updateMilestone(
    id: EntityId,
    draft: MilestoneDraft,
  ): Promise<Result<Milestone, DomainError>> {
    return this.changeMilestone(id, (old, project) => {
      const checked = validateMilestoneDraft({ title: old.title, ...draft }, project.dates);
      if (!checked.ok) return checked;
      const { shortName, title, start, end } = checked.value;
      return ok({ ...old, shortName, title: title ?? old.title, start, end });
    });
  }

  /** Marks a milestone as reached, or takes that back. Its tasks are left as they are. */
  async setMilestoneDone(id: EntityId, done: boolean): Promise<Result<Milestone, DomainError>> {
    return this.changeMilestone(id, (old) =>
      ok({ ...old, doneAtUtc: done ? (old.doneAtUtc ?? this.deps.clock.nowUtcMs()) : null }),
    );
  }

  private async changeMilestone(
    id: EntityId,
    change: (old: Milestone, project: Project) => Result<Milestone, DomainError>,
  ): Promise<Result<Milestone, DomainError>> {
    return this.deps.storage.runInTransaction(
      async (uow): Promise<Result<Milestone, DomainError>> => {
        const old = await uow.getMilestone(id);
        if (!old || old.deletedAtUtc !== null)
          return err({ kind: 'not_found', entity: 'milestone', id });
        const project = await liveProject(uow, old.projectId);
        if (!project.ok) return project;
        const changed = change(old, project.value);
        if (!changed.ok) return changed;
        const next = { ...changed.value, updatedAtUtc: uow.nowUtcMs, hlc: await uow.nextHlc() };
        await uow.putMilestone(next);
        return ok(next);
      },
    );
  }

  /** Adds a link to a project, or with `id` changes that link. */
  async saveLink(
    projectId: EntityId,
    draft: LinkDraft,
    id?: EntityId,
  ): Promise<Result<ProjectLink, DomainError>> {
    const checked = validateLinkDraft(draft);
    if (!checked.ok) return checked;
    return this.deps.storage.runInTransaction(
      async (uow): Promise<Result<ProjectLink, DomainError>> => {
        const project = await liveProject(uow, projectId);
        if (!project.ok) return project;
        const old = id === undefined ? null : await uow.getLink(id);
        if (id !== undefined && (old?.projectId !== projectId || old.deletedAtUtc !== null))
          return err({ kind: 'not_found', entity: 'link', id });
        const hlc = await uow.nextHlc();
        const link: ProjectLink = {
          ...(old ?? {
            ...newSyncMeta(uow.nowUtcMs, hlc),
            id: this.deps.ids.newId(),
            projectId,
            sortKey: sortAt(uow.nowUtcMs),
          }),
          ...checked.value,
          updatedAtUtc: uow.nowUtcMs,
          hlc,
        };
        await uow.putLink(link);
        return ok(link);
      },
    );
  }

  /** Moves something and everything in it to the Trash. Tasks go through `TaskService`. */
  async remove(root: Exclude<TreeRoot, { type: 'task' }>): Promise<Result<null, DomainError>> {
    return this.deps.storage.runInTransaction(async (uow): Promise<Result<null, DomainError>> => {
      const found = await find(uow, root);
      if (!found || found.deletedAtUtc !== null)
        return err({ kind: 'not_found', entity: nameOf(root), id: root.id });
      await uow.softDeleteTree(root);
      return ok(null);
    });
  }

  /** Brings it back with everything that went with it. */
  async restore(root: TreeRoot): Promise<Result<null, DomainError>> {
    return this.deps.storage.runInTransaction(async (uow): Promise<Result<null, DomainError>> => {
      const found = await find(uow, root);
      if (!found) return err({ kind: 'not_found', entity: nameOf(root), id: root.id });
      const blocked = await inTrash(uow, found);
      if (blocked) return err(validation('parent', `restore the ${blocked} it belongs to first`));
      await uow.restoreTree(root);
      return ok(null);
    });
  }
}

async function liveProject(uow: UnitOfWork, id: EntityId): Promise<Result<Project, DomainError>> {
  const p = await uow.getProject(id);
  return p?.deletedAtUtc === null ? ok(p) : err({ kind: 'not_found', entity: 'project', id });
}

async function outside(
  uow: UnitOfWork,
  id: EntityId,
  dates: ProjectDates,
): Promise<RangeConflict[]> {
  const out: RangeConflict[] = [];
  for (const m of await uow.listMilestones(id))
    if (!validateMilestoneDraft(m, dates).ok)
      out.push({
        entityId: m.id,
        reason: `The milestone “${m.shortName}” is outside those dates.`,
      });
  for (const t of await uow.listProjectTasks(id))
    if (!fitScheduleToProject(t.schedule, dates).ok)
      out.push({ entityId: t.id, reason: `“${t.title}” is outside those dates.` });
  return out;
}

interface Found {
  readonly deletedAtUtc: number | null;
  readonly projectId?: EntityId | null;
  /** The log an inline picture is in, or the diary of a page. */
  readonly noteId?: EntityId | null;
}

async function find(uow: UnitOfWork, root: TreeRoot): Promise<Found | null> {
  switch (root.type) {
    case 'task':
      return uow.getTask(root.id);
    case 'project':
      return uow.getProject(root.id);
    case 'milestone':
      return uow.getMilestone(root.id);
    case 'link':
      return uow.getLink(root.id);
    case 'attachment':
      return uow.getAttachment(root.id);
    case 'note': {
      const n = await uow.getNote(root.id);
      return n && { deletedAtUtc: n.deletedAtUtc, projectId: n.projectId, noteId: n.bookId };
    }
  }
}

const nameOf = (root: TreeRoot): string => (root.type === 'attachment' ? 'file' : root.type);

/** The parent that is itself deleted: a row restored under it would be nowhere to be seen. */
async function inTrash(uow: UnitOfWork, f: Found): Promise<string | null> {
  if (f.projectId && (await uow.getProject(f.projectId))?.deletedAtUtc !== null) return 'project';
  if (f.noteId && (await uow.getNote(f.noteId))?.deletedAtUtc !== null) return 'diary';
  return null;
}

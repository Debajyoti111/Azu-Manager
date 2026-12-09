import type {
  CivilDate,
  DomainError,
  EntityId,
  HabitView,
  NewTask,
  Project,
  ProjectDraft,
  ProjectView,
  QuickAddContext,
  Result,
  StatsView,
  Subtask,
  Task,
  TaskEdit,
  TodayView,
} from '@azu/core';

export interface TodayData {
  readonly view: TodayView;
  readonly stats: StatsView;
  readonly inboxCount: number;
}

export interface TaskDetail {
  readonly task: Task;
  readonly subtasks: readonly Subtask[];
  /** Today's state for a habit, so the editor can offer Skip. */
  readonly todayState: 'done' | 'skipped' | null;
}

/**
 * Everything the screens need, injected by the app (§2: ui never touches Tauri or storage).
 * Queries read; commands are core TaskService workflows, each one transaction.
 */
export interface AzuApi {
  /** The effective today (§6.2, honours dayStartsAt) and the user's date order. */
  quickAddContext(): QuickAddContext;
  today(): Promise<TodayData>;
  habits(): Promise<HabitView[]>;
  projects(): Promise<ProjectView[]>;
  projectTasks(projectId: EntityId): Promise<Task[]>;
  inbox(): Promise<Task[]>;
  stats(): Promise<StatsView>;
  task(id: EntityId): Promise<TaskDetail | null>;

  createTask(input: NewTask): Promise<Result<Task, DomainError>>;
  updateTask(id: EntityId, edit: TaskEdit): Promise<Result<Task, DomainError>>;
  setCompleted(id: EntityId, completed: boolean): Promise<Result<Task, DomainError>>;
  setOccurrence(
    id: EntityId,
    date: CivilDate,
    state: 'done' | 'skipped' | null,
  ): Promise<Result<null, DomainError>>;
  deleteTask(id: EntityId): Promise<Result<null, DomainError>>;
  restoreTask(id: EntityId): Promise<Result<null, DomainError>>;
  addSubtask(taskId: EntityId, text: string): Promise<Result<Subtask, DomainError>>;
  setSubtaskDone(
    taskId: EntityId,
    subtaskId: EntityId,
    done: boolean,
  ): Promise<Result<null, DomainError>>;
  createProject(draft: ProjectDraft): Promise<Result<Project, DomainError>>;
}

export function errorText(e: DomainError): string {
  switch (e.kind) {
    case 'validation':
      return e.message;
    case 'not_found':
      return `That ${e.entity} no longer exists.`;
    case 'range_conflict':
      return e.conflicts.map((c) => c.reason).join(' ');
  }
}

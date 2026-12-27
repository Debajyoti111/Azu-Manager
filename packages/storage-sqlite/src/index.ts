export type { Row, SqlRunner, SqlValue, SqliteExecutor } from './driver.js';
export {
  normalizeSql,
  parseMigrationFileName,
  runMigrations,
  type Migration,
  type MigrationOutcome,
  type MigrationTarget,
} from './migrate.js';
export { SqliteStore, ensureDeviceState } from './repositories/sqlite-store.js';
export { EARLIEST_FIRST_USE, keepFirstUse } from './repositories/first-use.js';
export { loadToday, TODAY_SQL } from './repositories/today.js';
export { purgeDeleted, purgeFiles, TRASH_RETENTION_MS } from './repositories/purge.js';
export {
  loadAttachment,
  loadAttachmentChunks,
  loadFileUsage,
  loadHabits,
  loadLogs,
  loadNote,
  loadPages,
  loadProjectPage,
  loadInbox,
  loadProjects,
  loadProjectTasks,
  loadStats,
  loadTaskDetail,
  loadTesterFacts,
  loadTrash,
  loadMilestones,
  loadNotes,
  loadXpHistory,
  type DayXp,
  searchTasks,
  hasAnyTask,
  type TaskDetailView,
} from './repositories/views.js';
export {
  applyFiringEvents,
  buildReminderWindow,
  type FiringEvent,
  type WindowOptions,
} from './repositories/reminder-window.js';
export {
  BACKUP_TABLES,
  exportBackup,
  InvalidBackupError,
  readBackup,
  restoreBackup,
  type RestoreReport,
} from './backup.js';
export {
  allChanges,
  CHUNK,
  chunkChange,
  missingChunkIds,
  storeChunks,
  syncCounts,
  dataSummary,
  hasContent,
  applyRemoteChanges,
  markSent,
  NOT_FIRST_USE,
  pendingChanges,
  syncOnce,
  type SyncChange,
  type SyncTransport,
} from './sync.js';
export {
  adoptCloudStore,
  applyCloudBatches,
  changelogTop,
  cloudBatchCount,
  cloudBatchSent,
  cloudCursors,
  cloudDeviceId,
  cloudPayload,
  cloudPendingCount,
  cloudSnapshot,
  nextCloudBatch,
  parseCloudPayload,
  requestCloudFullUpload,
  stageCloudOutbox,
  startCloudSync,
  type CloudBatch,
  type CloudMoved,
  type CloudSnapshot,
  type CloudStart,
} from './cloud.js';

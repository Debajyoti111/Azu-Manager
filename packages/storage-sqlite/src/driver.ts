/** A value SQLite can bind or return. Booleans are stored as 0/1 by the repositories. */
export type SqlValue = null | number | string | Uint8Array;
export type Row = Readonly<Record<string, SqlValue>>;

export interface SqlRunner {
  query(sql: string, params?: readonly SqlValue[]): Promise<Row[]>;
  exec(sql: string, params?: readonly SqlValue[]): Promise<{ changes: number }>;
}

/**
 * The only way storage reaches SQLite. Bound by the Tauri IPC adapter on Android/Windows
 * (one statement per call, transactions owned by Rust, DESIGN.md §10.2) and by node:sqlite
 * in integration tests. Reads outside a transaction see only committed data.
 */
export interface SqliteExecutor extends SqlRunner {
  transaction<T>(fn: (tx: SqlRunner) => Promise<T>): Promise<T>;
}

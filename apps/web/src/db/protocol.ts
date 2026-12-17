import type { Row, SqlValue } from '@azu/storage-sqlite';

/** One migration file as the page sends it: LF-normalised SQL and its SHA-256. */
export interface MigrationFile {
  readonly file: string;
  readonly sql: string;
  readonly sha256: string;
}

/** Messages between the page and the database worker. Only SQL text and values cross. */
export type DbRequest =
  | {
      readonly id: number;
      readonly kind: 'open';
      /** The account's OPFS file, e.g. "/azu.sqlite"; only the page's account list names it. */
      readonly file: string;
      readonly migrations: readonly MigrationFile[];
      readonly nowUtc: number;
      /** Files of deleted accounts, removed before `file` opens. */
      readonly drop?: readonly string[];
    }
  | {
      readonly id: number;
      readonly kind: 'query' | 'exec';
      readonly sql: string;
      readonly params: readonly SqlValue[];
    }
  | {
      readonly id: number;
      readonly kind: 'export';
      readonly appVersion: string;
      readonly nowUtc: number;
    }
  | {
      readonly id: number;
      readonly kind: 'restore';
      readonly bytes: Uint8Array;
      readonly nowUtc: number;
    };

export type DbResponse =
  | {
      readonly id: number;
      readonly ok: true;
      readonly rows?: Row[];
      readonly changes?: number;
      /** An exported `.azubackup`. */
      readonly bytes?: Uint8Array;
      /** Rows restored per table. */
      readonly restored?: Readonly<Record<string, number>>;
    }
  | {
      readonly id: number;
      readonly ok: false;
      readonly invalidBackup: true;
      readonly message: string;
    }
  | { readonly id: number; readonly ok: false; readonly message: string };

/** What the worker needs from a SQLite binding: sqlite-wasm in the app, node:sqlite in tests. */
export interface Engine {
  all(sql: string, params: readonly SqlValue[]): Row[];
  /** Runs one statement and returns the number of rows it changed. */
  run(sql: string, params: readonly SqlValue[]): number;
  script(sql: string): void;
}

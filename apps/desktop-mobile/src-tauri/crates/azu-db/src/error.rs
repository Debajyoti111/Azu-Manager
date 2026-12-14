use serde::Serialize;

/// Why the database is open read-only (DESIGN.md §5 migration rules).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ReadOnlyReason {
    /// Written by a newer app version: ask the user to update.
    NewerSchema { db_version: i64 },
    /// An applied migration file changed: block writes, offer "Export backup".
    ChecksumMismatch { version: i64 },
    /// A migration failed and was rolled back; the raw snapshot is kept.
    MigrationFailed { version: i64, message: String },
}

#[derive(Debug, thiserror::Error)]
pub enum DbError {
    #[error("the database is read-only: {0:?}")]
    ReadOnly(ReadOnlyReason),
    #[error("only one SQL statement is allowed per call")]
    MultipleStatements,
    #[error("statement not allowed: {0}")]
    Denied(String),
    #[error("timed out waiting for another transaction")]
    Busy,
    #[error("unknown or expired transaction handle")]
    UnknownHandle,
    #[error("invalid parameter: {0}")]
    InvalidParam(String),
    #[error("not a valid Azu backup: {0}")]
    InvalidBackup(String),
    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

impl DbError {
    /// A stable code for the webview; messages are for logs only.
    pub fn code(&self) -> &'static str {
        match self {
            DbError::ReadOnly(_) => "read_only",
            DbError::MultipleStatements => "multiple_statements",
            DbError::Denied(_) => "denied",
            DbError::Busy => "busy",
            DbError::UnknownHandle => "unknown_handle",
            DbError::InvalidParam(_) => "invalid_param",
            DbError::InvalidBackup(_) => "invalid_backup",
            DbError::Sqlite(rusqlite::Error::SqliteFailure(e, _))
                if e.code == rusqlite::ErrorCode::ConstraintViolation =>
            {
                "constraint"
            }
            DbError::Sqlite(rusqlite::Error::SqliteFailure(e, _))
                if e.code == rusqlite::ErrorCode::AuthorizationForStatementDenied =>
            {
                "denied"
            }
            DbError::Sqlite(_) => "sqlite",
            DbError::Io(_) => "io",
        }
    }
}

/// What crosses the IPC boundary on failure.
#[derive(Debug, Serialize)]
pub struct IpcError {
    pub code: &'static str,
    pub message: String,
}

impl From<DbError> for IpcError {
    fn from(e: DbError) -> Self {
        IpcError {
            code: e.code(),
            message: e.to_string(),
        }
    }
}

pub type Result<T> = std::result::Result<T, DbError>;

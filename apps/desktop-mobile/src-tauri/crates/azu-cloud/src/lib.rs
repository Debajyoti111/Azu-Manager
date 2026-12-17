//! Cloud sync for Azu Manager (docs/research/byo-backend.md §2). A backend implements
//! [`CloudStore`], a dumb store of opaque blobs; [`cloud_sync`] does everything else that is
//! the same for every backend: encryption, ordering, verification and retries. Merging stays
//! in the TypeScript storage layer. Nothing here knows about Tauri or a platform.

pub mod cloud_sync;
pub mod crypto;
pub mod drive;
pub mod memory;
pub mod oauth;
mod store;
#[cfg(test)]
mod test_http;

pub use store::{BlobId, Cancel, CloudError, CloudStore, Kind, is_id};

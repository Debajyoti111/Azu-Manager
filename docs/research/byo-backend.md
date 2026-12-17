# Bring-your-own backend (Supabase / Firebase) — research

Status: research note, 17 December 2026. No code was changed. Builds on [`DESIGN.md`](../DESIGN.md) §9.3 and §9.3.1, [`sync-options.md`](sync-options.md), `packages/storage-sqlite/src/sync.ts`, `packages/core/src/sync/merge-engine.ts`, `packages/app-shell/src/lan-sync.ts`, `src-tauri/src/{sync,vault,accounts}.rs` and `crates/azu-sync`.

Question: besides Google Drive, can advanced users plug in **their own** Supabase or Firebase project by pasting its URL/key or config into Settings?

**Short answer.** Yes, both work, with no Azu server. The backend stores only **encrypted change batches**; the existing changelog, HLC and field-level merge stay on the device. Supabase fits best: email one-time code sign-in works in a desktop or Android app with no redirect, the setup is one SQL paste, and the API is plain REST. Firebase works too, but its free plan sends only 5 sign-in-link emails a day, and its link sign-in needs a redirect back into the app. Build the shared "sync backend" port first, then Supabase, then Drive, and Firebase last or never.

---

## 1. Feasibility per backend

### 1.1 What the user pastes

| | Supabase | Firebase |
| :-- | :-- | :-- |
| Paste | Project URL `https://<ref>.supabase.co` + **publishable key** (`sb_publishable_…`) or the legacy `anon` JWT | Web app config: `apiKey`, `projectId` (`authDomain` optional). Accept the JSON object; never `eval` a JS snippet. |
| Where the data lives | Postgres table, reached over PostgREST (`/rest/v1/…`) | Firestore documents, reached over the REST API (`firestore.googleapis.com/v1/projects/<id>/databases/(default)/documents/…`) |
| Sign-in | Supabase Auth: **email OTP code** (`POST /auth/v1/otp`, then `POST /auth/v1/verify` with `type: email`) | Firebase Auth REST (Identity Toolkit): email + password (`accounts:signInWithPassword`), or email link (`accounts:sendOobCode`) |
| Access control | Row Level Security keyed to `auth.uid()` | Security rules keyed to `request.auth.uid` |

Supabase notes ([API keys](https://supabase.com/docs/guides/api/api-keys)): publishable keys (`sb_publishable_…`) replace `anon`; secret keys are `sb_secret_…`. Supabase says it is deprecating the legacy `anon` and `service_role` keys in early 2027. Accept both forms for now; prefer publishable.

### 1.2 Why the public key is safe to paste, and what protects the data

The Supabase publishable/anon key and the Firebase `apiKey` are **identifiers, not secrets**. They ship in every web app that uses these services. They only say which project to talk to. What a request may do is decided by:

- **Supabase:** the publishable key maps to the `anon` Postgres role; after sign-in, requests carry the user's access token (JWT) and run as `authenticated`. **RLS policies** decide which rows each user sees. A table without RLS is open to anyone with the key.
- **Firebase:** **security rules** decide every read and write, using `request.auth.uid`.

So the data is protected by (1) RLS / rules that tie each row to the signed-in user, and (2) **end-to-end encryption** (§2.3), which keeps it private even if (1) is misconfigured.

**Fail closed on the wrong key.** A Supabase **secret** key (`sb_secret_…`, or a legacy JWT whose `role` claim is `service_role`) bypasses RLS. The app must refuse it, say why, and never store it.

### 1.3 Signing in to the user's own project

All auth and HTTP run **in Rust**, not in the webview, like Wi-Fi sync today. The webview gets narrow commands only (`cloud_configure`, `cloud_send_code`, `cloud_verify_code`, `cloud_sync_now`, `cloud_disconnect`). Rust needs an HTTP client (e.g. `reqwest` with `rustls`); the webview CSP does not change.

- **Supabase (recommended path): email OTP code.** The user types an email; Supabase emails a 6-digit code; the user types it into the app. No redirect, no deep link, no browser. Works the same on Windows and Android. The user's project must have the email template show `{{ .Token }}` (the default "magic link" template shows a link); the setup screen says so. Supabase's built-in email sender is meant for testing and has a low hourly limit *(exact number not re-checked)*; a user with more than a few devices should add their own SMTP in the Supabase dashboard.
- **Supabase OAuth (Google, GitHub):** possible later. Needs a redirect: system browser + PKCE + loopback on Windows (as planned for Drive); a verified App Link on Android. More work for little gain; skip at first.
- **Firebase:** no built-in email code. Choices:
  - **Email + password** via REST: simple, but the app then handles a password for the user's project. It goes to Rust only and is never stored; only the refresh token is kept.
  - **Email link**: needs the link to open the app (Android App Link / Windows protocol handler). And the free plan allows **5 sign-in-link emails per day** ([Auth limits](https://firebase.google.com/docs/auth/limits)).
  - **Google sign-in**: needs the user's own OAuth client set up; too much for a paste-a-config flow.

**Where the session lives.**

- **Refresh token:** sealed with the existing `Seal` in `src-tauri/src/sync.rs`: **DPAPI on Windows**, **Android Keystore** (AES-GCM key that never leaves the Keystore, via the Kotlin plugin) on Android. Written to a file in the app data dir, like `sync-device.key`. Anything else refuses, as `Seal` already does.
- **Access token:** Rust memory only; refreshed when it expires. Never sent to the webview, never in `localStorage` or SQLite.
- **Supabase refresh tokens rotate** (each is single-use). Save the new sealed token before using the new access token. If the app dies between the two, Supabase's reuse window may still accept the old one; if not, the user signs in again. Say so in the error.
- **Web build:** out of scope at first. A browser would hold the token in worker memory only (no long-lived session), and the CSP `connect-src` would need the user's host. Revisit later.

---

## 2. How it plugs into the existing design

### 2.1 What is already there

- `packages/storage-sqlite/src/sync.ts` already has a transport port and a loop:
  ```ts
  export interface SyncTransport {
    readonly name: string;
    push(changes: readonly SyncChange[]): Promise<void>;
    pull(): Promise<SyncChange[]>;
  }
  export async function syncOnce(db, transport, nowUtc) // push outbox, markSent, pull, applyRemoteChanges
  ```
- `applyRemoteChanges` merges per field by HLC; it is idempotent and order-independent (also `mergeOps` in `core`). A retried or duplicated batch is harmless.
- Wi-Fi sync (`lan-sync.ts`) sends **every** row each time (`allChanges`). That is fine on a LAN but too expensive for a cloud store. Cloud backends use the outbox (`pendingChanges` / `markSent`) plus per-device cursors, as §9.3 already describes.
- `vault.rs` already has XChaCha20-Poly1305 + Argon2id key wrapping (`wrap`/`unwrap`, `KeySlots`).

### 2.2 Proposed port: a dumb encrypted blob store

Every cloud backend (Drive, Supabase, Firebase) implements the same small, **dumb** interface in Rust. It never sees plaintext and never merges.

```rust
/// One encrypted object. `seq` grows per (profile, device); only that device writes it.
struct BlobId { profile_id: String, device_id: String, kind: Kind, seq: u64 }
enum Kind { Ops, Snapshot, Device, KeySlot }

trait CloudStore {
    /// Idempotent: putting the same id twice is not an error, and never overwrites.
    fn put(&self, id: &BlobId, body: &[u8], cancel: &Cancel) -> Result<(), CloudError>;
    /// Blobs of one device's kind with seq > after, oldest first, at most `limit`.
    fn list_after(&self, profile_id: &str, device_id: &str, kind: Kind, after: u64, limit: u32,
                  cancel: &Cancel) -> Result<Vec<(BlobId, Vec<u8>)>, CloudError>;
    fn devices(&self, profile_id: &str, cancel: &Cancel) -> Result<Vec<String>, CloudError>;
    /// Compaction: deletes this device's blobs with seq <= upto.
    fn delete_upto(&self, id: &BlobId, cancel: &Cancel) -> Result<(), CloudError>;
}
```

One `cloud_sync` module above it (shared by all backends):

1. Read the outbox (`pendingChanges`), cut it into batches (≤ 512 KiB plaintext, so the ciphertext fits a Firestore document, max 1 MiB, and Supabase's base64 `body` cap), encrypt each, `put` it as `Ops` with the next local `seq`, then `markSent`. Seq is assigned and stored **before** upload, so a retry re-sends the same id (idempotent).
2. For each other device: `list_after(cursor)`, decrypt, verify, hand to `applyRemoteChanges`, then advance that device's cursor in one local transaction.
3. Snapshots and compaction as in §9.3 (later slice).
4. The "Connecting sync" consent screen (`consentPlan`) runs on first connect, unchanged.

The TypeScript side keeps the merge; Rust owns keys, tokens, HTTP and crypto. The existing `SyncTransport` either becomes a thin wrapper over these Rust commands, or is replaced by one `cloud_sync_once` command that calls back into the storage layer. Either way, the merge code does not change.

**Schema change (flag for the owner):** per-device read cursors and the local `seq` need a small local table (e.g. `cloud_cursors(profile_id, device_id, kind, last_seq)`) — a new migration.

### 2.3 Encryption: yes, the backend stores only opaque blobs

- **Key.** A random 256-bit **profile sync key**, made when cloud sync is first turned on. It cannot reuse the per-profile backup key: `accounts.rs` makes a new backup key per device when a password is set, so two devices of one profile have different backup keys.
- **Getting the key to another device:**
  - over the existing Wi-Fi QR channel (Noise), when both devices are at hand; or
  - from a `KeySlot` blob in the backend: the sync key wrapped (Argon2id + XChaCha20-Poly1305, `vault::wrap`) under the profile's **recovery key**. A new device downloads it and asks for the recovery key. Device passwords are per device, so only the recovery wrap goes to the cloud.
- **Each blob:** XChaCha20-Poly1305, random 24-byte nonce, AAD = `azu-cloud:1|profileId|deviceId|kind|seq`. The AAD stops the server (or a broken RLS policy) from swapping or replaying blobs between devices, kinds or profiles. Decrypt failure = skip and report; never apply.
- **What the provider still sees:** the user's email (auth), profile id, device ids, blob counts, sizes and times. Not task names, notes, dates or anything inside.

**What E2E costs:** no server-side queries or filters on content, no viewing data in the Supabase/Firebase dashboard, no server-side merge, compaction or search, no sharing with other people without a key-sharing design, and a lost recovery key plus all devices lost means the cloud copy is unreadable. For a single-user, local-first app none of these matter.

---

## 3. Setup the developer-user does (copy buttons in Settings)

### 3.1 Supabase SQL (paste into SQL Editor, run once)

```sql
create table if not exists public.azu_blobs (
  user_id    uuid   not null default auth.uid() references auth.users (id) on delete cascade,
  profile_id text   not null check (profile_id ~ '^[0-9a-f]{32}$'),
  device_id  text   not null check (length(device_id) between 1 and 64),
  kind       text   not null check (kind in ('ops', 'snapshot', 'device', 'keyslot')),
  seq        bigint not null check (seq >= 0),
  body       text   not null check (length(body) <= 1400000), -- base64 ciphertext
  created_at timestamptz not null default now(),
  primary key (user_id, profile_id, device_id, kind, seq)
);

alter table public.azu_blobs enable row level security;
revoke all on public.azu_blobs from anon;

-- Blobs are immutable: read, add and delete your own; no update.
create policy azu_select on public.azu_blobs for select to authenticated
  using ((select auth.uid()) = user_id);
create policy azu_insert on public.azu_blobs for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy azu_delete on public.azu_blobs for delete to authenticated
  using ((select auth.uid()) = user_id);
```

The primary key already serves `list_after` (`user_id, profile_id, device_id, kind, seq > n order by seq`). Upload is `POST /rest/v1/azu_blobs` with header `Prefer: resolution=ignore-duplicates`, so a retried batch is a no-op. Check the exact `profile_id` format against the registry before shipping (the regex assumes 128 bits as 32 hex chars).

### 3.2 Firestore rules (paste into Firestore → Rules)

Path: `users/{uid}/profiles/{pid}/devices/{did}/{kind}/{seq}`, with `seq` zero-padded to 20 digits. Listing by document name (`orderBy __name__`, `startAfter`) needs no composite index.

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{uid}/profiles/{pid}/devices/{did}/{kind}/{seq} {
      allow read, delete: if request.auth != null && request.auth.uid == uid;
      allow create: if request.auth != null && request.auth.uid == uid
        && kind in ['ops', 'snapshot', 'device', 'keyslot']
        && request.resource.data.keys().hasOnly(['body'])
        && request.resource.data.body is bytes
        && request.resource.data.body.size() <= 900000;
      allow update: if false;
    }
    match /{document=**} {
      allow read, write: if false;
    }
  }
}
```

`create` on an existing document is refused (update is denied), so a retry gets an "already exists"/permission error; the client then reads the document and treats an identical body as success. The device list is the `devices` subcollection (use `listCollectionIds` or one `device` blob per device).

---

## 4. Security and resilience (AGENTS.md)

**Validate the pasted config at the edge (Rust), fail closed:**

- Supabase URL: parse as a URL; `https` only; no user info, query, fragment, or path other than `/`. Default allow-list: host matches `^[a-z0-9]{20}\.supabase\.co$`. Any other host (custom domain, self-hosted) only behind an "Advanced: custom host" switch with a warning; still `https`, and refuse IP literals, `localhost` and private ranges.
- Supabase key: `sb_publishable_` prefix, or a JWT whose payload `role` is `anon` and whose `ref` matches the URL's project ref. Refuse `sb_secret_…` and `service_role` outright.
- Firebase: parse JSON only (never evaluate JS). `apiKey` matches `^AIza[0-9A-Za-z_-]{35}$`; `projectId` matches `^[a-z][a-z0-9-]{4,28}[a-z0-9]$`. All requests go to fixed Google hosts (`identitytoolkit.googleapis.com`, `securetoken.googleapis.com`, `firestore.googleapis.com`); no URL from the paste is ever fetched.
- **Self-test after sign-in.** Write a test blob, read it back, then try to read it **without** the user token (publishable key only). If the anonymous read returns the row, RLS/rules are wrong: delete the blob, refuse to turn sync on, and show the fix. Run the same check on each "Sync now" every N days.
- Every response body is untrusted: size caps per blob, base64/JSON shape checks, AEAD check before anything reaches `applyRemoteChanges` (which already validates rows).

**Bound everything.** Connect timeout 5 s, request timeout 15 s, up to 5 retries with exponential backoff and jitter, honour `429` and `Retry-After`; cancellation on app background or disconnect. Sync on app open, 30 s after the last change, and on "Sync now" (as §9.3).

**Offline and partial failure.** The outbox already is the offline queue. A batch is marked sent only after the server confirms it; ids are fixed before upload, so retries are idempotent. Cursors move only after a batch is applied in one transaction. A cut-off pull applies nothing it has not fully received and verified.

**Risks:**

- **Misconfigured RLS / rules** leak rows: mitigated by E2E encryption (they leak only ciphertext and metadata) and by the anonymous-read self-test.
- **Key rotation:** a Supabase legacy `anon` key stops working when the user disables it (or when Supabase removes legacy keys, early 2027). Requests then fail with 401; the app pauses sync and asks for the new key. Nothing local is lost.
- **Project deleted or paused:** Supabase free projects pause after **1 week of inactivity**; a deleted project loses the cloud copy. Local data is the source of truth, so sync just pauses with a clear message ("Your Supabase project is paused — resume it in the dashboard"). After the project is reset or replaced, the "Connecting sync" screen treats it as an empty store and offers "Upload N items".
- **User signs in to a different account / project:** blobs are bound by AAD to `profileId`; a wrong project shows as empty, never mixes profiles.
- **Shared project:** if the developer-user invites others to the same project, RLS still isolates by `uid`, and encryption keeps content private.
- **Supply chain:** use plain REST from Rust (`reqwest`), not the Supabase/Firebase JS SDKs in the webview; fewer dependencies and no token in JS.

---

## 5. Free tiers and costs (checked 17 December 2026)

### Supabase — [pricing](https://supabase.com/pricing), [billing](https://supabase.com/docs/guides/platform/billing-on-supabase)

| Free plan | |
| :-- | :-- |
| Active projects | 2 (paused projects do not count) |
| Database | 500 MB per project |
| Egress | 5 GB (+ 5 GB cached) |
| Auth | 50,000 monthly active users |
| File storage | 1 GB (50 MB max file) — not needed here |
| Realtime | 200 concurrent peak connections, 2 million messages/month |
| Inactivity | **Paused after 1 week of inactivity** (paid plans are not paused) |
| Pro | from **$25/month** per organisation, includes $10 compute credit; extra projects from $10/month |

Not confirmed on the pages read: the built-in email sender's hourly limit, and what exactly counts as "activity" for the pause rule.

### Firebase — [pricing](https://firebase.google.com/pricing), [Firestore quotas](https://firebase.google.com/docs/firestore/quotas), [Auth limits](https://firebase.google.com/docs/auth/limits), [Storage change FAQ](https://firebase.google.com/docs/storage/faqs-storage-changes-announced-sept-2024)

| Spark (no-cost) | |
| :-- | :-- |
| Firestore stored data | 1 GiB (one free database per project) |
| Reads / writes / deletes | 50,000 / 20,000 / 20,000 per day (reset around midnight Pacific) |
| Egress | 10 GiB/month |
| Max document | 1 MiB |
| Auth | 50,000 MAU |
| **Email-link sign-in emails** | **5 per day** on Spark (25,000 on Blaze) |
| Phone/SMS auth | Blaze only |
| Cloud Storage | Requires Blaze since 3 February 2026 — not needed here (Firestore holds the blobs) |

Not confirmed: Firestore per-document write-rate guidance (on a best-practices page not read). Not a concern at one write per sync per device.

**Rough fit:** one user with a few devices writes maybe tens of blobs a day, each well under 1 MB. Both free tiers are far more than enough. The real limits are Supabase's 1-week pause and Firebase's 5 sign-in emails a day.

---

## 6. Recommendation

**Order:**

1. **Port + encryption (shared, needed by Drive too).** Rust `CloudStore` trait, blob format and AAD, profile sync key + recovery-key slot, cursors migration, outbox batching, an in-memory fake store with tests (idempotent put, retries, partial pulls, wrong-AAD rejection). *Size: medium.*
2. **Supabase adapter.** Config paste + validation, email OTP sign-in, sealed refresh token, REST calls, anonymous-read self-test, Settings screen with the SQL copy button, pause/401 messages. *Size: medium.* Why first: no Google Cloud console or OAuth verification on our side, simplest sign-in, and it proves the port end to end.
3. **Drive adapter** (the normal choice for most users) on the same port: OAuth (`AuthorizationClient` on Android, PKCE loopback on Windows), `appDataFolder` files named from `BlobId`. *Size: medium–large*, mostly OAuth and Google console work.
4. **Snapshots and compaction**, shared by all backends. *Size: small–medium.*
5. **Firebase adapter**, only if users ask. *Size: small–medium* after the port, but sign-in is weaker (password or 5 emails/day).

Wi-Fi sync stays as is; it can later carry the profile sync key so a second device does not need the recovery key.

## Open decisions for the owner

1. Build order: Supabase before Drive (recommended, smaller), or Drive first because it is the default for most users?
2. Firebase: drop it, or keep it as a later option with email + password sign-in?
3. Cloud sync key: new per-profile sync key wrapped by the recovery key (recommended), or change import so all devices share one backup key?
4. Allow custom Supabase hosts / self-hosted Supabase behind an "Advanced" switch, or `*.supabase.co` only?
5. Accept the new local migration for cloud cursors and sequence numbers.
6. Web build: no BYO backend at first (recommended), or plan a browser path with in-memory tokens?

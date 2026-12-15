# Sync and account verification options — research

Status: research note, 15 December 2026. Builds on [`DESIGN.md`](../DESIGN.md) §9.3 (Drive sync), §10 (security) and Appendix E. No code was changed.

Owner's question: after onboarding, a profile can be linked to a verified email (or Google sign-in) or a phone number; then a **Sync** button lets the user pick other devices that hold the same profile and sync data to them. Can this work **without a paid backend or paid online storage**, and how can verification be secure?

Short answer:

- **Verification without any backend:** only **Google sign-in** works. Sending an email code or an SMS needs a server that holds a sending secret; a client-only app cannot do it securely.
- **Sync without paid storage:** yes. Use the **user's own Google Drive `appDataFolder`** (already planned), end-to-end encrypted. Add **direct LAN sync** later as a no-internet option.
- **"Pick the other device" is a device-pairing problem, not an email problem.** Security comes from device keys and end-to-end encryption, not from a verified address.

Source checks: links below are the official pages to re-check before building. Prices and quotas change; figures marked *(re-check)* were not re-fetched for this note.

---

## 1. Can email or phone be verified securely with no backend?

To verify an address you must send it a secret and check the reply. Whoever sends the secret must hold a credential (an SMTP/API key, an SMS provider key). A key shipped inside a Windows `.exe`, an APK or a web bundle can be extracted, so an attacker could send mail or SMS on your account (cost, spam, account ban). The code must also be checked somewhere the user cannot edit; on the user's own device they can simply skip the check. So **email codes and SMS need a server**, either yours or a hosted service (Firebase, Supabase, Auth0, etc.).

The one exception is **an identity provider that already verified the address**: Google.

### Comparison

| Option | Own server? | Cost | Security | Notes |
| :-- | :-- | :-- | :-- | :-- |
| **Google sign-in only** | No | Free | Strong: Google verifies the account; ID token carries `email` and `email_verified` | Same sign-in already needed for Drive sync. Users without Google (some iPhone/desktop users) cannot link. |
| **Email magic code / link (own sender)** | Yes (small function + email API) | Free tiers exist (e.g. a few thousand mails/month) *(re-check)* | Good if codes are short-lived, single-use, rate-limited | Needs a server, a domain with SPF/DKIM, abuse limits. |
| **Firebase Auth email link** | Hosted (Firebase) | Free on Spark plan *(re-check daily email cap)* | Good | Adds a Google Cloud project, Firebase SDK, and a third party holding user emails. |
| **Phone / SMS (any provider)** | Hosted or own | **Paid per SMS** (roughly US$0.01 to over US$0.30 depending on country) *(re-check)* | Weakest: SIM swap, SMS interception; **SMS pumping fraud** can run up large bills | Firebase phone auth now needs the paid **Blaze** plan; Identity Platform charges per SMS. Not suitable for a free closed beta. |

### How Google sign-in verifies with no server

- **Android:** Credential Manager with "Sign in with Google" returns a Google **ID token** (a signed JWT). The existing plan already uses `AuthorizationClient` for the `drive.appdata` scope; the two can run in one flow.
- **Windows:** system browser + PKCE + loopback redirect (already in §9.3) with scopes `openid email drive.appdata`; the token response includes the ID token.
- **Web:** Google Identity Services (GIS) "Sign in with Google" gives an ID token; the token model gives the Drive access token.

What "verified" means here: the app checks the ID token's signature against Google's public keys (JWKS), `aud` = our client id, `iss` = `accounts.google.com`, `exp`, and `email_verified = true`. **This proves the email to this device only.** No server trusts it, and none needs to: the claim is used only to show "Linked to name@gmail.com" and to make sure all devices of a profile use the **same Google account** (compare the stable `sub` claim, not the email).

Important: an email or phone number adds **no security to sync by itself**. Anyone who knows your email cannot read your data, because the data is end-to-end encrypted with keys that never leave your devices (§3). The link is a convenience label and a way to find the same Drive folder.

Docs:
- Google Identity — verify ID token: https://developers.google.com/identity/gsi/web/guides/verify-google-id-token
- Android Credential Manager, Sign in with Google: https://developer.android.com/identity/sign-in/credential-manager-siwg
- Android AuthorizationClient (Drive scopes): https://developer.android.com/identity/authorization
- OAuth for desktop/installed apps (loopback, PKCE): https://developers.google.com/identity/protocols/oauth2/native-app
- Drive `appDataFolder`: https://developers.google.com/drive/api/guides/appdata
- Firebase pricing: https://firebase.google.com/pricing ; phone auth: https://firebase.google.com/docs/auth/android/phone-auth
- Identity Platform pricing (SMS): https://cloud.google.com/identity-platform/pricing

---

## 2. Can sync work without paid online storage?

| | (a) User's Google Drive `appDataFolder` | (b) LAN device-to-device | (c) WebRTC P2P | (d) Firebase / Supabase free tier |
| :-- | :-- | :-- | :-- | :-- |
| Server of ours | **None** | **None** | A signaling server (free tier possible); TURN relay for some networks | Their hosted backend |
| Cost | Free (uses user's 15 GB Google quota; hidden folder) | Free | Signaling free; **TURN costs bandwidth** if self-hosted or paid | Free until limits; then paid. Firestore Spark ~1 GiB, 50k reads / 20k writes per day *(re-check)*; Cloud Storage for Firebase now needs Blaze for new buckets *(re-check)*; Supabase free pauses idle projects after ~1 week *(re-check)* |
| Devices online at same time? | **No** (store-and-forward) | Yes, and same network | Yes | No |
| Works offline | Queues locally, syncs when online | Works with **no internet**, only Wi-Fi | Needs internet for signaling | Queues locally |
| Security | E2EE (planned); Google sees only ciphertext and file sizes/times | Mutual auth with paired device keys; traffic encrypted (Noise / TLS with pinned keys) | DTLS between peers; signaling must not be trusted, so pin device keys | E2EE possible but we must build it; provider holds metadata + account |
| Web build | Yes (GIS token model) | **No** (browser cannot open raw sockets or do mDNS) | Yes | Yes |
| "Pick the other instance" | Each device writes `devices/<deviceId>.json.enc`; Sync screen lists them | mDNS lists nearby devices advertising this profile | Pairing code / QR chooses the peer | Device list in a table |
| Effort | Medium (protocol already designed in §9.3) | Medium–high (Rust networking + Android `NsdManager` + multicast lock) | High (NAT edge cases, TURN, signaling) | Medium, but adds vendor lock-in and an account system |
| Fits "local-first, no Azu server" (§1) | **Yes** | **Yes** | Partly | No |

### Notes per option

**(a) Drive appDataFolder.** Already the plan. Scope `drive.appdata` is non-sensitive for verification purposes, so no paid security assessment; the OAuth consent screen still needs Google verification before public launch, but a closed beta can run as an unverified app in **Testing** mode with up to **100 test users** listed in the console (refresh tokens for test-mode apps expire after 7 days, which matters for Windows) *(re-check)*. Add one file type to §9.3: `devices/<deviceId>.json.enc` (name, platform, public key, last seen) so the Sync screen can list devices.

**(b) LAN.** Tauri has no official mDNS plugin. Rust side: crates such as `mdns-sd` for discovery and a TCP listener; Android side: `NsdManager` in the Kotlin plugin plus `WifiManager.MulticastLock`, and the `CHANGE_WIFI_MULTICAST_STATE` permission. Windows Firewall will prompt on first listen. Some Wi-Fi networks (guest, corporate, client isolation) block device-to-device traffic, so offer a manual "enter IP + code" fallback. The same op files from §9.3 can be exchanged directly: LAN sync is just a second transport for the same `MergeEngine`.
- Tauri plugins list: https://v2.tauri.app/plugin/
- Android NSD: https://developer.android.com/develop/connectivity/wifi/use-nsd

**(c) WebRTC.** Free public STUN servers work for most home networks; roughly 10–20% of connections (mobile carrier NAT, corporate networks) need a TURN relay, which is the cost. Signaling can be a free serverless function, or even manual (scan a QR on each device). Both devices must be open at once, which is poor for a phone + PC habit app. Not recommended for beta.

**(d) Firebase / Supabase.** Contradicts the design's "no Azu server" principle, adds a privacy policy burden (we would hold accounts and metadata), and the free tiers have pause rules or quota cliffs. Only worth it if the owner later wants features that need a server (sharing between different people, web-only users without Google).

---

## 3. Device discovery and "select other instances", securely

Goal: no server, Google included, can read data or inject a fake device.

1. **Device key.** Each device creates an X25519 (key agreement) + Ed25519 (signing) key pair on first sync setup. Private keys stay in platform storage: Android Keystore-wrapped, Windows DPAPI/Credential Manager (§10 rules), browser non-extractable WebCrypto key in IndexedDB.
2. **Profile data key (PDK).** One random 256-bit key per profile encrypts all sync files (XChaCha20-Poly1305 or AES-256-GCM). This replaces "data key wrapped by passphrase" in §9.3 as the main path; the passphrase/recovery key stays as a backup way in.
3. **Pairing (adding a device).** On the existing device: Sync → "Add device" shows a **QR code** (or 6-word code) holding a one-time pairing secret + the existing device's public key fingerprint. The new device scans it, both run an authenticated key exchange (e.g. Noise `XXpsk` or a PAKE such as SPAKE2/CPace keyed by the code), and the existing device sends the PDK encrypted to the new device's key. Transport for this one message: over LAN directly, or as a short-lived encrypted file in Drive `pairing/<id>.enc` that is deleted after use. **No email, phone or server is involved in trust.**
4. **Device list.** Each paired device signs and writes its own `devices/<deviceId>.json.enc`. Devices ignore op files from device ids that are not in a signed list. The Sync screen shows that list ("Pixel 8 — last seen 2 h ago", "Home PC — today"), and lets the user **pick which devices to sync with now** (LAN) or simply syncs with all (Drive).
5. **Remove a device.** Delete its entry, rotate the PDK, re-encrypt the latest snapshot, and distribute the new PDK to remaining devices. Old ciphertext the removed device already had stays readable by it; say so in the UI.
6. **Recovery.** If every device is lost, the printable recovery key (already in §9.3) unwraps the PDK. Without it, the Drive copy is unreadable by design.
7. **Linking the same profile.** Profiles on different devices match by a random `profileId` carried in the pairing, not by email. The Google `sub` check only prevents syncing into the wrong Drive account by mistake.

Note: account passwords on each device (Argon2id, local) stay local and are **not** synced; they lock the profile on that device only.

---

## 4. Recommendation for the closed beta

| Phase | What | Server | Cost |
| :-- | :-- | :-- | :-- |
| **Beta 0 (now)** | No linking, no sync. Encrypted `.azubackup` export/import moves data between devices by hand. | None | Free |
| **Beta 1** | "Link Google account" (optional) after onboarding: Google sign-in + `drive.appdata` in one consent. Show "Linked to …". Drive sync per §9.3 with device keys, QR pairing, device list, recovery key. OAuth app in Testing mode, testers added as test users. | None | Free |
| **Beta 2** | LAN sync on Windows + Android as a second transport for the same op files (offline, no Google needed after pairing). | None | Free |
| **Later, only if needed** | Non-Google email (magic code) via a small serverless function, or Firebase Auth email link. **Skip SMS.** Consider passkeys if a server ever exists. | Small hosted function | Free tier, then low |

Why this order: Google sign-in gives a verified email for free *and* the storage, with no server, and fits the existing design. LAN sync is the only way to sync with no internet and no Google account, but needs more platform work. SMS adds cost, fraud risk and weak security for no gain.

Before Beta 1, update `DESIGN.md` §9.3: add `openid email` scopes, device keys + PDK, `devices/` and `pairing/` files, and the remove-device flow; keep the "Connecting sync" consent screen unchanged.

---

## Plain-English summary

You cannot safely check an email code or a text message without some server, because sending them needs a secret key that would leak from the app. Google sign-in is the exception: Google already checked the address, and the app can confirm that by itself for free. Sync does not need paid storage: each user's own Google Drive keeps a hidden, encrypted copy that only their devices can read. Devices trust each other by scanning a QR code once, not by email. Later, phones and PCs on the same Wi-Fi can sync directly with no internet.

## Owner decisions (15 December 2026)

Final for the closed beta; replaces earlier answers in this conversation.

- **No Google, no email, no phone** for the beta. No SMS ever.
- **Sync = QR + Wi-Fi only** (option (b)). No Google Drive, no internet. The QR carries the device's LAN address, a one-time code and its public key; the devices connect directly and exchange §9.3 op files through the same `MergeEngine` and "Connecting sync" consent screen.
- Sync and import only for **password-locked profiles**. Each device asks its own profile password before showing or scanning a QR.
- **Same profile** = same `profileId` (random id made at profile creation) and same username. Passwords are per device and never synced, so they are not part of the match.
- **Onboarding option "Import existing profile"** (e.g. made on Android, now on Windows): scan the QR from the device that has the profile; it sends a full snapshot; the new device creates the profile with the same `profileId` and username, and the user **sets a new password**.
- Import when the new device already has the same username with a different `profileId`: refuse with "A similar profile already exists on this device".
- Profile on both devices: normal sync with the merge rules and consent screen.
- Users must save a **recovery key** before sync turns on. With no cloud copy it unlocks encrypted backups and resets a forgotten profile password; it cannot restore data if every device is lost.
- Web build: no Wi-Fi sync (browsers cannot open direct connections); file backup only.
- **Later:** Google Drive sync as a second transport; Google sign-in (verified email) plus lock required for that only.

## Still open

- None for the beta. (Google OAuth Testing mode vs verification returns with Drive sync.)

## Original questions for the owner

1. Is **Google-only** linking acceptable for the beta (users without a Google account cannot sync, only back up by file)?
2. Drop **phone/SMS** verification? (Recommended: yes.)
3. Make sync pairing **QR code** based (recommended) or a typed code, or both?
4. Build **LAN sync** in Beta 2, or wait for tester demand?
5. Is the **recovery key** mandatory to write down before sync turns on, given lost keys mean lost cloud data?
6. Accept running the Google OAuth app in **Testing mode** (100 named testers, 7-day refresh token expiry on Windows) for the closed beta, or start Google's app verification now?

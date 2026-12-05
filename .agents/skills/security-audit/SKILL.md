---
name: security-audit
description: Use when reviewing or implementing auth, access control, APIs, local storage, IPC bridges, file I/O, or performing a pre-release security audit across Web, Android, and Windows.
---

# Cross-Platform Security Audit (OWASP 2025 + Mobile)

Inspect the target code and report concrete vulnerabilities with file/line references and exact fixes:

## 1. Access Control, Auth & SSRF
- **Broken Access Control (IDOR/BOLA):** Every endpoint/query verifies both authentication AND resource ownership server-side (deny by default).
- **SSRF:** Any server-side URL fetch validates against an explicit allow-list and blocks private/loopback IP ranges.
- **Auth & Sessions:** Short-lived tokens, strict JWT signature/audience/issuer validation, rate-limited auth endpoints, and proven password hashing (Argon2id/scrypt).

## 2. Injection & Data Integrity
- **SQL/NoSQL/Command Injection:** Strictly parameterized queries; no string concatenation in DB queries or shell invocations.
- **Path Traversal:** Canonicalize/resolve all user-influenced file paths and verify they stay inside the intended base directory.
- **Deserialization & Updates:** Never deserialize untrusted binary/object payloads; verify cryptographic signatures on app updates and downloaded assets.

## 3. Web-Specific
- **XSS:** No unsanitized `innerHTML`, `dangerouslySetInnerHTML`, or `javascript:` URLs; enforce strict Content-Security-Policy (CSP).
- **CSRF & Cookies:** Session cookies use `HttpOnly`, `Secure`, and `SameSite=Lax/Strict`; state-changing endpoints enforce CSRF protection and strict CORS allow-lists (no `*` with credentials).

## 4. Android-Specific
- **Storage & Secrets:** Sensitive data/tokens stored via Android Keystore / EncryptedSharedPreferences—never plaintext or external storage.
- **Components & Deep Links:** `android:exported="false"` unless strictly required; validate all incoming Intent extras and deep-link parameters.
- **Network & WebViews:** Enforce HTTPS (`usesCleartextTraffic="false"`), disable unnecessary WebView JS/file access (`setAllowFileAccess(false)`).

## 5. Windows / Desktop-Specific
- **IPC / Preload Bridge:** Strict context isolation, sandbox enabled, and narrow allow-listed IPC channels with schema validation on the native side.
- **Process Execution:** Avoid `shell: true` when spawning child processes; pass argument arrays instead of interpolated command strings.

## 6. Supply Chain, Errors & Logging
- **Dependencies:** Flag unpinned, deprecated, or suspicious packages; verify lockfile integrity.
- **Fail Closed & Error Leaks:** Catch exceptions cleanly without leaving partial state or bypassing checks; return generic errors to clients and keep stack traces in server logs only.
- **No Secret Leakage:** Ensure logs, telemetry, crash reports, and client bundles never contain API keys, tokens, passwords, or raw PII.

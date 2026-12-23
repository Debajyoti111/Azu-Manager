import type { CloudProject } from '../api.js';

/**
 * Early, friendly checks of what a person pastes. The native side checks again and is the one
 * that decides.
 */
export interface ProjectDraft {
  readonly provider: 'supabase' | 'firebase';
  readonly url: string;
  readonly key: string;
  readonly apiKey: string;
  readonly projectId: string;
}

export const SECRET_KEY_WARNING =
  'That is a secret key. Do not put it in any app: it opens your whole project. Paste the publishable key instead. If it left your own computer, rotate it in Supabase.';

/** A Supabase key that must never be held by an app. */
export function isSecretKey(key: string): boolean {
  const k = key.trim();
  if (k.startsWith('sb_secret_')) return true;
  const claims = k.split('.')[1];
  if (!claims) return false;
  try {
    const json = atob(claims.replace(/-/g, '+').replace(/_/g, '/'));
    return (JSON.parse(json) as { role?: unknown }).role === 'service_role';
  } catch {
    return false;
  }
}

/** The project, or the first thing wrong with what was typed. */
export function readProject(d: ProjectDraft): CloudProject | string {
  if (d.provider === 'supabase') {
    const url = d.url.trim().replace(/\/$/, '');
    const key = d.key.trim();
    if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url))
      return 'The project URL looks like https://abcdefghijklmnopqrst.supabase.co.';
    if (isSecretKey(key)) return SECRET_KEY_WARNING;
    if (!/^sb_publishable_[\w-]{10,200}$/.test(key) && !/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(key))
      return 'The publishable key starts with sb_publishable_.';
    return { provider: 'supabase', url, key };
  }
  const apiKey = d.apiKey.trim();
  const projectId = d.projectId.trim();
  if (!/^AIza[\w-]{35}$/.test(apiKey))
    return 'The API key starts with AIza and is 39 characters long.';
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId))
    return 'The project ID is 6 to 30 lowercase letters, digits and hyphens.';
  return { provider: 'firebase', apiKey, projectId };
}

/** Picks `apiKey` and `projectId` out of a pasted `firebaseConfig` block. */
export function fromFirebaseConfig(text: string): { apiKey?: string; projectId?: string } {
  const value = (name: string) =>
    new RegExp(`["']?${name}["']?\\s*:\\s*["']([^"']{1,100})["']`).exec(text)?.[1];
  const apiKey = value('apiKey');
  const projectId = value('projectId');
  return { ...(apiKey ? { apiKey } : {}), ...(projectId ? { projectId } : {}) };
}

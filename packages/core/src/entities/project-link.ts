import { err, ok, type Result } from '../result.js';
import { validation, type ValidationError } from '../errors.js';
import type { EntityId } from '../value-objects/entity-id.js';
import type { SyncMeta } from './sync-meta.js';

/** A web page kept with a project. */
export interface ProjectLink extends SyncMeta {
  readonly id: EntityId;
  readonly projectId: EntityId;
  readonly title: string;
  readonly url: string;
  readonly sortKey: string;
}

export interface LinkDraft {
  readonly title?: string;
  readonly url: string;
}

const WEB =
  /^(https?):\/\/((?:[\p{L}\p{N}_-]+\.)*[\p{L}\p{N}_-]+|\[[0-9a-f:]+\])(:\d{1,5})?([/?#]\S*)?$/iu;

/**
 * A web address that is safe to open, or null. Only http and https pass, without a user name
 * or password in it; "example.com/x" gets https. Everything that opens a link goes through
 * here, so a link that came from another device cannot start anything but the browser.
 */
export function webUrl(text: string): string | null {
  const t = text.trim();
  // "example.com:8080" is a host with a port, "mailto:x" is another scheme.
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(t) && !/^[^/:]+:\d/.test(t);
  const m = WEB.exec(hasScheme ? t : `https://${t}`);
  if (!m?.[1] || !m[2]) return null;
  const host = m[2].toLowerCase();
  if (!host.includes('.') && !host.startsWith('[') && host !== 'localhost') return null;
  const rest = (m[4] ?? '').replace(/["<>\\^`{|}]/g, (c) => encodeURIComponent(c));
  const url = `${m[1].toLowerCase()}://${host}${m[3] ?? ''}${rest}`;
  return url.length > 2000 ? null : url;
}

/** "docs.google.com" for showing where a link goes. */
export const linkHost = (url: string): string =>
  (/^https?:\/\/([^/?#:]+)/i.exec(url)?.[1] ?? url).replace(/^www\./i, '');

export function validateLinkDraft(
  d: LinkDraft,
): Result<{ readonly title: string; readonly url: string }, ValidationError> {
  const url = webUrl(d.url);
  if (url === null) return err(validation('url', 'enter a web address, like https://example.com'));
  const title = (d.title ?? '').trim() || linkHost(url);
  if (title.length > 200) return err(validation('title', 'title must be at most 200 characters'));
  return ok({ title, url });
}

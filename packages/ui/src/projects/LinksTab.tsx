import { useState, type SyntheticEvent } from 'react';
import { type EntityId, linkHost, type ProjectLink } from '@azu/core';
import { errorText } from '../api.js';
import { Icon } from '../components/Icon.js';
import { Menu } from '../components/Menu.js';
import { useRemove } from '../components/remove.js';
import { Sheet } from '../components/Sheet.js';
import { useToast } from '../components/UndoToast.js';
import { useApp, useData } from '../context.js';
import { useNav } from '../navigation.js';
import { badgeHue } from './FilesTab.js';

export function LinkRow({ link }: { readonly link: ProjectLink }) {
  const { api } = useApp();
  const nav = useNav();
  const toast = useToast();
  const remove = useRemove();
  const host = linkHost(link.url);
  return (
    <li className="azu-thing">
      <button
        type="button"
        className="azu-thing-open"
        onClick={() => {
          void api.openLink(link.url).then((r) => {
            if (!r.ok) toast({ message: r.message });
          });
        }}
      >
        <span className="azu-letter is-initial" style={badgeHue(host)} aria-hidden="true">
          {(link.title || host).slice(0, 1).toUpperCase()}
        </span>
        <span className="azu-thing-text">
          <strong>{link.title || host}</strong>
          <span>
            {host} <Icon name="out" />
          </span>
        </span>
      </button>
      <Menu
        label={`More for ${link.title || host}`}
        items={[
          {
            label: 'Edit',
            icon: 'edit',
            run: () => {
              nav.open({ kind: 'link', projectId: link.projectId, linkId: link.id });
            },
          },
          {
            label: 'Move to Trash',
            icon: 'trash',
            danger: true,
            run: () => void remove('link', link.id, 'Link'),
          },
        ]}
      />
    </li>
  );
}

export function LinksTab({
  projectId,
  links,
}: {
  readonly projectId: EntityId;
  readonly links: readonly ProjectLink[];
}) {
  // A new form after each link that was added.
  const [n, setN] = useState(0);
  return (
    <>
      {links.length > 0 && (
        <ul className="azu-list azu-things">
          {links.map((l) => (
            <LinkRow key={l.id} link={l} />
          ))}
        </ul>
      )}
      <section className="azu-add-link" aria-label="Add a link">
        <h2>Add a link</h2>
        {links.length === 0 && (
          <p className="azu-muted">
            A design folder, a shared document, the store page. It opens in your browser.
          </p>
        )}
        <LinkForm
          key={n}
          projectId={projectId}
          onSaved={() => {
            setN(n + 1);
          }}
        />
      </section>
    </>
  );
}

function LinkForm({
  projectId,
  link = null,
  autoFocus = false,
  onSaved,
}: {
  readonly projectId: EntityId;
  readonly link?: ProjectLink | null;
  readonly autoFocus?: boolean;
  readonly onSaved: () => void;
}) {
  const { api, refresh } = useApp();
  const [url, setUrl] = useState(link?.url ?? '');
  const [title, setTitle] = useState(link?.title ?? '');
  const [error, setError] = useState<string | null>(null);
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    void api.saveLink(projectId, { url, title }, link?.id).then((r) => {
      if (!r.ok) {
        setError(errorText(r.error));
        return;
      }
      refresh();
      onSaved();
    });
  };
  return (
    // The app checks the address itself, so "example.com" is fine too.
    <form className="azu-form" onSubmit={submit} noValidate>
      <label className="azu-field">
        <span className="azu-sr">Web address</span>
        <input
          className="azu-input"
          type="url"
          inputMode="url"
          autoFocus={autoFocus}
          placeholder="Paste a web address"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            setError(null);
          }}
        />
      </label>
      {(url.trim() !== '' || link) && (
        <label className="azu-field">
          <span>Name (optional)</span>
          <input
            className="azu-input"
            maxLength={120}
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
            }}
          />
        </label>
      )}
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="azu-outline-button" disabled={url.trim() === ''}>
        {link ? 'Save' : 'Add link'}
      </button>
    </form>
  );
}

export function LinkSheet({
  projectId,
  linkId,
  insteadOf,
}: {
  readonly projectId: EntityId;
  readonly linkId?: EntityId | undefined;
  readonly insteadOf?: string | undefined;
}) {
  const nav = useNav();
  const page = useData((a) => a.projectPage(projectId), `page:${projectId}`);
  const link =
    page.state === 'ready' ? (page.data?.links.find((l) => l.id === linkId) ?? null) : null;
  return (
    <Sheet title={linkId === undefined ? 'Add a link' : 'Edit link'} onClose={nav.close}>
      {insteadOf !== undefined && (
        <p>
          “{insteadOf}” is over 10 MB. Put it on Google Drive or another site, then paste its link
          here.
        </p>
      )}
      {(linkId === undefined || link) && (
        <LinkForm projectId={projectId} link={link} autoFocus onSaved={nav.close} />
      )}
    </Sheet>
  );
}

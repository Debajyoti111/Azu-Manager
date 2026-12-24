import { type Attachment, isPicture, PLUS_LIMITS } from '@azu/core';
import type { CSSProperties } from 'react';
import { Menu } from '../components/Menu.js';
import { useRemove } from '../components/remove.js';
import { Empty, ProgressBar } from '../components/Screen.js';
import { useToast } from '../components/UndoToast.js';
import { useApp, useData } from '../context.js';
import { ago, fileSize } from '../dates.js';
import { useNav } from '../navigation.js';
import { StoredPicture } from '../components/Picture.js';
import { PlusAsk } from '../plus/PlusAsk.js';
import { useLimits } from '../plus/use-plus.js';

const MB = 1024 * 1024;

/** The end of a file name, for its badge. */
export const endingOf = (name: string): string =>
  (/\.([a-z0-9]{1,4})$/i.exec(name)?.[1] ?? 'file').toUpperCase();

/** A steady colour from the design's set for a letter badge. */
export function badgeHue(text: string): CSSProperties {
  let n = 0;
  for (const c of text) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  return {
    '--azu-hue': ['var(--azu-accent)', 'var(--azu-accent-2)', 'var(--azu-gold)'][n % 3],
  } as CSSProperties;
}

export function useSaveCopy() {
  const { api } = useApp();
  const toast = useToast();
  return (file: Attachment) => {
    void api.saveFile(file.id).then((r) => {
      if (!r.ok) toast({ message: r.message });
      else if (r.value) toast({ message: `“${file.name}” saved.` });
    });
  };
}

export function FilesTab({
  files,
  busy,
  onPick,
}: {
  readonly files: readonly Attachment[];
  readonly busy: boolean;
  readonly onPick: () => void;
}) {
  const { api, now } = useApp();
  const nav = useNav();
  const remove = useRemove();
  const save = useSaveCopy();
  const usage = useData((a) => a.fileUsage(), 'file-usage');
  const { fileBytes } = useLimits();
  const { today } = api.quickAddContext();
  const pictures = files.filter((f) => isPicture(f.mime));
  const others = files.filter((f) => !isPicture(f.mime));
  const used = usage.state === 'ready' ? usage.data : 0;
  return (
    <>
      {files.length === 0 && (
        <Empty icon="file" title="Keep the files here">
          <p className="azu-muted">
            Pictures and documents up to 10 MB each. They sync and back up with the project.
          </p>
        </Empty>
      )}
      {pictures.length > 0 && (
        <section aria-label="Pictures">
          <h2 className="azu-group-title azu-count-title">
            Pictures <span>{pictures.length}</span>
          </h2>
          <ul className="azu-list azu-mosaic">
            {pictures.map((f) => (
              <li key={f.id}>
                <button
                  type="button"
                  aria-label={`Open ${f.name}`}
                  onClick={() => {
                    nav.open({ kind: 'picture', fileId: f.id });
                  }}
                >
                  {f.thumb ? (
                    <img src={f.thumb} alt="" loading="lazy" decoding="async" />
                  ) : (
                    <StoredPicture api={api} id={f.id} alt="" />
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {others.length > 0 && (
        <section aria-label="Files">
          <h2 className="azu-group-title azu-count-title">
            Files <span>{others.length}</span>
          </h2>
          <ul className="azu-list azu-things">
            {others.map((f) => (
              <li key={f.id} className="azu-thing">
                <button
                  type="button"
                  className="azu-thing-open"
                  onClick={() => {
                    save(f);
                  }}
                >
                  <span
                    className="azu-letter"
                    style={badgeHue(endingOf(f.name))}
                    aria-hidden="true"
                  >
                    {endingOf(f.name)}
                  </span>
                  <span className="azu-thing-text">
                    <strong>{f.name}</strong>
                    <span>
                      {fileSize(f.size)} · {ago(f.createdAtUtc, now(), today)}
                    </span>
                  </span>
                  <span className="azu-sr">Save a copy</span>
                </button>
                <Menu
                  label={`More for ${f.name}`}
                  items={[
                    {
                      label: 'Save a copy',
                      icon: 'down',
                      run: () => {
                        save(f);
                      },
                    },
                    {
                      label: 'Move to Trash',
                      icon: 'trash',
                      danger: true,
                      run: () => void remove('attachment', f.id, 'File'),
                    },
                  ]}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
      <button type="button" className="azu-button azu-wide-button" disabled={busy} onClick={onPick}>
        {busy ? 'Adding…' : 'Add a file or picture'}
      </button>
      {usage.state === 'ready' && (
        <div className="azu-usage">
          <span>Files in this profile</span>
          <span>
            {used > 0 && used < MB ? 'Under 1' : Math.round(used / MB)} of {fileBytes / MB} MB
          </span>
          <ProgressBar value={Math.min(1, used / fileBytes)} label="Space used by files" />
          <p className="azu-muted">For anything over 10 MB, add a link.</p>
        </div>
      )}
      {fileBytes < PLUS_LIMITS.fileBytes && used >= 0.8 * fileBytes && <PlusAsk what="files" />}
    </>
  );
}

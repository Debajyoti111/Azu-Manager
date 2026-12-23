import { useState } from 'react';
import type { EntityId } from '@azu/core';
import { Icon } from '../components/Icon.js';
import { Menu } from '../components/Menu.js';
import { StoredPicture } from '../components/Picture.js';
import { useRemove } from '../components/remove.js';
import { useApp, useData } from '../context.js';
import { useNav } from '../navigation.js';
import { useSaveCopy } from '../projects/FilesTab.js';

/** One stored picture on the whole screen; a press switches between fitting and full size. */
export function PictureScreen({ fileId }: { readonly fileId: EntityId }) {
  const { api } = useApp();
  const nav = useNav();
  const save = useSaveCopy();
  const remove = useRemove();
  const [large, setLarge] = useState(false);
  const data = useData((a) => a.file(fileId), `file:${fileId}`);
  const file = data.state === 'ready' ? data.data : null;
  return (
    <div className="azu-screen-layer azu-viewer" role="region" aria-label={file?.name ?? 'Picture'}>
      <header className="azu-header azu-log-head">
        <button type="button" className="azu-icon-button" aria-label="Back" onClick={nav.close}>
          <Icon name="back" />
        </button>
        <h1>{file?.name ?? ''}</h1>
        {file && (
          <Menu
            label="More"
            items={[
              {
                label: 'Save a copy',
                icon: 'down',
                run: () => {
                  save(file);
                },
              },
              // A picture inside a text is removed from the text, not from here.
              ...(file.role === 'file'
                ? [
                    {
                      label: 'Move to Trash',
                      icon: 'trash' as const,
                      danger: true,
                      run: () => {
                        void remove('attachment', file.id, 'Picture').then((done) => {
                          if (done) nav.close();
                        });
                      },
                    },
                  ]
                : []),
            ]}
          />
        )}
      </header>
      <button
        type="button"
        className={`azu-viewer-stage${large ? ' is-large' : ''}`}
        aria-label={large ? 'Fit the picture to the screen' : 'Show the picture larger'}
        onClick={() => {
          setLarge(!large);
        }}
      >
        <StoredPicture api={api} id={fileId} alt={file?.name ?? ''} />
      </button>
    </div>
  );
}

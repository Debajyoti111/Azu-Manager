import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  type EntityId,
  type Ink,
  isInkName,
  linkHost,
  type PictureSource,
  takeInk,
} from '@azu/core';
import type { AzuApi } from '../api.js';
import { InkView } from '../ink/InkBlock.js';
import { Icon } from './Icon.js';

/** How many full pictures stay in memory; the rest load again when they are scrolled back to. */
const KEEP = 16;
const loaded = new WeakMap<AzuApi, Map<string, string>>();

async function fullPicture(api: AzuApi, id: EntityId): Promise<string | null> {
  const cache = loaded.get(api) ?? new Map<string, string>();
  loaded.set(api, cache);
  const known = cache.get(id);
  if (known !== undefined) {
    cache.delete(id);
    cache.set(id, known);
    return known;
  }
  const url = await api.picture(id);
  if (url === null) return null;
  cache.set(id, url);
  for (const old of cache.keys()) {
    if (cache.size <= KEEP) break;
    cache.delete(old);
  }
  return url;
}

/** The strokes of a handwritten sheet, null for an ordinary picture, undefined while loading. */
function useInk(api: AzuApi, id: EntityId | null): Ink | null | undefined {
  const [ink, setInk] = useState<Ink | null | undefined>(id === null ? null : undefined);
  useEffect(() => {
    if (id === null) return;
    let live = true;
    const load = async () => {
      const file = await api.file(id);
      if (!file || !isInkName(file.name)) return null;
      const data = (await api.picture(id))?.split(',')[1];
      return data === undefined
        ? null
        : takeInk(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
    };
    load()
      // Shown as the picture it is stored as.
      .catch(() => null)
      .then((read) => {
        if (live) setInk(read);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [api, id]);
  return ink;
}

interface Shape {
  readonly name: string;
  readonly thumb: string;
  readonly ratio: string | undefined;
}

/**
 * A stored picture. The small preview holds its place; the full one is read only when it comes
 * near the screen, and let go again when it is far away, so a long log scrolls lightly.
 */
export function StoredPicture({
  api,
  id,
  alt,
}: {
  readonly api: AzuApi;
  readonly id: EntityId;
  readonly alt: string;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const [shape, setShape] = useState<Shape | null>(null);
  const [near, setNear] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let live = true;
    api.file(id).then(
      (a) => {
        if (!live) return;
        if (!a) setMissing(true);
        else
          setShape({
            name: a.name,
            thumb: a.thumb,
            ratio: a.width && a.height ? `${String(a.width)} / ${String(a.height)}` : undefined,
          });
      },
      () => {
        if (live) setMissing(true);
      },
    );
    return () => {
      live = false;
    };
  }, [api, id]);

  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver !== 'function') {
      setNear(true);
      return;
    }
    const watch = new IntersectionObserver(
      (seen) => {
        setNear(seen.at(-1)?.isIntersecting ?? false);
      },
      { rootMargin: '600px 0px' },
    );
    watch.observe(el);
    return () => {
      watch.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!near) return;
    let live = true;
    fullPicture(api, id).then(
      (u) => {
        if (!live) return;
        setUrl(u);
        setMissing(u === null);
      },
      () => {
        if (live) setMissing(true);
      },
    );
    return () => {
      live = false;
      // Far away again: let the large text of the picture go.
      setUrl(null);
    };
  }, [api, id, near]);

  const src = url ?? shape?.thumb;
  return (
    <span
      ref={box}
      className="azu-picture-box"
      style={shape?.ratio ? { aspectRatio: shape.ratio } : undefined}
    >
      {src ? (
        <img src={src} alt={alt || shape?.name || ''} decoding="async" draggable={false} />
      ) : null}
      {missing && !src && (
        <span className="azu-picture-missing">
          This picture has not arrived on this device yet.
        </span>
      )}
    </span>
  );
}

/** A picture in a text: stored in the app, or a card that opens a web page in the browser. */
export function PictureFigure({
  api,
  source,
  caption,
  onOpen,
  onCaption,
  onRemove,
  inkEditor,
}: {
  readonly api: AzuApi;
  readonly source: PictureSource;
  readonly caption: string;
  /** Shows a stored picture on the whole screen. */
  readonly onOpen: (id: EntityId) => void;
  /** Present while editing. */
  readonly onCaption?: ((text: string) => void) | undefined;
  readonly onRemove?: (() => void) | undefined;
  /** Present while editing: what a handwritten sheet is shown in. */
  readonly inkEditor?: ((ink: Ink) => ReactNode) | undefined;
}) {
  const [text, setText] = useState(caption);
  const ink = useInk(api, 'attachmentId' in source ? (source.attachmentId as EntityId) : null);
  if (ink === undefined) return <figure className="azu-figure azu-picture-box" />;
  if (ink !== null)
    return inkEditor ? (
      inkEditor(ink)
    ) : (
      <figure className="azu-figure azu-ink">
        <InkView ink={ink} label={caption || 'Handwriting'} />
      </figure>
    );
  return (
    <figure className="azu-figure">
      {'url' in source ? (
        <button
          type="button"
          className="azu-picture-link"
          onClick={(e) => {
            e.stopPropagation();
            void api.openLink(source.url);
          }}
        >
          <Icon name="picture" />
          <span>
            <strong>Open picture</strong>
            <small>{linkHost(source.url)}</small>
          </span>
          <Icon name="out" />
        </button>
      ) : (
        <button
          type="button"
          className="azu-picture"
          aria-label={`Open picture${caption ? `: ${caption}` : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            onOpen(source.attachmentId as EntityId);
          }}
        >
          <StoredPicture api={api} id={source.attachmentId as EntityId} alt={caption} />
        </button>
      )}
      {onRemove && (
        <button
          type="button"
          className="azu-icon-button azu-picture-remove"
          aria-label="Remove picture"
          onClick={onRemove}
        >
          <Icon name="close" />
        </button>
      )}
      {onCaption ? (
        <figcaption>
          <input
            className="azu-caption"
            aria-label="Caption"
            placeholder="Add a caption"
            maxLength={200}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              onCaption(e.target.value);
            }}
          />
        </figcaption>
      ) : (
        caption && <figcaption>{caption}</figcaption>
      )}
    </figure>
  );
}

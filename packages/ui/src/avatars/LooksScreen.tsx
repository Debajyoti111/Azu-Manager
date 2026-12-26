import { useState } from 'react';
import { AVATARS, FRAMES, mayWear, type Look } from '@azu/core';
import type { AvatarPref } from '../api.js';
import { Avatar, PhotoButton, useAvatar, withPicture } from '../components/Avatar.js';
import { Icon } from '../components/Icon.js';
import { Loading, Screen } from '../components/Screen.js';
import { useApp } from '../context.js';
import { useRoom } from '../levels/use-unlocks.js';
import { useNav } from '../navigation.js';
import { PLUS_TO_COME, usePlus } from '../plus/use-plus.js';
import { PlusAsk } from '../plus/PlusAsk.js';

type Part = 'avatars' | 'frames';

/** Every avatar and frame: what is yours, what a level brings, and what comes with Plus. */
export function LooksScreen() {
  const nav = useNav();
  const room = useRoom();
  return (
    <Screen title="Avatars and frames" onBack={nav.close}>
      {room ? <Looks level={room.level} allLooks={room.limits.allLooks} /> : <Loading />}
    </Screen>
  );
}

const withFrame = (now: AvatarPref, frame: string | null): AvatarPref => {
  const picture = { ...now };
  delete (picture as { frame?: string }).frame;
  return frame === null ? picture : { ...picture, frame };
};

function Looks({ level, allLooks }: { readonly level: number; readonly allLooks: boolean }) {
  const { api, refresh } = useApp();
  const nav = useNav();
  const worn = useAvatar();
  const [part, setPart] = useState<Part>('avatars');
  /** A locked one, tried on in the preview only. */
  const toCome = usePlus()?.toCome ?? false;
  const [trying, setTrying] = useState<Look | null>(null);
  const [error, setError] = useState<string | null>(null);

  const wear = (avatar: AvatarPref) => {
    setTrying(null);
    setError(null);
    void api.updateProfile({ avatar }).then((r) => {
      if (r.ok) refresh();
      else setError(r.message);
    });
  };
  const looks = part === 'avatars' ? AVATARS : FRAMES;
  const wornId = part === 'frames' ? worn.frame : worn.kind === 'preset' ? worn.id : undefined;
  const put = (look: Look): AvatarPref =>
    part === 'avatars'
      ? withPicture(worn, { kind: 'preset', id: look.id })
      : withFrame(worn, look.id);
  // What someone wears is theirs, also when it was put on before levels unlocked it.
  const owned = (look: Look) => look.id === wornId || mayWear(look, level, { allLooks });
  const mine = looks.filter(owned);
  const byLevel = looks.filter((l) => !owned(l) && l.level !== null);
  const byPlus = looks.filter((l) => !owned(l) && l.level === null);

  const tile = (look: Look) => {
    const has = owned(look);
    const on = look.id === wornId;
    const how = has
      ? ''
      : look.level === null
        ? ', comes with Plus'
        : `, unlocks at level ${String(look.level)}`;
    return (
      <li key={look.id}>
        <button
          type="button"
          className={`azu-look${has ? '' : ' is-locked'}${look.level === null ? ' is-plus' : ''}`}
          aria-label={look.name + how}
          aria-pressed={on || trying?.id === look.id}
          onClick={() => {
            if (has) wear(put(look));
            else setTrying(look);
          }}
        >
          <Avatar
            pref={part === 'avatars' ? { kind: 'preset', id: look.id } : withFrame(worn, look.id)}
          />
          <span className="azu-look-name">{look.name}</span>
          {!has && (
            <span className="azu-look-how">
              <Lock />
              {look.level === null ? 'Plus' : `Level ${String(look.level)}`}
            </span>
          )}
          {on && (
            <span className="azu-look-how is-on">
              <Icon name="check" />
              On
            </span>
          )}
        </button>
      </li>
    );
  };

  return (
    <div className="azu-looks">
      <section className="azu-looks-stage" aria-live="polite">
        <Avatar key={trying?.id ?? 'worn'} pref={trying ? put(trying) : worn} size="xl" />
        {trying ? (
          <div className="azu-looks-words">
            <h2>{trying.name}</h2>
            <p className="azu-muted">
              {trying.level === null
                ? 'Animated, and only in Questline Plus.'
                : `Yours at level ${String(trying.level)}. You are at ${String(level)}. Plus unlocks all at once.`}
              {toCome && ` ${PLUS_TO_COME}`}
            </p>
            <div className="azu-inline">
              {!toCome && (
                <button
                  type="button"
                  className="azu-button azu-plus-button"
                  onClick={() => {
                    nav.open({ kind: 'plus' });
                  }}
                >
                  Unlock with Plus
                </button>
              )}
              <button
                type="button"
                className="azu-text-button"
                onClick={() => {
                  setTrying(null);
                }}
              >
                Take off
              </button>
            </div>
          </div>
        ) : (
          <div className="azu-looks-words">
            <h2>{api.profile().nickname}</h2>
            <p className="azu-muted">
              {allLooks
                ? 'Everything here is yours. Tap one to wear it.'
                : 'Tap one to wear it, or a locked one to try it on.'}
            </p>
          </div>
        )}
      </section>
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
      <div className="azu-segmented" role="group" aria-label="Show">
        {(['avatars', 'frames'] as const).map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={part === p}
            onClick={() => {
              setTrying(null);
              setPart(p);
            }}
          >
            {p === 'avatars' ? 'Avatars' : 'Frames'}
          </button>
        ))}
      </div>
      <section aria-labelledby="azu-looks-mine">
        <h2 id="azu-looks-mine" className="azu-group-title">
          Yours · {mine.length} of {looks.length}
        </h2>
        <ul className="azu-looks-grid">
          <li>
            <button
              type="button"
              className="azu-look"
              aria-label={part === 'avatars' ? 'No picture' : 'No frame'}
              aria-pressed={part === 'avatars' ? worn.kind === 'none' : worn.frame === undefined}
              onClick={() => {
                wear(
                  part === 'avatars' ? withPicture(worn, { kind: 'none' }) : withFrame(worn, null),
                );
              }}
            >
              <Avatar pref={part === 'avatars' ? { kind: 'none' } : withFrame(worn, null)} />
              <span className="azu-look-name">None</span>
            </button>
          </li>
          {mine.map(tile)}
        </ul>
      </section>
      {part === 'avatars' && (
        <section aria-labelledby="azu-looks-photo">
          <h2 id="azu-looks-photo" className="azu-group-title">
            Your own picture
          </h2>
          {allLooks ? (
            <PhotoButton
              label={worn.kind === 'image' ? 'Change photo' : 'Upload photo'}
              onChange={(next) => {
                wear(withPicture(worn, next));
              }}
            />
          ) : (
            <PlusAsk what="photo" />
          )}
        </section>
      )}
      {byLevel.length > 0 && (
        <section aria-labelledby="azu-looks-levels">
          <h2 id="azu-looks-levels" className="azu-group-title">
            Locked · earn them with levels
          </h2>
          <ul className="azu-looks-grid">{byLevel.map(tile)}</ul>
        </section>
      )}
      {byPlus.length > 0 && (
        <section aria-labelledby="azu-looks-plus">
          <h2 id="azu-looks-plus" className="azu-group-title">
            Only with Plus · animated
          </h2>
          <ul className="azu-looks-grid">{byPlus.map(tile)}</ul>
        </section>
      )}
    </div>
  );
}

function Lock() {
  return (
    <svg className="azu-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 0 1 7 0v3" />
    </svg>
  );
}

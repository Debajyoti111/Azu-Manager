import type { ReactNode } from 'react';
import { atLevel, FREE_LIMITS, PLUS_LIMITS, REWARD_LEVELS } from '@azu/core';
import { fileSize } from '../dates.js';
import { useNav } from '../navigation.js';
import { PLUS_TO_COME, usePlus } from './use-plus.js';

const ASKS = {
  photo: {
    title: 'Your own picture comes with Plus',
    text: 'So do every avatar and frame here, and the animated ones that only Plus has.',
  },
  cloudSync: {
    title: 'Online sync comes with Plus',
    text: 'Sync over your own Wi-Fi, backups and export stay free.',
  },
  cloudPaused: {
    title: 'Online sync is paused',
    text: 'It goes on where it stopped when you have Plus again. Nothing was deleted, here or online. Sync over your own Wi-Fi stays free.',
  },
  files: {
    title: `Your ${fileSize(FREE_LIMITS.fileBytes)} for files are nearly full`,
    text: `Plus has room for ${fileSize(PLUS_LIMITS.fileBytes)}. Links take no space and have no limit.`,
  },
  style: {
    title: 'The Minimal style comes with Plus',
    text: 'Neon is free, in light and in dark.',
  },
  agents: {
    title: 'AI assistants come with Plus',
    text: 'Everything you can do in the app yourself stays as it is.',
  },
  agentsPaused: {
    title: 'AI assistants are paused',
    text: 'They come with Plus. The connections you made are kept, but they cannot use Questline for now.',
  },
  handwriting: {
    title: 'Turning handwriting into text comes with Plus',
    text: 'You can keep your handwriting as it is for free.',
  },
} as const;

/** Stands where something needs Plus, and says what stays free. */
export function PlusAsk({ what }: { readonly what: keyof typeof ASKS }) {
  return <Ask {...ASKS[what]} />;
}

/** The projects or diaries of this level are used up. The next level with one more is a way too. */
export function RoomAsk({
  what,
  level,
}: {
  readonly what: 'projects' | 'diaries';
  readonly level: number;
}) {
  const nav = useNav();
  const have = atLevel(FREE_LIMITS, level)[what];
  const next = REWARD_LEVELS.find((l) => l > level);
  const one = what === 'projects' ? 'project' : 'diary';
  return (
    <Ask
      title={
        have === 1
          ? `Your ${one} is in use`
          : have === 2
            ? `Both your ${what} are in use`
            : `All ${String(have)} of your ${what} are in use`
      }
      text={`${
        next === undefined
          ? ''
          : `Level ${String(next)} adds one more; you are at level ${String(level)}. `
      }Plus has no limit. What you already have always stays.`}
    >
      {next !== undefined && (
        <button
          type="button"
          className="azu-text-button"
          onClick={() => {
            nav.open({ kind: 'levels' });
          }}
        >
          See levels and rewards
        </button>
      )}
    </Ask>
  );
}

function Ask({
  title,
  text,
  children,
}: {
  readonly title: string;
  readonly text: string;
  readonly children?: ReactNode;
}) {
  const nav = useNav();
  const toCome = usePlus()?.toCome;
  return (
    <div className="azu-plus-ask" role="note">
      <PlusMark />
      <div>
        <p className="azu-plus-ask-title">{title}</p>
        <p className="azu-muted">{text}</p>
        {toCome && <p>{PLUS_TO_COME}</p>}
      </div>
      {!toCome && (
        <button
          type="button"
          className="azu-button"
          onClick={() => {
            nav.open({ kind: 'plus' });
          }}
        >
          See Questline Plus
        </button>
      )}
      {children}
    </div>
  );
}

export function PlusMark() {
  return (
    <svg className="azu-plus-mark" viewBox="0 0 60 68" aria-hidden="true">
      <path d="M30 2l28 16v32L30 66 2 50V18z" />
      <path className="azu-plus-sign" d="M30 22v24M18 34h24" />
    </svg>
  );
}

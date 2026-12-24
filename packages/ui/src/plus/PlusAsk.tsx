import { FREE_LIMITS, PLUS_LIMITS } from '@azu/core';
import { fileSize } from '../dates.js';
import { useNav } from '../navigation.js';

const ASKS = {
  projects: {
    title: `All ${String(FREE_LIMITS.projects)} free projects are in use`,
    text: 'Plus has no limit. You can also delete a project you no longer need.',
  },
  diaries: {
    title: 'Your free diary is in use',
    text: 'Plus has room for as many diaries as you like. Notes have no limit.',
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
  handwriting: {
    title: 'Turning handwriting into text comes with Plus',
    text: 'You can keep your handwriting as it is for free.',
  },
} as const;

/** Stands where something needs Plus, and says what stays free. */
export function PlusAsk({ what }: { readonly what: keyof typeof ASKS }) {
  const nav = useNav();
  const { title, text } = ASKS[what];
  return (
    <div className="azu-plus-ask" role="note">
      <PlusMark />
      <div>
        <p className="azu-plus-ask-title">{title}</p>
        <p className="azu-muted">{text}</p>
      </div>
      <button
        type="button"
        className="azu-button"
        onClick={() => {
          nav.open({ kind: 'plus' });
        }}
      >
        See Questline Plus
      </button>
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

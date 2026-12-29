import { useEffect, useRef } from 'react';

/**
 * Menus and questions lie above whatever the navigation has open, without being a step of it.
 * Android's Back is browser-history back, so each adds an entry when it opens, and Back closes it
 * and leaves the page under it alone.
 */
const layers: (() => void)[] = [];
/** How many entries at the end of the history belong to layers. */
let entries = 0;
/** Going back happens later. What would change the history before it has waits here. */
let waiting: (() => void)[] | null = null;
/** The next popstate is a step of the navigation, whatever lies above it. */
let stepping = false;
/** In case the popstate of our own tidying never comes. */
const TIDY_MS = 300;

let onSteps: (any: boolean) => void = () => undefined;

/** Hears, after each change, whether there is a step for Back to take inside the app. */
export function watchSteps(heard: (any: boolean) => void): void {
  onSteps = heard;
}

/** The first entry is the only one without a state. */
export function stepsChanged(): void {
  onSteps(window.history.state !== null);
}

/** How far this entry is from the first. It is kept in the entry, so it outlives a restart. */
function position(): number {
  const state = window.history.state as { at?: unknown } | null;
  return typeof state?.at === 'number' ? state.at : 0;
}

export function addEntry(azu: number | string): void {
  window.history.pushState({ azu, at: position() + 1 }, '');
  stepsChanged();
}

/**
 * After a restart of the page, which opens with nothing on it but keeps the entries: goes back to
 * the first one, or Back would have to pass them all before it leaves the app.
 */
export async function dropOldSteps(): Promise<void> {
  const old = position();
  if (old === 0) return;
  await new Promise<void>((done) => {
    const finish = () => {
      clearTimeout(late);
      window.removeEventListener('popstate', finish);
      done();
    };
    const late = setTimeout(finish, TIDY_MS);
    window.addEventListener('popstate', finish);
    window.history.go(-old);
  });
}

function settled(run: () => void): void {
  if (waiting) waiting.push(run);
  else run();
}

function tidied(): void {
  const next = waiting ?? [];
  waiting = null;
  next.forEach(settled);
}

/** Takes away the entries of layers that were closed without Back. */
function tidy(): void {
  const spare = entries - layers.length;
  if (spare <= 0) return;
  entries -= spare;
  const mine: (() => void)[] = [];
  waiting = mine;
  window.history.go(-spare);
  setTimeout(() => {
    if (waiting === mine) tidied();
  }, TIDY_MS);
}

/** While `open`, Back calls `close` instead of going back. */
export function useBackCloses(open: boolean, close: () => void): void {
  const latest = useRef(close);
  useEffect(() => {
    latest.current = close;
  });
  useEffect(() => {
    if (!open) return;
    const layer = () => {
      latest.current();
    };
    layers.push(layer);
    settled(() => {
      if (entries >= layers.length) return;
      addEntry('layer');
      entries++;
    });
    return () => {
      layers.splice(layers.indexOf(layer), 1);
      // A moment later: what was chosen may have opened something that takes the entry over.
      setTimeout(() => {
        settled(tidy);
      });
    };
  }, [open]);
}

/** Adds a step to the history, in the place of a layer's entry if it was opened from one. */
export function pushStep(azu: number | string): void {
  settled(() => {
    if (entries > 0) {
      entries--;
      window.history.replaceState({ azu, at: position() }, '');
      stepsChanged();
    } else addEntry(azu);
  });
}

/** Goes back one step of the navigation, past the entries of layers. */
export function stepBack(): void {
  settled(() => {
    stepping = true;
    const past = entries;
    entries = 0;
    window.history.go(-1 - past);
  });
}

/** True when this popstate is dealt with and the navigation stays as it is. */
export function backTaken(): boolean {
  if (waiting) {
    tidied();
    return true;
  }
  if (stepping) {
    stepping = false;
    return false;
  }
  if (entries === 0) return false;
  entries--;
  layers.at(-1)?.();
  return true;
}

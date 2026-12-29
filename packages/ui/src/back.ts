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
      window.history.pushState({ azu: 'layer' }, '');
      entries++;
      stepsChanged();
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
export function pushStep(state: unknown): void {
  settled(() => {
    if (entries > 0) {
      entries--;
      window.history.replaceState(state, '');
    } else window.history.pushState(state, '');
    stepsChanged();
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

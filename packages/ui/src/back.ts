import { useEffect, useRef } from 'react';

/**
 * Menus and questions lie above whatever the navigation has open, without being a step of it.
 * Android's Back is browser-history back, so it has to be told that they are there: it closes the
 * top one first and leaves the page under it alone.
 */
const layers: (() => void)[] = [];

/**
 * On Today nothing is left in the history and Back would leave the app, so a layer there adds an
 * entry of its own.
 */
let ownEntry = false;
/** Until when a popstate is our own tidying up and not the person's Back. */
let tidying = 0;
const TIDY_MS = 300;

const onToday = () => (window.history.state as { azu?: unknown } | null)?.azu === undefined;

function addEntry(): void {
  window.history.pushState({ azu: 'layer' }, '');
  ownEntry = true;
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
    if (onToday()) addEntry();
    return () => {
      layers.splice(layers.indexOf(layer), 1);
      // A moment later: what was chosen may have opened something that takes the entry over.
      setTimeout(() => {
        if (layers.length > 0 || !ownEntry) return;
        ownEntry = false;
        tidying = Date.now() + TIDY_MS;
        window.history.back();
      });
    };
  }, [open]);
}

/** Adds a step to the history, in the place of a layer's own entry if there is one. */
export function pushStep(state: unknown): void {
  if (ownEntry) window.history.replaceState(state, '');
  else window.history.pushState(state, '');
  ownEntry = false;
}

/** True when this popstate is dealt with and the navigation stays as it is. */
export function backTaken(step: unknown): boolean {
  if (Date.now() < tidying) {
    tidying = 0;
    return true;
  }
  const top = layers.at(-1);
  if (!top) return false;
  if (ownEntry) {
    ownEntry = false;
    if (layers.length > 1) addEntry();
  } else window.history.pushState(step, '');
  top();
  return true;
}

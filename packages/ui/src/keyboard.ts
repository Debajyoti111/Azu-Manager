import { useEffect } from 'react';

/**
 * Android lays the keyboard over the page and only sets --azu-keyboard, so the browser doesn't
 * know what is covered. Everything that has to stay clear of the keyboard asks here.
 */
export function keyboardHeight(): number {
  return parseFloat(document.documentElement.style.getPropertyValue('--azu-keyboard')) || 0;
}

export function onKeyboard(heard: () => void): () => void {
  const watch = new MutationObserver(heard);
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  return () => {
    watch.disconnect();
  };
}

/** Room above the keyboard where nothing is stuck to the foot of the page, or only the tabs. */
const FOOT = 112;
/** Room at the top for the status bar and the field's label. */
const HEAD = 96;

function reveal(): void {
  const keyboard = keyboardHeight();
  const field = document.activeElement;
  const typed = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement;
  if (keyboard === 0 || !typed) return;

  // A sheet that is still rising would be measured too low.
  const rising = field
    .closest('[role="dialog"], [role="alertdialog"]')
    ?.getAnimations()
    .filter((a) => a.playState === 'running');
  if (rising && rising.length > 0) {
    void Promise.allSettled(rising.map((a) => a.finished)).then(reveal);
    return;
  }

  const box = field.getBoundingClientRect();
  // Save or Next, where there is one, stays in sight just above the keyboard.
  const bar = field.form?.querySelector('.azu-submit-bar, .azu-gate-next');
  const foot = bar
    ? Math.min(innerHeight - keyboard, bar.getBoundingClientRect().top) - 12
    : innerHeight - keyboard - FOOT;
  let by = box.bottom - foot;
  if (box.height > foot - HEAD) {
    // Taller than the room there is: go by about where the cursor stands in the text.
    const at = (field.selectionEnd ?? 0) / Math.max(1, field.value.length);
    by = box.top + box.height * at - foot;
  } else if (by <= 0) {
    // Or it went too far up, under the status bar.
    by = Math.min(0, box.top - HEAD);
  }
  for (let el = field.parentElement; el && by !== 0; el = el.parentElement) {
    const scrolls = /auto|scroll/.test(getComputedStyle(el).overflowY);
    if (!scrolls && el !== document.scrollingElement) continue;
    const before = el.scrollTop;
    el.scrollTop = before + by;
    by -= el.scrollTop - before;
  }
}

/** Keeps the field being typed in above the keyboard, on every screen. */
export function useFieldAboveKeyboard(): void {
  useEffect(() => {
    const stop = onKeyboard(() => {
      document.documentElement.toggleAttribute('data-keyboard', keyboardHeight() > 0);
      reveal();
    });
    document.addEventListener('focusin', reveal);
    document.addEventListener('input', reveal);
    return () => {
      stop();
      document.removeEventListener('focusin', reveal);
      document.removeEventListener('input', reveal);
    };
  }, []);
}

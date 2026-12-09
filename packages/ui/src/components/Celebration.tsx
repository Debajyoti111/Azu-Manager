import { useEffect, useRef, useState } from 'react';

/**
 * A brief celebration on Daily Sweep and level-up (§11.2). The CSS swaps the pop animation
 * for a plain fade under prefers-reduced-motion; the text is announced either way.
 */
export function useCelebration(
  level: number | null,
  swept: boolean | null,
): { readonly text: string | null } {
  const prev = useRef<{ level: number | null; swept: boolean | null }>({ level, swept });
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    const before = prev.current;
    prev.current = { level, swept };
    // Only changes seen while the screen is open count, never the first load.
    if (before.level !== null && level !== null && level > before.level)
      setText(`Level ${String(level)}!`);
    else if (before.swept === false && swept === true) setText('Daily sweep! Everything is done.');
    else return;
    const t = setTimeout(() => {
      setText(null);
    }, 2500);
    return () => {
      clearTimeout(t);
    };
  }, [level, swept]);

  return { text };
}

export function Celebration({ text }: { readonly text: string | null }) {
  return (
    <div className="azu-celebrate-live" role="status" aria-live="polite">
      {text && <div className="azu-celebrate">{text}</div>}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { motionAllowed } from '../effects.js';
import { Flight } from '../motion/Flight.js';

const LENGTH_MS = 2700;

/**
 * The opening of the installed apps: a flight along the quest line, through the place that belongs
 * to the style, while the name comes up. It sits above the app, takes no input and leaves on a
 * timer. Reduced motion skips it.
 */
export function Intro() {
  const [shown, setShown] = useState(motionAllowed);
  useEffect(() => {
    if (!shown) return;
    const end = () => {
      setShown(false);
    };
    const t = setTimeout(end, LENGTH_MS);
    // Leaving the app ends it too: nothing should be drawing while the app closes.
    document.addEventListener('visibilitychange', end);
    return () => {
      clearTimeout(t);
      document.removeEventListener('visibilitychange', end);
    };
  }, [shown]);
  if (!shown) return null;
  return (
    <div className="azu-intro" aria-hidden="true">
      <Flight kind="opening" />
      {/* In place of the flight where there is no graphics chip for it. */}
      <svg className="azu-intro-line" viewBox="0 0 400 200" preserveAspectRatio="none">
        <path d="M-10 170H70L130 110H210L270 60H410" />
      </svg>
      <p className="azu-intro-word">
        {Array.from('Questline').map((letter, i) => (
          <span key={i} style={{ animationDelay: `${String(350 + i * 60)}ms` }}>
            {letter}
          </span>
        ))}
      </p>
    </div>
  );
}

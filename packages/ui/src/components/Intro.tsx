import { useEffect, useState } from 'react';

const LENGTH_MS = 1900;

/**
 * The opening animation of the installed apps. It sits above the app, takes no input and
 * leaves on a timer, so the app below is usable at once. Reduced motion skips it.
 */
export function Intro() {
  const [shown, setShown] = useState(
    () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  useEffect(() => {
    if (!shown) return;
    const t = setTimeout(() => {
      setShown(false);
    }, LENGTH_MS);
    return () => {
      clearTimeout(t);
    };
  }, [shown]);
  if (!shown) return null;
  return (
    <div className="azu-intro" aria-hidden="true">
      <div className="azu-intro-stage">
        <svg className="azu-intro-mark" viewBox="0 0 120 120">
          <polygon
            className="azu-intro-frame"
            points="30,8 112,8 112,90 90,112 8,112 8,30"
            pathLength="100"
          />
          <polygon
            className="azu-intro-frame azu-intro-frame-2"
            points="34,16 104,16 104,86 86,104 16,104 16,34"
            pathLength="100"
          />
          <text x="60" y="78" textAnchor="middle" className="azu-intro-letter">
            A
          </text>
        </svg>
        <p className="azu-intro-word">
          {['A', 'Z', 'U'].map((l, i) => (
            <span key={l} style={{ animationDelay: `${String(550 + i * 90)}ms` }}>
              {l}
            </span>
          ))}
        </p>
        <p className="azu-intro-tag">Manager</p>
      </div>
      <span className="azu-intro-scan" />
    </div>
  );
}

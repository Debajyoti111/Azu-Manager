import { useEffect, useState } from 'react';

const LENGTH_MS = 2400;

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
        <svg className="azu-intro-mark" viewBox="0 0 512 512">
          <defs>
            <linearGradient id="azu-intro-ring" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#22e6ff" />
              <stop offset="1" stopColor="#8b7bff" />
            </linearGradient>
          </defs>
          <polygon
            className="azu-intro-frame"
            points="150,60 452,60 452,362 362,452 60,452 60,150"
            pathLength="100"
          />
          <path className="azu-intro-ring" d="M293 320 A110 110 0 1 1 325 285" pathLength="100" />
          <path className="azu-intro-trail" d="M292 292 L346 346" pathLength="100" />
          <path
            className="azu-intro-trail azu-intro-trail-2"
            d="M372 372 L388 388"
            pathLength="100"
          />
          <circle className="azu-intro-burst" cx="418" cy="416" r="40" />
          <path
            className="azu-intro-star"
            d="M418 380 Q424 410 454 416 Q424 422 418 452 Q412 422 382 416 Q412 410 418 380 Z"
          />
        </svg>
        <p className="azu-intro-word">
          {Array.from('QUESTLINE').map((l, i) => (
            <span key={i} style={{ animationDelay: `${String(900 + i * 55)}ms` }}>
              {l}
            </span>
          ))}
        </p>
        <p className="azu-intro-tag">Level up your day</p>
      </div>
      <span className="azu-intro-scan" />
    </div>
  );
}

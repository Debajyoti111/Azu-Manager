import { useEffect, useState } from 'react';
import { LogoGradients } from './Logo.js';
import { LOGO } from './logo-shapes.js';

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
            <LogoGradients id="azu-intro" />
            <radialGradient id="azu-intro-halo">
              <stop offset="0" stopColor="#ff4fd8" stopOpacity="0.55" />
              <stop offset="0.45" stopColor="#d03fd8" stopOpacity="0.2" />
              <stop offset="1" stopColor="#8b3fd8" stopOpacity="0" />
            </radialGradient>
            <clipPath id="azu-intro-ring-shape">
              <path d={LOGO.ring} />
            </clipPath>
          </defs>
          <circle
            className="azu-intro-halo"
            cx="380"
            cy="380"
            r="230"
            fill="url(#azu-intro-halo)"
          />
          {/* The unlit line: the same picture as the system's start screen, dimmed. */}
          <g className="azu-intro-track">
            <path d={LOGO.ring} />
            <path d={LOGO.trail} />
            <path d={LOGO.star} />
          </g>
          {/* A thick stroke runs round inside the ring's own outline and lights it up. */}
          <g clipPath="url(#azu-intro-ring-shape)">
            <path
              className="azu-intro-ring"
              d="M287.2 287.2A112 112 0 1 1 287.21 287.19"
              pathLength="100"
              stroke="url(#azu-intro-ring)"
            />
          </g>
          <path className="azu-intro-trail" d={LOGO.trail} fill="url(#azu-intro-trail)" />
          <circle className="azu-intro-burst" cx="380" cy="380" r="60" />
          <path className="azu-intro-star" d={LOGO.star} fill="url(#azu-intro-star)" />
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

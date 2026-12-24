import { useId } from 'react';
import { LOGO } from './logo-shapes.js';

/** The mark's three gradients, named `<id>-ring`, `<id>-trail` and `<id>-star`. */
export function LogoGradients({ id }: { id: string }) {
  return (
    <>
      <linearGradient
        id={`${id}-ring`}
        gradientUnits="userSpaceOnUse"
        x1="108"
        y1="108"
        x2="312"
        y2="312"
      >
        <stop offset="0" stopColor="#3af2ff" />
        <stop offset="0.42" stopColor="#4c9dff" />
        <stop offset="0.74" stopColor="#8f63ff" />
        <stop offset="1" stopColor="#e04df0" />
      </linearGradient>
      <linearGradient
        id={`${id}-trail`}
        gradientUnits="userSpaceOnUse"
        x1="244"
        y1="244"
        x2="380"
        y2="380"
      >
        <stop offset="0" stopColor="#ff3fc8" />
        <stop offset="0.5" stopColor="#ff62b8" />
        <stop offset="1" stopColor="#ffc46b" />
      </linearGradient>
      <linearGradient id={`${id}-star`} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#fffdf0" />
        <stop offset="1" stopColor="#ffd467" />
      </linearGradient>
    </>
  );
}

/** The app icon as it stands beside the name. The colours are the brand's, not the theme's. */
export function Logo() {
  const id = useId();
  return (
    <svg className="azu-logo" viewBox="0 0 512 512" aria-hidden="true">
      <defs>
        <LogoGradients id={id} />
        <radialGradient id={`${id}-bg`} cx="0.36" cy="0.3" r="0.95">
          <stop offset="0" stopColor="#33268a" />
          <stop offset="0.55" stopColor="#17103f" />
          <stop offset="1" stopColor="#090616" />
        </radialGradient>
      </defs>
      <rect width="512" height="512" rx="116" fill={`url(#${id}-bg)`} />
      <path d={LOGO.ring} fill={`url(#${id}-ring)`} />
      <path d={LOGO.trail} fill={`url(#${id}-trail)`} />
      <path d={LOGO.star} fill={`url(#${id}-star)`} />
    </svg>
  );
}

import type { CSSProperties } from 'react';
import type { EntityId } from '@azu/core';
import { projectHue } from './Lens.js';

/** The colour of a project or diary, for shapes. Never for text: not every hue is readable. */
export const hueOf = (id: EntityId): CSSProperties =>
  ({ '--azu-hue': projectHue(id) }) as CSSProperties;

const SCENES = [
  { sun: 300, back: 'M0 140L70 78l50 44 60-62 70 70 60-34 90 54v50H0z' },
  { sun: 96, back: 'M0 120L60 90l70 50L220 56l60 62 50-30 70 52v60H0z' },
  { sun: 210, back: 'M0 96L80 140l60-50 50 40L290 64l50 50 60-26v112H0z' },
] as const;

/**
 * A project's picture: its own when it has one, else a drawn landscape in its colour. The same
 * project always gets the same drawing.
 */
export function Cover({ id, thumb }: { readonly id: EntityId; readonly thumb: string }) {
  if (thumb) return <img className="azu-cover" src={thumb} alt="" decoding="async" />;
  let n = 0;
  for (const c of id) n = (n * 17 + c.charCodeAt(0)) >>> 0;
  const scene = SCENES[n % SCENES.length] ?? SCENES[0];
  return (
    <svg
      className="azu-cover"
      style={hueOf(id)}
      viewBox="0 0 400 200"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <rect className="azu-cover-sky" width="400" height="200" />
      <circle className="azu-cover-sun" cx={scene.sun} cy="80" r="44" />
      <path className="azu-cover-back" d={scene.back} />
      <path className="azu-cover-front" d="M0 170l90-50 80 40 90-42 80 40 60-18v60H0z" />
    </svg>
  );
}

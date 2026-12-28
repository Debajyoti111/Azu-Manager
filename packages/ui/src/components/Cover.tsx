import type { CSSProperties } from 'react';
import type { EntityId } from '@azu/core';
import { projectHue } from './Lens.js';

/** The colour of a project or diary, for shapes. Never for text: not every hue is readable. */
export const hueOf = (id: EntityId): CSSProperties =>
  ({ '--azu-hue': projectHue(id) }) as CSSProperties;

/** A project's picture: its own when it has one, else its first letter, large, on its colour. */
export function Cover({
  id,
  title,
  thumb,
}: {
  readonly id: EntityId;
  readonly title: string;
  readonly thumb: string;
}) {
  if (thumb) return <img className="azu-cover" src={thumb} alt="" decoding="async" />;
  return (
    <span className="azu-cover is-letter" style={hueOf(id)} aria-hidden="true">
      {Array.from(title.trim())[0]}
    </span>
  );
}

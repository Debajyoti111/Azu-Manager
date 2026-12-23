import type { IconName } from './Icon.js';
import { Icon } from './Icon.js';

/** The drawing on empty screens and the first run: a quest line leading to what goes here. */
export function QuestPath({ icon }: { readonly icon: IconName }) {
  const line = 'M16 118C70 118 62 78 112 78S168 44 214 44';
  return (
    <div className="azu-path" aria-hidden="true">
      <svg viewBox="0 0 280 136">
        <path className="azu-path-rest" d={line} />
        <path className="azu-path-lit" d={line} pathLength="1" />
        <path className="azu-path-node is-lit" d="M16 104l14 14-14 14-14-14z" />
        <path className="azu-path-node is-lit" d="M112 64l14 14-14 14-14-14z" />
      </svg>
      <span className="azu-path-goal">
        <Icon name={icon} />
      </span>
    </div>
  );
}

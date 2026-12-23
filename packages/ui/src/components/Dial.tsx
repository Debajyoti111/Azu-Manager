import type { ReactNode } from 'react';

/** Above this many parts the gaps would eat the ring, so it becomes one arc. */
const MAX_PARTS = 24;

/**
 * A progress ring with one part per thing to do, so the size of the day shows at a glance. The
 * caller puts the figure in words next to or inside it; the ring itself is a progress bar.
 */
export function Dial({
  done,
  total,
  label,
  smooth = false,
  children,
}: {
  readonly done: number;
  readonly total: number;
  readonly label: string;
  /** One unbroken arc, for amounts such as XP that are not things to tick off. */
  readonly smooth?: boolean;
  readonly children?: ReactNode;
}) {
  const parts = smooth || total > MAX_PARTS || total < 1 ? 1 : total;
  const share = total > 0 ? Math.min(1, done / total) : 0;
  return (
    <div
      className={`azu-dial${total > 0 && done >= total ? ' is-full' : ''}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(share * 100)}
    >
      <svg viewBox="0 0 100 100" aria-hidden="true">
        {Array.from({ length: parts }, (_, i) => {
          const size = parts === 1 ? 1 : 0.86;
          const at = {
            cx: 50,
            cy: 50,
            r: 44,
            pathLength: parts,
            strokeDasharray: `${String(size)} ${String(parts - size)}`,
            strokeDashoffset: -i,
          };
          const lit = parts === 1 ? share > 0 : i < done;
          return (
            <g key={i}>
              <circle {...at} className="azu-dial-track" />
              <circle
                {...at}
                {...(parts === 1 ? { strokeDasharray: `${String(share)} 1` } : {})}
                className={`azu-dial-lit${lit ? ' is-lit' : ''}`}
              />
            </g>
          );
        })}
      </svg>
      {children && <div className="azu-dial-text">{children}</div>}
    </div>
  );
}

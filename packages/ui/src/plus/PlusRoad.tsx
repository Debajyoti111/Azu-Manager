/** The free version is the road up to the gate, with its projects as stops; Plus opens the rest. */
const STOPS = [
  [28, 136],
  [68, 114],
  [108, 122],
  [146, 132],
  [182, 106],
] as const;
const FREE_ROAD =
  'M-14 150C-7 148 14 142 28 136C42 130 55 116 68 114C81 112 95 119 108 122C121 125 134 135 146 132C158 129 169 114 182 106C195 98 209 86 222 84';
const PLUS_ROAD = 'M222 84C235 82 250 94 262 92C274 90 285 81 296 72C307 63 321 42 326 36';

/** Decorative. Plain strokes only: live gradients crashed Android's software renderer. */
export function PlusRoad({ open }: { readonly open: boolean }) {
  return (
    <svg
      className={`azu-plus-road${open ? ' is-open' : ''}`}
      viewBox="0 0 360 164"
      aria-hidden="true"
    >
      <path className="azu-plus-road-bed" d={FREE_ROAD} />
      <path className="azu-plus-road-free" d={FREE_ROAD} />
      <path className="azu-plus-road-bed" d={PLUS_ROAD} />
      <path className="azu-plus-road-dots" d={PLUS_ROAD} />
      <path className="azu-plus-road-lit" d={PLUS_ROAD} />
      {STOPS.map(([x, y], i) => (
        <rect
          key={x}
          className="azu-plus-stop"
          x={x - 6}
          y={y - 6}
          width="12"
          height="12"
          transform={`rotate(45 ${String(x)} ${String(y)})`}
          style={{ animationDelay: `${String(120 + i * 90)}ms` }}
        />
      ))}
      <g className="azu-plus-gate">
        <path d="M222 52l28 16v32l-28 16-28-16V68z" />
        <path className="azu-plus-sign" d="M222 72v24M210 84h24" />
      </g>
      <path
        className="azu-plus-star"
        d="M326 12l7 15.5 17 2-12.5 11.5 3.3 16.800L326 49.5l-14.800 8.300 3.3-16.800L302 29.5l17-2z"
      />
    </svg>
  );
}

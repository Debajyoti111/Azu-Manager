import type { CSSProperties, ReactNode } from 'react';

/**
 * Frames around a round picture, 120 x 120 with the picture's edge at radius 46. The same rules
 * as the avatars: original art, flat colours, and `azu-art-` classes for what moves.
 */
const around = (count: number, draw: (i: number) => ReactNode, from = 0): ReactNode =>
  Array.from({ length: count }, (_, i) => (
    <g key={i} transform={`rotate(${String(from + (i * 360) / count)} 60 60)`}>
      {draw(i)}
    </g>
  ));
const ring = (r: number, stroke: string, width: number, dash?: string): ReactNode => (
  <circle
    cx="60"
    cy="60"
    r={r}
    fill="none"
    stroke={stroke}
    strokeWidth={width}
    strokeDasharray={dash}
  />
);
const late = (i: number, step: number): CSSProperties => ({
  animationDelay: `${String(i * -step)}s`,
});

export const FRAMES: Readonly<Record<string, ReactNode>> = {
  circuit: (
    <>
      {ring(48, '#123a5c', 6)}
      {ring(48, '#5ef2ff', 2.5, '58 17.4')}
      {around(
        4,
        () => (
          <>
            <path d="M60 12V5h9" fill="none" stroke="#5ef2ff" strokeWidth="2.5" />
            <circle cx="71" cy="5" r="3" fill="#5ef2ff" />
            <rect
              x="55.5"
              y="7.5"
              width="9"
              height="9"
              fill="#0b1b33"
              stroke="#5ef2ff"
              strokeWidth="2.5"
            />
          </>
        ),
        45,
      )}
    </>
  ),
  laurel: (
    <>
      {ring(48, '#1d6b45', 4)}
      {[1, -1].map((side) => (
        <g key={side} transform={side === 1 ? undefined : 'matrix(-1 0 0 1 120 0)'}>
          {Array.from({ length: 8 }, (_, i) => (
            <g key={i} transform={`rotate(${String(168 - i * 19)} 60 60)`}>
              <path
                d="M60 13c-8-1-12-6-12-13 8 0 13 5 12 13z"
                fill={i % 2 ? '#4fd68a' : '#2fb36c'}
              />
              <path d="M60 14c6 3 12 1 15-5-7-3-13-1-15 5z" fill={i % 2 ? '#2fb36c' : '#4fd68a'} />
            </g>
          ))}
        </g>
      ))}
      <path d="M52 106l8 5 8-5 5 9-13 4-13-4z" fill="#ff5a7a" />
    </>
  ),
  thorns: (
    <>
      {around(12, (i) => (
        <path
          d={i % 3 ? 'M53 15l7-12 7 12z' : 'M51 16L60-1l9 17z'}
          fill={i % 3 ? '#8c2bd6' : '#c05cff'}
        />
      ))}
      {ring(48, '#3b1266', 7)}
      {ring(48, '#c05cff', 2)}
    </>
  ),
  stardust: (
    <>
      {ring(48, '#26348c', 6)}
      {ring(48, '#9fc3ff', 1.5, '2 6')}
      {around(6, (i) => (
        <path
          d={
            i % 2
              ? 'M60 6l1.8 4.2 4.2 1.8-4.2 1.8L60 18l-1.8-4.2L54 12l4.2-1.8z'
              : 'M60 0l3.4 8.6L72 12l-8.6 3.4L60 24l-3.4-8.6L48 12l8.6-3.4z'
          }
          fill={i % 2 ? '#9fc3ff' : '#fff2b0'}
        />
      ))}
    </>
  ),
  runes: (
    <>
      {ring(51, '#141a3d', 13)}
      {ring(57.5, '#36e0b0', 1.8)}
      {ring(45.5, '#36e0b0', 1.8)}
      {around(8, (i) => (
        <path
          d={
            [
              'M56 5v9l8-9v9',
              'M60 4v10M55 8l5-4 5 4',
              'M56 14l4-10 4 10M57 10h6',
              'M56 5h8l-8 9h8',
            ][i % 4] ?? ''
          }
          fill="none"
          stroke="#8dffdc"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </>
  ),
  crystal: (
    <>
      {around(5, () => (
        <>
          <path d="M60-1l8 12-8 13-8-13z" fill="#7be0ff" />
          <path d="M60-1l8 12-8 13z" fill="#2f9fe0" />
          <path d="M46 7l6 7-4 8-7-6zM74 7l-6 7 4 8 7-6z" fill="#bdf1ff" />
        </>
      ))}
      {ring(48, '#1b5f9c', 5)}
      {ring(48, '#d9f8ff', 1.5)}
    </>
  ),
  crown: (
    <>
      {ring(48, '#7a4300', 7)}
      {ring(48, '#ffc04d', 4)}
      <path
        d="M34 25L29 1l16 9L60-4l15 14 16-9-5 24q-26-11-52 0z"
        fill="#ffc04d"
        stroke="#7a4300"
        strokeWidth="2.5"
        strokeLinejoin="round"
      />
      <circle cx="60" cy="11" r="4" fill="#ff3d6e" />
      <circle cx="43" cy="15" r="2.8" fill="#5ef2ff" />
      <circle cx="77" cy="15" r="2.8" fill="#5ef2ff" />
      {[100, 180, 260].map((turn) => (
        <path
          key={turn}
          transform={`rotate(${String(turn)} 60 60)`}
          d="M60 4l6 8-6 8-6-8z"
          fill="#ff3d6e"
          stroke="#7a4300"
          strokeWidth="2"
        />
      ))}
    </>
  ),
  wings: (
    <>
      {[1, -1].map((side) => (
        <g key={side} transform={side === 1 ? undefined : 'matrix(-1 0 0 1 120 0)'}>
          <path
            d="M103 82c10-6 17-18 17-34-5 5-8 6-12 6 5-8 6-18 4-28-4 8-8 11-12 12z"
            fill="#ffc04d"
          />
          <path d="M104 74c5-4 9-10 10-18-4 3-7 3-10 2 3-5 4-11 4-17-3 5-6 7-8 8z" fill="#ff5fd2" />
        </g>
      ))}
      {ring(48, '#3a1160', 8)}
      {ring(50.5, '#ffc04d', 2.5)}
      {ring(45.5, '#5ef2ff', 1.8)}
      <path
        d="M42 18L38 0l12 7L60-5l10 12 12-7-4 18q-18-7-36 0z"
        fill="#ffc04d"
        stroke="#3a1160"
        strokeWidth="2.5"
        strokeLinejoin="round"
      />
      <path d="M60 3l4 6-4 6-4-6z" fill="#ff5fd2" />
      <path d="M60 100l9 9-9 10-9-10z" fill="#5ef2ff" stroke="#3a1160" strokeWidth="2.5" />
    </>
  ),
  // ---- Moving: level 50, then the ones that come with Plus. ----
  orbit: (
    <>
      {ring(48, '#2a1a6b', 5)}
      {ring(48, '#7b5cff', 1.8)}
      <g className="azu-art-spin">
        <path
          d="M60 7a53 53 0 0 1 46 26"
          fill="none"
          stroke="#5ef2ff"
          strokeWidth="3"
          strokeLinecap="round"
          opacity="0.6"
        />
        <circle cx="60" cy="8" r="6.5" fill="#5ef2ff" />
        <circle cx="58" cy="6" r="2" fill="#fff" />
      </g>
      <g className="azu-art-spin is-back">
        <path
          d="M60 113a53 53 0 0 0 46-26"
          fill="none"
          stroke="#ff5fd2"
          strokeWidth="3"
          strokeLinecap="round"
          opacity="0.6"
        />
        <circle cx="60" cy="112" r="5" fill="#ff5fd2" />
      </g>
    </>
  ),
  aurora: (
    <>
      {ring(49, '#0c2a3a', 9)}
      <g className="azu-art-spin">
        <path
          d="M60 11a49 49 0 0 1 42.4 24.5"
          fill="none"
          stroke="#54ffb0"
          strokeWidth="8"
          strokeLinecap="round"
        />
        <path
          d="M102.4 84.5A49 49 0 0 1 60 109"
          fill="none"
          stroke="#5ec8ff"
          strokeWidth="8"
          strokeLinecap="round"
        />
        <path
          d="M17.6 84.5a49 49 0 0 1 0-49"
          fill="none"
          stroke="#c36bff"
          strokeWidth="8"
          strokeLinecap="round"
        />
      </g>
      <g className="azu-art-spin is-back">{ring(55.5, '#d8fff0', 2, '26 90.2')}</g>
    </>
  ),
  flames: (
    <>
      {around(12, (i) => (
        <g className="azu-art-flicker" style={late(i, 0.23)}>
          <path
            d="M49 17c-3-7 4-9 5-18 5 4 6 7 6 10 2-1 3-3 3-5 5 5 6 9 4 13z"
            fill={i % 2 ? '#ff5a1f' : '#ff7a1f'}
          />
          <path d="M54 17c-1-4 3-5 4-9 4 4 5 6 4 9z" fill="#ffd23f" />
        </g>
      ))}
      {ring(48, '#8c1a10', 6)}
      {ring(48, '#ffb03a', 2)}
    </>
  ),
  voltage: (
    <>
      {ring(48, '#1a1a5e', 7)}
      <circle
        className="azu-art-flash"
        cx="60"
        cy="60"
        r="48"
        fill="none"
        stroke="#ffe14d"
        strokeWidth="2.5"
      />
      {around(
        4,
        (i) => (
          <path
            className="azu-art-flash"
            style={late(i, 0.6)}
            d="M62-1L51 13h7l-4 12 14-15h-7l5-11z"
            fill="#ffe14d"
            stroke="#1a1a5e"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        ),
        45,
      )}
    </>
  ),
  blossom: (
    <>
      {ring(48, '#7a2450', 4)}
      <g className="azu-art-spin is-slow">
        {around(8, (i) => (
          <g className="azu-art-bloom" style={{ ...late(i, 0.5), transformOrigin: '60px 11px' }}>
            {Array.from({ length: 5 }, (_, p) => (
              <ellipse
                key={p}
                cx="60"
                cy={i % 2 ? 7.5 : 5.5}
                rx={i % 2 ? 2.4 : 3.4}
                ry={i % 2 ? 3.6 : 5.2}
                fill={i % 2 ? '#ffd3ea' : '#ff8fc6'}
                transform={`rotate(${String(p * 72)} 60 11)`}
              />
            ))}
            <circle cx="60" cy="11" r={i % 2 ? 1.6 : 2.4} fill="#ffd23f" />
          </g>
        ))}
      </g>
    </>
  ),
  pulse: (
    <>
      {[0, 1].map((i) => (
        <circle
          key={i}
          className="azu-art-echo"
          style={late(i, 1.2)}
          cx="60"
          cy="60"
          r="48"
          fill="none"
          stroke="#ff5fd2"
          strokeWidth="3"
        />
      ))}
      {ring(48, '#3d0f4a', 7)}
      {ring(48, '#ff5fd2', 3)}
      <path
        className="azu-art-beat"
        d="M60 122c-16-9-17-21-8-23 4-1 7 2 8 5 1-3 4-6 8-5 9 2 8 14-8 23z"
        fill="#ff3d8c"
        stroke="#3d0f4a"
        strokeWidth="2.5"
      />
    </>
  ),
};

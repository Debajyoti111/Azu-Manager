import type { ReactNode } from 'react';

/**
 * Avatars beyond the first six people, 100 x 100 each. Original art, flat fills only: live
 * gradients crashed Android's software renderer. What moves has an `azu-art-` class (art.css) and
 * is drawn so that it also looks right standing still.
 */
const LINE = '#171128';

const eyes = (x1: number, x2: number, y: number, r = 5, colour = LINE): ReactNode => (
  <g className="azu-art-blink">
    {[x1, x2].map((x) => (
      <g key={x}>
        <ellipse cx={x} cy={y} rx={r} ry={r * 1.3} fill={colour} />
        <circle cx={x - r * 0.3} cy={y - r * 0.5} r={r * 0.4} fill="#fff" />
      </g>
    ))}
  </g>
);
const smile = (y: number, colour = LINE): ReactNode => (
  <path
    d={`M45 ${String(y)}q5 5 10 0`}
    fill="none"
    stroke={colour}
    strokeWidth="2.4"
    strokeLinecap="round"
  />
);
const star = (x: number, y: number, r: number): string =>
  `M${String(x)} ${String(y - r)}l${String(r * 0.28)} ${String(r * 0.72)}l${String(r * 0.72)} ${String(r * 0.28)}l${String(-r * 0.72)} ${String(r * 0.28)}l${String(-r * 0.28)} ${String(r * 0.72)}l${String(-r * 0.28)} ${String(-r * 0.72)}l${String(-r * 0.72)} ${String(-r * 0.28)}l${String(r * 0.72)} ${String(-r * 0.28)}z`;
const stars = (at: readonly (readonly [number, number, number])[], colour: string): ReactNode =>
  at.map(([x, y, r], i) => (
    <path
      key={`${String(x)}-${String(y)}`}
      className="azu-art-twinkle"
      style={{ animationDelay: `${String(i * -0.7)}s` }}
      d={star(x, y, r)}
      fill={colour}
    />
  ));

export const CREATURES: Readonly<Record<string, ReactNode>> = {
  pip: (
    <>
      <path d="M0 0h100v100H0z" fill="#0d3b46" />
      <circle cx="50" cy="56" r="42" fill="#13545c" />
      <path d="M50 32c-2-10 2-18 12-20 1 9-3 17-12 20z" fill="#2fbf71" />
      <path d="M50 32c0-8-5-14-13-14 0 8 5 13 13 14z" fill="#54e08f" />
      <path
        d="M14 84c0-32 16-54 36-54s36 22 36 54c0 8-8 9-13 5s-10-4-13 0-8 4-10 0-8-4-12 0-9 4-12 0-12 3-12-5z"
        fill="#5dffb0"
      />
      <path
        d="M27 60c3-12 9-19 17-21"
        fill="none"
        stroke="#d6ffe9"
        strokeWidth="5"
        strokeLinecap="round"
      />
      {eyes(39, 61, 63, 5.5)}
      <path d="M44 74q6 8 12 0z" fill={LINE} />
      <ellipse cx="30" cy="73" rx="4.5" ry="2.6" fill="#ff8fc0" />
      <ellipse cx="70" cy="73" rx="4.5" ry="2.6" fill="#ff8fc0" />
      <circle cx="82" cy="30" r="5" fill="#5dffb0" />
      <circle cx="16" cy="38" r="3.5" fill="#5dffb0" />
    </>
  ),
  bolt: (
    <>
      <path d="M0 0h100v100H0z" fill="#2b1a6b" />
      <path d="M0 70L70 0h30L0 100z" fill="#3a2590" />
      <path d="M50 24V12" stroke="#c9d2f5" strokeWidth="4" />
      <circle cx="50" cy="10" r="5" fill="#ff5fd2" />
      <rect x="11" y="44" width="12" height="22" rx="5" fill="#8d99d6" />
      <rect x="77" y="44" width="12" height="22" rx="5" fill="#8d99d6" />
      <path d="M30 90h40l8 10H22z" fill="#8d99d6" />
      <rect x="42" y="78" width="16" height="14" fill="#6470b0" />
      <rect x="18" y="24" width="64" height="58" rx="15" fill="#e6ebff" />
      <path d="M18 66h64v1a15 15 0 0 1-15 15H33a15 15 0 0 1-15-15z" fill="#c3ccf2" />
      <rect x="25" y="35" width="50" height="30" rx="10" fill={LINE} />
      <path
        d="M35 53q4-9 8 0M57 53q4-9 8 0"
        fill="none"
        stroke="#5ef2ff"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <path d="M40 73h20M46 70v6M54 70v6" stroke="#6470b0" strokeWidth="2.5" />
    </>
  ),
  kit: (
    <>
      <path d="M0 0h100v100H0z" fill="#5a1836" />
      <circle cx="50" cy="48" r="40" fill="#8f2447" />
      <path d="M20 100c2-14 14-20 30-20s28 6 30 20z" fill="#ff7a3c" />
      <path d="M50 80l-13 7 13 13 13-13z" fill="#fff1e2" />
      <path d="M22 48L17 10l27 18zM78 48l5-38-27 18z" fill="#ff7a3c" />
      <path d="M25 36l-3-17 14 10zM75 36l3-17-14 10z" fill="#3a1020" />
      <path
        d="M50 24c20 0 33 13 33 30 0 8-4 12-10 16L50 88 27 70c-6-4-10-8-10-16 0-17 13-30 33-30z"
        fill="#ff7a3c"
      />
      <path
        d="M17 55c12-4 25 2 33 15 8-13 21-19 33-15 0 7-4 11-10 15L50 88 27 70c-6-4-10-8-10-15z"
        fill="#fff1e2"
      />
      <path d="M50 28l5 9-5 7-5-7z" fill="#ffd23f" />
      <path
        d="M30 54q6-7 12 0M58 54q6-7 12 0"
        fill="none"
        stroke={LINE}
        strokeWidth="3.5"
        strokeLinecap="round"
      />
      <path d="M45 74h10l-5 6z" fill={LINE} />
    </>
  ),
  cosmo: (
    <>
      <path d="M0 0h100v100H0z" fill="#0b1440" />
      <circle cx="84" cy="18" r="14" fill="#ff9a5c" />
      <path d="M64 25c12 3 30-4 37-14" fill="none" stroke="#ffe0a8" strokeWidth="3" />
      {stars(
        [
          [14, 18, 6],
          [30, 9, 3.5],
          [10, 52, 4],
        ],
        '#cfe0ff',
      )}
      <path d="M12 100c2-18 18-24 38-24s36 6 38 24z" fill="#eef2ff" />
      <path d="M39 86h22v14H39z" fill="#9fb0ea" />
      <circle cx="45" cy="93" r="3" fill="#ff5fd2" />
      <circle cx="55" cy="93" r="3" fill="#5ef2ff" />
      <circle cx="50" cy="50" r="34" fill="#eef2ff" />
      <path d="M12 44h8v16h-8zM80 44h8v16h-8z" fill="#9fb0ea" />
      <rect x="23" y="32" width="54" height="40" rx="19" fill="#1a2a78" />
      <path
        d="M31 50c1-7 6-11 13-12"
        fill="none"
        stroke="#8fe9ff"
        strokeWidth="5"
        strokeLinecap="round"
      />
      <path
        d="M52 66c11 0 18-5 19-14"
        fill="none"
        stroke="#5166d6"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <path d={star(60, 47, 7)} fill="#ffd23f" />
    </>
  ),
  boo: (
    <>
      <path d="M0 0h100v100H0z" fill="#241a4d" />
      <circle cx="17" cy="20" r="12" fill="#ffe9a8" />
      <circle cx="22" cy="16" r="10" fill="#241a4d" />
      <path d="M0 100V84l12-9 10 8 12-10 14 11 14-11 12 10 12-8 14 9v16z" fill="#150e33" />
      <path
        d="M20 88V52c0-20 13-34 30-34s30 14 30 34v36c-5 6-10 0-15-3-5 6-10 6-15 0-5 6-10 6-15 0-5 3-10 9-15 3z"
        fill="#f4f0ff"
      />
      <path d="M66 24c9 6 14 16 14 28v36c-4 5-8 2-12-1 5-20 6-44-2-63z" fill="#cfc4f7" />
      {eyes(40, 60, 48, 5.5)}
      <ellipse cx="50" cy="63" rx="5" ry="6.5" fill={LINE} />
      <path d="M47 66q3-3 6 0v2q-3 3-6 0z" fill="#ff6f9c" />
      <ellipse cx="31" cy="58" rx="4" ry="2.5" fill="#ffa9cf" />
      <ellipse cx="69" cy="58" rx="4" ry="2.5" fill="#ffa9cf" />
      <path
        d="M17 66c-7-1-10-6-9-12 6 0 10 3 12 8M83 66c7-1 10-6 9-12-6 0-10 3-12 8"
        fill="#f4f0ff"
      />
    </>
  ),
  onyx: (
    <>
      <path d="M0 0h100v100H0z" fill="#0f6b66" />
      <path d="M50 4l46 46-46 46L4 50z" fill="#15857d" />
      <path d="M18 100c2-16 14-22 32-22s30 6 32 22z" fill="#1c1730" />
      <path d="M21 50l-3-36 25 15zM79 50l3-36-25 15z" fill="#1c1730" />
      <path d="M25 36l-1-13 11 8zM75 36l1-13-11 8z" fill="#ff6fae" />
      <path d="M50 26c20 0 32 12 32 29S68 83 50 83 18 72 18 55s12-29 32-29z" fill="#2a2344" />
      <path d="M50 26l4 14h-8zM38 28l5 10-7 1zM62 28l-5 10 7 1z" fill="#1c1730" />
      <ellipse cx="36" cy="55" rx="8" ry="9" fill="#ffd23f" />
      <ellipse cx="64" cy="55" rx="8" ry="9" fill="#ffd23f" />
      <ellipse cx="36" cy="55" rx="2.5" ry="8" fill={LINE} />
      <ellipse cx="64" cy="55" rx="2.5" ry="8" fill={LINE} />
      <path
        d="M46 67h8l-4 4zM50 71v3M50 74q-5 4-8 0M50 74q5 4 8 0"
        fill="#ff6fae"
        stroke="#ff6fae"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="M8 62l16 2M9 72l15-3M92 62l-16 2M91 72l-15-3"
        stroke="#8e84c0"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <path d="M27 84q23 10 46 0v7q-23 10-46 0z" fill="#ff3d6e" />
      <circle cx="50" cy="93" r="5" fill="#ffd23f" />
    </>
  ),
  drake: (
    <>
      <path d="M0 0h100v100H0z" fill="#6b2212" />
      <path d="M0 100L50 10l50 90z" fill="#8f3216" />
      <path
        d="M28 34C16 28 11 18 13 6c9 4 19 10 25 20zM72 34c12-6 17-16 15-28-9 4-19 10-25 20z"
        fill="#ffe0a8"
      />
      <path d="M12 58L4 46l15-2zM88 58l8-12-15-2z" fill="#159a7d" />
      <path
        d="M50 20c21 0 34 14 34 32 0 13-8 20-14 27-5 7-12 11-20 11s-15-4-20-11c-6-7-14-14-14-27 0-18 13-32 34-32z"
        fill="#1fc79e"
      />
      <path d="M50 14l6 13-6 9-6-9zM50 34l4 8-4 6-4-6z" fill="#ffb03a" />
      <path d="M50 58c14 0 21 6 21 15S62 90 50 90s-21-8-21-17 7-15 21-15z" fill="#a8f5d6" />
      <circle cx="43" cy="68" r="2.4" fill={LINE} />
      <circle cx="57" cy="68" r="2.4" fill={LINE} />
      <path
        d="M36 78q14 8 28 0"
        fill="none"
        stroke={LINE}
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <path d="M41 80l3 6 3-4zM59 80l-3 6-3-4z" fill="#fff" />
      <path d="M25 44l18 8c0 7-15 9-18-8zM75 44l-18 8c0 7 15 9 18-8z" fill="#ffe14d" />
      <ellipse cx="36" cy="51" rx="2" ry="4" fill={LINE} />
      <ellipse cx="64" cy="51" rx="2" ry="4" fill={LINE} />
    </>
  ),
  valor: (
    <>
      <path d="M0 0h100v100H0z" fill="#1d2f7a" />
      <path d="M50 50L20 0h60zM50 50l50-30v60zM50 50l30 50H20zM50 50L0 80V20z" fill="#27409e" />
      <path d="M50 22C44 8 56 0 74 3 68 8 72 13 84 14 74 20 64 24 56 28z" fill="#ff3d6e" />
      <path d="M14 100c2-15 14-21 36-21s34 6 36 21z" fill="#8c9ad0" />
      <path d="M50 18c21 0 31 14 31 33v23L63 90H37L19 74V51c0-19 10-33 31-33z" fill="#d9e1ff" />
      <path d="M50 18c21 0 31 14 31 33v23L63 90H50z" fill="#aebbe8" />
      <path d="M22 48h56v8l-23 6v27H45V62l-23-6z" fill={LINE} />
      <path d="M27 52l14 3M73 52l-14 3" stroke="#5ef2ff" strokeWidth="4.5" strokeLinecap="round" />
      <path d="M46 18h8v30h-8z" fill="#ffd23f" />
      <path
        d="M29 70v9M35 72v11M71 70v9M65 72v11"
        stroke="#6473b8"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </>
  ),
  // ---- Moving: level 50, then the ones that come with Plus. ----
  ember: (
    <>
      <path d="M0 0h100v100H0z" fill="#3b0a2a" />
      <circle className="azu-art-pulse" cx="50" cy="50" r="40" fill="#6e1230" />
      <g className="azu-art-flap">
        <path
          d="M44 58C26 58 10 44 6 20c9 8 14 9 18 8-3-6-3-12-1-19 6 13 18 20 24 34z"
          fill="#ff7a1f"
        />
        <path
          d="M43 56c-12-2-23-10-28-22 8 4 13 4 17 2-2-4-2-7-1-11 5 8 11 12 14 20z"
          fill="#ffc04d"
        />
      </g>
      <g className="azu-art-flap is-mirrored">
        <path
          d="M56 58c18 0 34-14 38-38-9 8-14 9-18 8 3-6 3-12 1-19-6 13-18 20-24 34z"
          fill="#ff7a1f"
        />
        <path
          d="M57 56c12-2 23-10 28-22-8 4-13 4-17 2 2-4 2-7 1-11-5 8-11 12-14 20z"
          fill="#ffc04d"
        />
      </g>
      <g className="azu-art-flicker">
        <path
          d="M50 64c-14 8-15 20-10 32 2-6 4-9 6-10 0 6 1 9 4 14 3-5 4-8 4-14 2 1 4 4 6 10 5-12 4-24-10-32z"
          fill="#ff3d3d"
        />
        <path d="M50 70c-6 6-6 14 0 22 6-8 6-16 0-22z" fill="#ffc04d" />
      </g>
      <path
        d="M50 28c10 0 15 8 15 18 0 14-7 24-15 28-8-4-15-14-15-28 0-10 5-18 15-18z"
        fill="#ff5a26"
      />
      <path d="M50 46c6 0 8 6 7 12-1 7-4 11-7 14-3-3-6-7-7-14-1-6 1-12 7-12z" fill="#ffc04d" />
      <path
        className="azu-art-flicker"
        d="M50 32c-9-6-10-14-5-24 1 6 3 8 5 9 0-5 2-8 6-11-1 8 5 14-6 26z"
        fill="#ffc04d"
      />
      {eyes(43, 57, 42, 3.4)}
      <path d="M46 48h8l-4 7z" fill="#ffe9b0" />
      {stars(
        [
          [16, 70, 5],
          [84, 66, 6],
          [76, 86, 4],
          [22, 90, 3.5],
        ],
        '#ffc04d',
      )}
    </>
  ),
  nova: (
    <>
      <path d="M0 0h100v100H0z" fill="#170b45" />
      <g className="azu-art-spin">
        <path d="M50 50L44-20h12zM50 50l70-6v12zM50 50l6 70H44zM50 50l-70 6V44z" fill="#4a2bb8" />
        <path
          d="M50 50L95-3l8 8zM50 50l53 45-8 8zM50 50L5 103l-8-8zM50 50L-3 5l8-8z"
          fill="#33209a"
        />
      </g>
      <circle className="azu-art-pulse" cx="50" cy="50" r="33" fill="#7b3cff" />
      <path
        className="azu-art-bob"
        d="M50 14l10 21 23 3-17 16 5 23-21-11-21 11 5-23-17-16 23-3z"
        fill="#ffe14d"
        stroke="#fff6c2"
        strokeWidth="3"
        strokeLinejoin="round"
      />
      <g className="azu-art-bob">
        {eyes(43, 57, 48, 3.8)}
        {smile(56)}
        <ellipse cx="36" cy="55" rx="3" ry="1.8" fill="#ff8f5c" />
        <ellipse cx="64" cy="55" rx="3" ry="1.8" fill="#ff8f5c" />
      </g>
      {stars(
        [
          [14, 20, 6],
          [86, 22, 5],
          [18, 82, 5],
          [84, 82, 7],
        ],
        '#5ef2ff',
      )}
    </>
  ),
  tide: (
    <>
      <path d="M0 0h100v100H0z" fill="#062a5c" />
      <path d="M0 0h100v34Q75 44 50 34T0 34z" fill="#0b4488" />
      <g className="azu-art-bob">
        {[28, 39, 50, 61, 72].map((x, i) => (
          <path
            key={x}
            className="azu-art-sway"
            style={{
              animationDelay: `${String(i * -0.45)}s`,
              transformOrigin: `${String(x)}px 52px`,
            }}
            d={`M${String(x)} 50q-7 10 0 20t0 ${String(i % 2 ? 22 : 16)}`}
            fill="none"
            stroke={i % 2 ? '#ff8fe0' : '#b79bff'}
            strokeWidth="5"
            strokeLinecap="round"
          />
        ))}
        <path
          d="M18 52c0-24 13-38 32-38s32 14 32 38c-4 6-8 6-11 1-3 6-7 6-10.5 0-3 6-7 6-10.5 0-3.5 6-7.5 6-10.5 0-3.5 6-7.5 6-10.5 0-3 5-7 5-11-1z"
          fill="#ff7bd8"
        />
        <path
          d="M28 40c1-10 7-16 15-18"
          fill="none"
          stroke="#ffd3f3"
          strokeWidth="5"
          strokeLinecap="round"
        />
        {eyes(42, 60, 40, 4)}
        {smile(47)}
      </g>
      {[
        [14, 0],
        [84, -1.4],
        [74, -2.6],
        [24, -2],
      ].map(([x = 0, d = 0]) => (
        <circle
          key={x}
          className="azu-art-rise"
          style={{ animationDelay: `${String(d)}s` }}
          cx={x}
          cy="70"
          r={x % 4 ? 3 : 4.5}
          fill="none"
          stroke="#7fe3ff"
          strokeWidth="2"
        />
      ))}
    </>
  ),
  glitch: (
    <>
      <path d="M0 0h100v100H0z" fill="#07060f" />
      <path
        d="M0 20h100M0 40h100M0 60h100M0 80h100M20 0v100M40 0v100M60 0v100M80 0v100"
        stroke="#231a5c"
        strokeWidth="1.5"
      />
      <path d="M16 100c3-16 15-20 34-20s31 4 34 20z" fill="#2a2168" />
      <path
        className="azu-art-shift"
        d="M50 14c22 0 32 15 32 34 0 22-12 40-32 40S18 70 18 48c0-19 10-34 32-34z"
        fill="#ff2fb3"
      />
      <path
        className="azu-art-shift is-mirrored"
        d="M50 14c22 0 32 15 32 34 0 22-12 40-32 40S18 70 18 48c0-19 10-34 32-34z"
        fill="#23e6ff"
      />
      <path
        d="M50 14c22 0 32 15 32 34 0 22-12 40-32 40S18 70 18 48c0-19 10-34 32-34z"
        fill="#15102f"
      />
      <path d="M26 36h48l-4 24H30z" fill="#23e6ff" />
      <g className="azu-art-blink">
        <path d="M34 42l10 5-10 5zM66 42l-10 5 10 5z" fill="#07060f" />
      </g>
      <path
        d="M38 70h4v6h-4zM46 70h4v10h-4zM54 70h4v6h-4zM62 70h4v3h-4zM30 70h4v3h-4z"
        fill="#ff2fb3"
      />
      <path d="M50 14v12M34 19l4 10M66 19l-4 10" stroke="#ff2fb3" strokeWidth="3" />
      <rect
        className="azu-art-scan"
        x="0"
        y="0"
        width="100"
        height="5"
        fill="#fff"
        opacity="0.35"
      />
    </>
  ),
  luna: (
    <>
      <path d="M0 0h100v100H0z" fill="#1a1446" />
      <circle cx="50" cy="54" r="40" fill="#2c2370" />
      <g className="azu-art-spin is-slow">
        <circle cx="50" cy="8" r="7" fill="#ffe9a8" />
        <circle cx="53" cy="6" r="6" fill="#1a1446" />
      </g>
      <path d="M22 100c2-14 12-18 28-18s26 4 28 18z" fill="#cfd6ff" />
      <path className="azu-art-ear" d="M37 44C25 34 22 16 30 6c10 6 15 22 13 36z" fill="#eef1ff" />
      <path className="azu-art-ear" d="M37 38c-7-8-9-18-6-26 6 6 9 16 8 26z" fill="#ff9fd0" />
      <path
        className="azu-art-ear is-mirrored"
        d="M63 44c12-10 15-28 7-38-10 6-15 22-13 36z"
        fill="#eef1ff"
      />
      <path
        className="azu-art-ear is-mirrored"
        d="M63 38c7-8 9-18 6-26-6 6-9 16-8 26z"
        fill="#ff9fd0"
      />
      <path d="M50 34c18 0 29 11 29 26S67 86 50 86 21 75 21 60s11-26 29-26z" fill="#eef1ff" />
      {eyes(39, 61, 59, 5, '#5b2be0')}
      <path d="M47 68h6l-3 3.5z" fill="#ff6fae" />
      <path
        d="M50 71.5q-3 4-6 1M50 71.5q3 4 6 1"
        fill="none"
        stroke={LINE}
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <ellipse cx="30" cy="69" rx="4.5" ry="2.5" fill="#ffb7dc" />
      <ellipse cx="70" cy="69" rx="4.5" ry="2.5" fill="#ffb7dc" />
      <path d="M50 38a7 7 0 1 0 6 10 8 8 0 0 1-6-10z" fill="#ffd23f" />
      {stars(
        [
          [12, 30, 5],
          [88, 40, 6],
          [10, 74, 4],
          [90, 80, 4],
        ],
        '#ffe9a8',
      )}
    </>
  ),
  kage: (
    <>
      <path d="M0 0h100v100H0z" fill="#8c1024" />
      <circle className="azu-art-pulse" cx="50" cy="46" r="36" fill="#ffb03a" />
      <g className="azu-art-sway" style={{ transformOrigin: '66px 80px' }}>
        <path
          d="M62 76c14-4 22 2 36-8-2 12-8 16-16 17 6 3 10 3 16 1-8 12-26 10-38 0z"
          fill="#ff3d6e"
        />
      </g>
      <path d="M12 100c3-18 16-24 38-24s35 6 38 24z" fill="#1a1530" />
      <path d="M26 74q24 14 48 0v10q-24 14-48 0z" fill="#ff3d6e" />
      <path d="M50 16c20 0 31 13 31 31S69 82 50 82 19 65 19 47s11-31 31-31z" fill="#241d42" />
      <path d="M22 42h56v15c-16 7-40 7-56 0z" fill="#ffdcc2" />
      <path d="M20 34q30-9 60 0v9q-30-9-60 0z" fill="#8c98cc" />
      <path d="M43 29h14v11H43z" fill="#dbe2ff" />
      <path d="M50 30l3 4.5-3 4.5-3-4.5z" fill="#8c1024" />
      <g className="azu-art-blink">
        <path d="M28 46l15 4c-1 7-13 6-15-4zM72 46l-15 4c1 7 13 6 15-4z" fill={LINE} />
        <circle cx="37" cy="50" r="1.5" fill="#ff3d6e" />
        <circle cx="63" cy="50" r="1.5" fill="#ff3d6e" />
      </g>
      <g className="azu-art-spin is-fast" style={{ transformOrigin: '82px 20px' }}>
        <path
          d="M82 4l4 12 12 4-12 4-4 12-4-12-12-4 12-4z"
          fill="#dbe2ff"
          stroke="#1a1530"
          strokeWidth="1.5"
        />
        <circle cx="82" cy="20" r="3" fill="#1a1530" />
      </g>
    </>
  ),
  ronin: (
    <>
      <path d="M0 0h100v100H0z" fill="#040a1c" />
      <circle cx="50" cy="46" r="45" fill="#0c1c42" />
      <circle className="azu-art-pulse" cx="50" cy="44" r="34" fill="#c3d3f7" />
      <path
        className="azu-art-flicker"
        d="M50 6c4 10 14 12 20 4-1 12 6 17 14 15-4 9 0 17 8 21-7 5-7 14-1 21-8 4-9 16-8 33H17c1-17 0-29-8-33 6-7 6-16-1-21 8-4 12-12 8-21 8 2 15-3 14-15 6 8 16 6 20-4z"
        fill="#17357c"
      />
      <path
        className="azu-art-flicker"
        style={{ animationDelay: '-0.4s' }}
        d="M50 20c4 7 11 8 15 3 0 9 5 12 11 11-3 7 0 13 5 16-5 4-4 11 0 16-6 4-6 14-5 34H24c1-20 1-30-5-34 4-5 5-12 0-16 5-3 8-9 5-16 6 1 11-2 11-11 4 5 11 4 15-3z"
        fill="#2f62c9"
      />
      <g className="azu-art-sway" style={{ transformOrigin: '62px 82px' }}>
        <path
          d="M58 78c14-2 22-14 42-14-6 4-8 7-8 10 4-1 6-1 8 0-10 12-26 16-42 14z"
          fill="#3f74e0"
        />
      </g>
      <path d="M8 100c2-15 14-23 42-23s40 8 42 23z" fill="#0a1433" />
      <path
        d="M14 90q12-9 24-9M20 98q8-7 20-9M86 90q-12-9-24-9M80 98q-8-7-20-9"
        fill="none"
        stroke="#a9d4ff"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path d="M36 74l14 9 14-9v9l-14 11-14-11z" fill="#3f74e0" />
      <path d="M27 48L13 66l8 8 13-11zM73 48l14 18-8 8-13-11z" fill="#1a2c60" />
      <path d="M18 67l10-11M82 67L72 56" stroke="#2f62c9" strokeWidth="2.4" />
      <path d="M30 42h40v22L60 81H40L30 64z" fill="#040a1c" />
      <path d="M32 62l12-3 6 4 6-4 12 3-2 6-8 13H42l-8-13z" fill="#2b4482" />
      <path d="M44 71v6M50 72v7M56 71v6" stroke="#a9d4ff" strokeWidth="2.2" strokeLinecap="round" />
      <g className="azu-art-blink">
        <path d="M33 50l14 5-2 4-10-2zM67 50l-14 5 2 4 10-2z" fill="#a9d4ff" />
        <path d="M37 53l7 3M63 53l-7 3" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
      </g>
      <path d="M26 47c0-19 10-28 24-28s24 9 24 28l-10-4H36z" fill="#1a2c60" />
      <path d="M50 19c14 0 24 9 24 28l-10-4H50z" fill="#101d45" />
      <path d="M17 51l15-10h36l15 10-7 4-11-7H35l-11 7z" fill="#4465ad" />
      <path
        d="M50 40C40 34 29 26 24 5c9 10 20 13 26 23 6-10 17-13 26-23-5 21-16 29-26 35z"
        fill="#a9d4ff"
        stroke="#040a1c"
        strokeWidth="2"
      />
      <path d="M50 40C40 34 29 26 24 5c7 12 19 17 26 27z" fill="#eef6ff" />
      <circle cx="50" cy="36" r="4.6" fill="#3f74e0" stroke="#040a1c" strokeWidth="2" />
      <g className="azu-art-bob">
        <path d="M9 100L15 26l5-9 1 10-5 73z" fill="#a9d4ff" />
        <path d="M12 100l5-72 2-5-4 77z" fill="#fff" />
      </g>
      {[
        [30, 84, 0],
        [70, 90, -1.4],
        [86, 80, -2.6],
      ].map(([x, y, delay]) => (
        <path
          key={x}
          className="azu-art-rise"
          style={{ animationDelay: `${String(delay)}s` }}
          d={`M${String(x)} ${String(y)}l2.6 4-2.6 4-2.6-4z`}
          fill="#eef6ff"
        />
      ))}
    </>
  ),
  seraph: (
    <>
      <path d="M0 0h100v100H0z" fill="#140307" />
      <path d="M36 0h28l26 100H10z" fill="#360810" />
      <circle className="azu-art-pulse" cx="50" cy="48" r="35" fill="#a3122a" />
      <g className="azu-art-flap" style={{ animationDuration: '4.5s' }}>
        <path
          d="M46 78C30 78 18 72 12 62c4 1 7 1 9 0C11 56 5 47 4 36c4 4 7 5 10 5C5 32 2 20 4 5c8 18 34 24 44 50z"
          fill="#0b0306"
          stroke="#ff3b4e"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path
          d="M44 68C32 66 24 58 21 49c4 3 7 3 9 3-8-6-13-13-15-22 10 12 24 14 30 30z"
          fill="#5c0f1c"
        />
      </g>
      <g className="azu-art-flap is-mirrored" style={{ animationDuration: '4.5s' }}>
        <path
          d="M54 78c16 0 28-6 34-16-4 1-7 1-9 0 10-6 16-15 17-26-4 4-7 5-10 5 9-9 12-21 10-36-8 18-34 24-44 50z"
          fill="#0b0306"
          stroke="#ff3b4e"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path
          d="M56 68c12-2 20-10 23-19-4 3-7 3-9 3 8-6 13-13 15-22-10 12-24 14-30 30z"
          fill="#5c0f1c"
        />
      </g>
      <path
        d="M29 48c0-19 9-28 21-28s21 9 21 28c0 15 3 26 8 36H21c5-10 8-21 8-36z"
        fill="#c9b3b8"
      />
      <path d="M16 100c2-14 13-19 34-19s32 5 34 19z" fill="#0b0306" />
      <path d="M43 66h14v14l-7 8-7-8z" fill="#e9bdb6" />
      <path d="M36 80l14 12 14-12 5 3-19 17-19-17z" fill="#ff3b4e" />
      <path d="M34 46c0-13 7-19 16-19s16 6 16 19c0 13-8 23-16 26-8-3-16-13-16-26z" fill="#ffe8e0" />
      <g className="azu-art-blink">
        <path
          d="M36.8 49.5l10.2 3.200c-.5 3.6-2.3 5-5 5-3.3 0-5.2-3.2-5.2-8.200zM63.2 49.500l-10.2 3.200c.5 3.6 2.3 5 5 5 3.3 0 5.2-3.2 5.2-8.200z"
          fill="#e0142f"
        />
        <path
          d="M35 48l12.5 4M65 48l-12.5 4"
          fill="none"
          stroke={LINE}
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        <circle cx="40.8" cy="53" r="1.3" fill="#fff" />
        <circle cx="57.8" cy="53" r="1.3" fill="#fff" />
      </g>
      <g transform="translate(9.3 11) scale(.79)">
        <path d="M39 61.5c7 3 15 2 23-4-1 9-7 13.5-12.5 13.500S41 67 39 61.500z" fill="#3d0510" />
        <path
          d="M41 62.300c6 2 13 1 19.5-3l-1 3.7-2.5 4.5-2.2-3.200c-3 1-5.6 1.2-8.3.9L44.5 68l-1.5-3.200z"
          fill="#fff"
        />
        <path d="M37.5 60.500l2 1.500" stroke="#8c2436" strokeWidth="1.6" strokeLinecap="round" />
      </g>
      <path
        d="M29 56c-2-24 6-38 22-38 15 0 22 13 20 38-4-5-6-12-7-20-3 5-7 8-12 9 2-3 2-5 2-8-5 8-13 9-18 11-2 3-4 5-7 8z"
        fill="#fff3f1"
      />
      <path
        d="M41 25c4-3 9-3 13-1M36 33c1-2 2-4 4-5"
        fill="none"
        stroke="#c9b3b8"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <g className="azu-art-bob">
        <path
          d="M46 14.500C35 14 29 11.5 30 9c1-2.5 9-4 19-4"
          fill="none"
          stroke="#ff5a4a"
          strokeWidth="3.6"
          strokeLinecap="round"
        />
        <path
          className="azu-art-flash"
          d="M56 4c9 .5 15 2 15 4.500s-6 5-14 5.5"
          fill="none"
          stroke="#ff5a4a"
          strokeWidth="3.6"
          strokeLinecap="round"
        />
        <path d="M50 17.500l3-1 .5 3z" fill="#ff5a4a" />
      </g>
      {[
        [14, 74, -0.6, 20],
        [84, 82, -2.2, -28],
        [76, 14, -3.6, 34],
      ].map(([x, y, delay, turn]) => (
        <g key={x} className="azu-art-fall" style={{ animationDelay: `${String(delay)}s` }}>
          <path
            transform={`translate(${String(x)} ${String(y)}) rotate(${String(turn)})`}
            d="M0-10c4 4 4 9 2 13l-2-2-2 5C-4 1-4-5 0-10zM0-5v17"
            fill="#0b0306"
            stroke="#ff3b4e"
            strokeWidth="1.4"
          />
        </g>
      ))}
    </>
  ),
};

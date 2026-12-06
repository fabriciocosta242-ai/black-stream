import { memo, useId } from 'react';
import type { AnimeThemeId } from '../lib/visualEffects';

export type BrandLogoSize = 'hero' | 'sidebar' | 'mobile' | 'footer' | 'compact';

interface AnimeBrandLogoProps {
  theme: AnimeThemeId;
  size?: BrandLogoSize;
  className?: string;
}

/**
 * Original anime-inspired BLACK STREAM brand emblems.
 * Each anime theme gives BLACK STREAM its own bespoke 3D typography, contours,
 * color treatments, and universe-inspired decorative accents while preserving
 * exact brand spelling ("BLACK STREAM") and high legibility at every size.
 */
export const AnimeBrandLogo = memo(function AnimeBrandLogo({
  theme,
  size = 'sidebar',
  className = '',
}: AnimeBrandLogoProps) {
  const uid = useId().replace(/:/g, '');

  const sizeClass =
    size === 'hero'
      ? 'h-[72px] sm:h-[90px] lg:h-[108px] w-auto max-w-full'
      : size === 'sidebar'
        ? 'h-[40px] w-auto max-w-[202px]'
        : size === 'mobile'
          ? 'h-[30px] w-auto max-w-[152px]'
          : size === 'footer'
            ? 'h-[28px] w-auto max-w-[154px]'
            : 'h-[28px] w-auto max-w-[162px]';

  if (theme === 'one-piece') {
    const seaGrad = `bs-op-sea-${uid}`;
    const crimsonGrad = `bs-op-crimson-${uid}`;
    const goldGrad = `bs-op-gold-${uid}`;
    const strawGrad = `bs-op-straw-${uid}`;
    const ropeGrad = `bs-op-rope-${uid}`;
    const boneGrad = `bs-op-bone-${uid}`;
    const barGrad = `bs-op-bar-${uid}`;
    const dropShadow = `bs-op-shadow-${uid}`;
    const blueClip = `bs-op-blue-clip-${uid}`;
    const redClip = `bs-op-red-clip-${uid}`;

    /* Custom hand-drawn pirate-anime vector letterforms for BLACK STREAM (zero generic fonts) */
    const blueLettersPath = [
      /* B (88..130) */
      'M88 27 L115 27 C126 27 129 35 129 44 C129 52 125 57 119 60 C128 63 131 70 131 80 C131 91 124 97 113 97 L88 97 L91 90 L91 34 Z M102 38 L102 54 L111 54 C116 54 118 51 118 46 C118 41 116 38 111 38 Z M102 66 L102 86 L112 86 C118 86 120 82 120 76 C120 70 117 66 112 66 Z',
      /* L (136..162) */
      'M136 27 L152 27 L149 34 L149 84 L163 82 L161 97 L135 97 L138 90 L138 34 Z',
      /* A (167..207) */
      'M181 26 L193 26 L207 97 L193 97 L190 81 L184 81 L181 97 L167 97 Z M187 43 L183 69 L191 69 Z',
      /* C (213..251) */
      'M250 34 L245 48 C241 42 237 39 232 39 C226 39 223 47 223 62 C223 77 226 85 233 85 C238 85 242 82 246 76 L251 90 C245 96 238 98 230 98 C219 98 212 85 212 62 C212 39 219 26 231 26 C239 26 245 29 250 34 Z',
      /* K (256..298) */
      'M256 27 L272 27 L269 34 L269 56 L284 27 L298 27 L281 60 L299 97 L283 97 L271 70 L269 74 L269 90 L272 97 L256 97 L259 90 L259 34 Z',
      /* S (321..360) */
      'M358 34 L352 47 C348 41 344 38 339 38 C334 38 332 41 332 45 C332 50 336 52 344 56 C355 61 360 67 360 78 C360 91 351 98 339 98 C330 98 323 94 319 88 L326 76 C330 82 334 85 340 85 C345 85 348 82 348 78 C348 73 344 70 336 66 C326 61 320 55 320 45 C320 33 329 26 341 26 C349 26 355 29 358 34 Z',
      /* R (410..449) */
      'M410 27 L434 27 C445 27 450 35 450 46 C450 56 445 62 437 65 L451 97 L436 97 L425 68 L422 68 L422 90 L425 97 L410 97 L413 90 L413 34 Z M422 38 L422 56 L431 56 C436 56 438 53 438 47 C438 41 436 38 431 38 Z',
      /* E (456..489) */
      'M456 27 L489 27 L486 41 L468 40 L468 55 L484 55 L482 68 L468 68 L468 84 L487 83 L490 97 L456 97 L459 90 L459 34 Z',
      /* A (494..534) */
      'M508 26 L520 26 L534 97 L520 97 L517 81 L511 81 L508 97 L494 97 Z M514 43 L510 69 L518 69 Z',
      /* M (539..588) */
      'M539 27 L554 27 L564 59 L574 27 L589 27 L587 34 L587 97 L574 97 L575 55 L567 82 L561 82 L553 55 L554 97 L539 97 L542 90 L542 34 Z',
    ].join(' ');

    /* Hero Crimson Center Letter "T" (pirate mast / anchor crossbar inspired focal glyph, 362..408) */
    const heroTPath =
      'M362 24 L380 24 L385 15 L390 24 L408 24 L405 41 L393 39 L393 92 L397 101 L373 101 L377 92 L377 39 L365 41 Z';

    /* Braided Golden Pirate Rope sweeping from left crest beneath BLACK STREAM to right anchor */
    const ropePath =
      'M36 94 C78 117, 134 106, 194 118 C258 131, 318 107, 388 120 C456 132, 514 116, 580 118';

    return (
      <span
        data-testid={`anime-brand-logo-one-piece-${size}`}
        data-anime-logo="one-piece"
        data-custom-anime-lettering="true"
        className={`bs-anime-brand-logo bs-anime-brand-logo-one-piece inline-flex items-center shrink-0 select-none ${className}`}
      >
        <svg
          viewBox="0 0 618 146"
          role="img"
          aria-label="BLACK STREAM"
          className={`${sizeClass} overflow-visible`}
          fill="none"
        >
          <title>BLACK STREAM</title>
          <defs>
            <linearGradient id={seaGrad} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#E0F2FE" />
              <stop offset="22%" stopColor="#38BDF8" />
              <stop offset="62%" stopColor="#0284C7" />
              <stop offset="100%" stopColor="#1E3A8A" />
            </linearGradient>
            <linearGradient id={crimsonGrad} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#FEE2E2" />
              <stop offset="24%" stopColor="#F87171" />
              <stop offset="58%" stopColor="#DC2626" />
              <stop offset="100%" stopColor="#7F1D1D" />
            </linearGradient>
            <linearGradient id={goldGrad} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#FEF9C3" />
              <stop offset="45%" stopColor="#FACC15" />
              <stop offset="82%" stopColor="#EA580C" />
              <stop offset="100%" stopColor="#92400E" />
            </linearGradient>
            <linearGradient id={strawGrad} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#FEF08A" />
              <stop offset="55%" stopColor="#FACC15" />
              <stop offset="100%" stopColor="#CA8A04" />
            </linearGradient>
            <linearGradient id={ropeGrad} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#D97706" />
              <stop offset="25%" stopColor="#FACC15" />
              <stop offset="50%" stopColor="#EA580C" />
              <stop offset="78%" stopColor="#FDE047" />
              <stop offset="100%" stopColor="#B45309" />
            </linearGradient>
            <linearGradient id={boneGrad} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#FFFFFF" />
              <stop offset="70%" stopColor="#E2E8F0" />
              <stop offset="100%" stopColor="#94A3B8" />
            </linearGradient>
            <linearGradient id={barGrad} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#0EA5E9" />
              <stop offset="50%" stopColor="#7DD3FC" />
              <stop offset="100%" stopColor="#0284C7" />
            </linearGradient>
            <filter id={dropShadow} x="-6%" y="-10%" width="114%" height="128%">
              <feDropShadow dx="0" dy="4" stdDeviation="3.2" floodColor="#020617" floodOpacity="0.92" />
            </filter>
            <clipPath id={blueClip}>
              <path d={blueLettersPath} fillRule="evenodd" />
            </clipPath>
            <clipPath id={redClip}>
              <path d={heroTPath} />
            </clipPath>
          </defs>

          <g filter={`url(#${dropShadow})`}>
            {/* 1. Twin Monumental Ocean-Blue Anime Title Framing Bars */}
            <g>
              <path
                d="M68 22 L592 22 L600 17 L594 27 L68 27 Z"
                fill={`url(#${barGrad})`}
                stroke="#030712"
                strokeWidth="3.2"
                strokeLinejoin="round"
              />
              <path
                d="M68 101 L574 101 L582 106 L68 106 Z"
                fill={`url(#${barGrad})`}
                stroke="#030712"
                strokeWidth="3.2"
                strokeLinejoin="round"
              />
              {/* Golden Nautical Compass Diamond Divider Pips between BLACK & STREAM */}
              <polygon
                points="310,16 316,24 310,32 304,24"
                fill={`url(#${goldGrad})`}
                stroke="#030712"
                strokeWidth="2.4"
              />
              <polygon
                points="310,96 316,104 310,112 304,104"
                fill={`url(#${goldGrad})`}
                stroke="#030712"
                strokeWidth="2.4"
              />
            </g>

            {/* 2. Integrated Nautical Anchor Hook extending seamlessly from the right leg of M */}
            <g>
              {/* Anchor 3D dark extrusion */}
              <g transform="translate(3 4.5)">
                <path
                  d="M581 88 L581 119 M569 97 L593 97 M561 108 C566 125, 596 125, 601 108"
                  stroke="#020617"
                  strokeWidth="12"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </g>
              {/* Anchor metallic azure shank, cross-stock & barbed flukes */}
              <path
                d="M581 88 L581 119 M569 97 L593 97 M561 108 C566 125, 596 125, 601 108"
                stroke="#030712"
                strokeWidth="11"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M581 88 L581 119 M569 97 L593 97 M561 108 C566 125, 596 125, 601 108"
                stroke={`url(#${seaGrad})`}
                strokeWidth="5.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {/* Sharp barbed anchor arrow-flukes */}
              <polygon
                points="556,102 570,105 559,116"
                fill={`url(#${seaGrad})`}
                stroke="#030712"
                strokeWidth="2.6"
                strokeLinejoin="round"
              />
              <polygon
                points="606,102 592,105 603,116"
                fill={`url(#${seaGrad})`}
                stroke="#030712"
                strokeWidth="2.6"
                strokeLinejoin="round"
              />
              {/* Gold shackle ring & finial rivet */}
              <circle
                cx="581"
                cy="120"
                r="6.2"
                fill="#07162E"
                stroke={`url(#${goldGrad})`}
                strokeWidth="3.2"
              />
              <circle cx="581" cy="97" r="3.4" fill="#FEF08A" stroke="#030712" strokeWidth="1.6" />
            </g>

            {/* 3. Braided Golden Pirate Ship's Rope weaving across the entire title base */}
            <g>
              {/* Left frayed rope tail */}
              <path
                d="M36 94 C24 100, 18 110, 12 116"
                stroke="#050814"
                strokeWidth="9.5"
                strokeLinecap="round"
              />
              <path
                d="M36 94 C24 100, 18 110, 12 116"
                stroke={`url(#${ropeGrad})`}
                strokeWidth="5.5"
                strokeLinecap="round"
              />
              {/* Main sweeping rope coil */}
              <path
                d={ropePath}
                stroke="#040711"
                strokeWidth="12.5"
                strokeLinecap="round"
              />
              <path
                d={ropePath}
                stroke={`url(#${ropeGrad})`}
                strokeWidth="7.4"
                strokeLinecap="round"
              />
              {/* Braided twist hatching */}
              <path
                d={ropePath}
                stroke="#78350F"
                strokeWidth="6.4"
                strokeDasharray="4.5 6.5"
                strokeLinecap="butt"
                opacity="0.88"
              />
              <path
                d={ropePath}
                stroke="#FEF08A"
                strokeWidth="1.7"
                strokeDasharray="6 5"
                strokeLinecap="round"
                opacity="0.82"
              />
              {/* Rope knot looped cleanly on the anchor ring */}
              <ellipse
                cx="581"
                cy="119"
                rx="7.5"
                ry="5"
                transform="rotate(-18 581 119)"
                fill={`url(#${goldGrad})`}
                stroke="#040711"
                strokeWidth="2.6"
              />
            </g>

            {/* 4. Heavy 3D Block Extrusion Behind Custom Letterforms */}
            <g transform="translate(3.6 5.4)">
              <path
                d={blueLettersPath}
                fillRule="evenodd"
                fill="#071936"
                stroke="#02050E"
                strokeWidth="11.5"
                strokeLinejoin="round"
                paintOrder="stroke fill"
              />
              <path
                d={heroTPath}
                fill="#450A0A"
                stroke="#02050E"
                strokeWidth="11.5"
                strokeLinejoin="round"
                paintOrder="stroke fill"
              />
            </g>

            {/* 5. Outer Luminous Gold/Sky Rim Contour for Instant Contrast on Dark Scenes */}
            <path
              d={blueLettersPath}
              fillRule="evenodd"
              fill="none"
              stroke="rgba(224, 242, 254, 0.34)"
              strokeWidth="10"
              strokeLinejoin="round"
            />
            <path
              d={heroTPath}
              fill="none"
              stroke="rgba(254, 240, 138, 0.48)"
              strokeWidth="10"
              strokeLinejoin="round"
            />

            {/* 6. Main Custom-Drawn Ocean-Blue Pirate Letters (B L A C K  S R E A M) */}
            <path
              d={blueLettersPath}
              fillRule="evenodd"
              fill={`url(#${seaGrad})`}
              stroke="#030712"
              strokeWidth="7.4"
              strokeLinejoin="round"
              paintOrder="stroke fill"
            />
            {/* Crisp Anime Cel-Shaded Top Specular Sheen & Bottom Depth Rim clipped inside letters */}
            <g clipPath={`url(#${blueClip})`} pointerEvents="none">
              <path
                d="M82 24 L596 24 L596 50 C466 58, 226 44, 82 54 Z"
                fill="rgba(255, 255, 255, 0.28)"
              />
              <path
                d="M82 82 L596 82 L596 102 L82 102 Z"
                fill="rgba(6, 20, 56, 0.36)"
              />
              <path
                d={blueLettersPath}
                fillRule="evenodd"
                fill="none"
                stroke="rgba(224, 242, 254, 0.55)"
                strokeWidth="1.8"
              />
            </g>

            {/* 7. Hero Blazing Crimson Center Letter "T" with Gold Pirate Mast Rivets */}
            <path
              d={heroTPath}
              fill={`url(#${crimsonGrad})`}
              stroke="#030712"
              strokeWidth="7.6"
              strokeLinejoin="round"
              paintOrder="stroke fill"
            />
            <g clipPath={`url(#${redClip})`} pointerEvents="none">
              <path
                d="M358 14 L412 14 L412 46 C396 50, 372 42, 358 48 Z"
                fill="rgba(255, 255, 255, 0.28)"
              />
              <path
                d="M358 84 L412 84 L412 104 L358 104 Z"
                fill="rgba(69, 10, 10, 0.42)"
              />
            </g>
            {/* Golden Compass Star & Mast Guard Stud on Hero T */}
            <path
              d="M385 27 L387.6 32.4 L393 35 L387.6 37.6 L385 43 L382.4 37.6 L377 35 L382.4 32.4 Z"
              fill="#FEF08A"
              stroke="#7C2D12"
              strokeWidth="1.2"
            />

            {/* 8. Original Left Integrated Straw-Hat Pirate Compass-Skull Medallion Crest */}
            <g transform="translate(45 60)">
              {/* Crossed Pirate Bones behind medallion */}
              <g stroke="#030712" strokeWidth="3.2" strokeLinejoin="round">
                <g transform="rotate(42)">
                  <rect x="-41" y="-4.6" width="82" height="9.2" rx="4.5" fill={`url(#${boneGrad})`} />
                  <circle cx="-41" cy="-4.5" r="4.6" fill={`url(#${boneGrad})`} />
                  <circle cx="-41" cy="4.5" r="4.6" fill={`url(#${boneGrad})`} />
                  <circle cx="41" cy="-4.5" r="4.6" fill={`url(#${boneGrad})`} />
                  <circle cx="41" cy="4.5" r="4.6" fill={`url(#${boneGrad})`} />
                </g>
                <g transform="rotate(-42)">
                  <rect x="-41" y="-4.6" width="82" height="9.2" rx="4.5" fill={`url(#${boneGrad})`} />
                  <circle cx="-41" cy="-4.5" r="4.6" fill={`url(#${boneGrad})`} />
                  <circle cx="-41" cy="4.5" r="4.6" fill={`url(#${boneGrad})`} />
                  <circle cx="41" cy="-4.5" r="4.6" fill={`url(#${boneGrad})`} />
                  <circle cx="41" cy="4.5" r="4.6" fill={`url(#${boneGrad})`} />
                </g>
              </g>

              {/* Grand Line Ocean-Blue Outer Compass Ring */}
              <circle
                cx="0"
                cy="4"
                r="30"
                fill="#061630"
                stroke="#030712"
                strokeWidth="5.4"
              />
              <circle
                cx="0"
                cy="4"
                r="26"
                fill="none"
                stroke={`url(#${seaGrad})`}
                strokeWidth="6.2"
              />
              <circle
                cx="0"
                cy="4"
                r="21"
                fill="#081326"
                stroke="#030712"
                strokeWidth="2.4"
              />

              {/* Original Cheerful Buccaneer Skull Silhouette inside Ring */}
              <g transform="translate(0 5)">
                <path
                  d="M-17 -3 C-17 -16, 17 -16, 17 -3 C17 4, 13 8, 10 10 L10 17 C10 21, 5 23, 0 23 C-5 23, -10 21, -10 17 L-10 10 C-13 8, -17 4, -17 -3 Z"
                  fill={`url(#${boneGrad})`}
                  stroke="#030712"
                  strokeWidth="3"
                  strokeLinejoin="round"
                />
                {/* Bold expressive eyes & nose */}
                <ellipse cx="-6.8" cy="1.5" rx="4.4" ry="5" fill="#050814" />
                <ellipse cx="6.8" cy="1.5" rx="4.4" ry="5" fill="#050814" />
                <circle cx="-5.6" cy="0.2" r="1.2" fill="#E0F2FE" />
                <circle cx="8" cy="0.2" r="1.2" fill="#E0F2FE" />
                <polygon points="0,5.2 -2.2,9.2 2.2,9.2" fill="#050814" />
                {/* Classic adventure toothy grin */}
                <path
                  d="M-8.2 13.8 Q0 17.5 8.2 13.8"
                  stroke="#050814"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                />
                <path
                  d="M-4.2 12.2 L-4.2 18.8 M0 12.8 L0 19.6 M4.2 12.2 L4.2 18.8"
                  stroke="#050814"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                />
              </g>

              {/* Jaunty Illustrated Golden Straw Hat towering dynamically above top bar */}
              <g transform="translate(0 -15) rotate(-5)">
                {/* Wide curved brim */}
                <ellipse
                  cx="0"
                  cy="5"
                  rx="36"
                  ry="8.4"
                  fill={`url(#${strawGrad})`}
                  stroke="#030712"
                  strokeWidth="3.2"
                />
                {/* Dome crown */}
                <path
                  d="M-21.5 3.6 C-21.5 -23, 21.5 -23, 21.5 3.6 Z"
                  fill={`url(#${strawGrad})`}
                  stroke="#030712"
                  strokeWidth="3.2"
                  strokeLinejoin="round"
                />
                {/* Woven straw ink hatch accents */}
                <path
                  d="M-12 -10 L-9 -5 M-2 -13 L0 -7 M8 -11 L11 -5 M-16 -2 L-13 1"
                  stroke="#92400E"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  opacity="0.72"
                />
                {/* Blazing Crimson Hat Ribbon */}
                <path
                  d="M-21 -1 Q0 4.8 21 -1 L21.4 4.8 Q0 10.6 -21.4 4.8 Z"
                  fill="#DC2626"
                  stroke="#030712"
                  strokeWidth="2.2"
                  strokeLinejoin="round"
                />
                {/* Specular glint on crown */}
                <path
                  d="M-13 -11 Q-5 -16 4 -14"
                  stroke="#FEFCE8"
                  strokeWidth="2.1"
                  strokeLinecap="round"
                  opacity="0.85"
                />
              </g>
            </g>
          </g>
        </svg>
      </span>
    );
  }

  if (theme === 'demon-slayer') {
    const brushIvoryGrad = `bs-ds-ivory-${uid}`;
    const brushEdgeShadeGrad = `bs-ds-shade-${uid}`;
    const dsShadow = `bs-ds-shadow-${uid}`;
    const blackClip = `bs-ds-black-clip-${uid}`;
    const streamClip = `bs-ds-stream-clip-${uid}`;

    /* Authentic Kimetsu no Yaiba Japanese brush-calligraphy (fude / woodblock) vector letterforms for "BLACK"
       — angled 45deg uchikomi brush entries, heavy vertical stems, tapered harai sweeps, zero generic fonts or invented emblems */
    const dsBlackPath = [
      /* B (18..72) — bold brush-entry vertical stem, chiselled double counters with calligraphic shoulder flare */
      'M16 17 L28 13 C42 13, 57 14, 65 20 C72 25, 73 35, 69 44 C66 49, 61 52, 56 54 C65 56, 73 63, 72 76 C71 88, 61 95, 45 95 L18 95 L22 86 L22 25 Z M36 25 L36 47 L48 47 C54 47, 57 43, 57 36 C57 29, 53 25, 47 25 Z M36 58 L36 83 L49 83 C56 83, 59 79, 59 71 C59 63, 55 58, 48 58 Z',
      /* L (82..126) — downward kaisho brush stem with decisive horizontal harai sweep & flicked tome foot */
      'M80 17 L98 13 L95 25 L95 81 C105 81, 115 79, 127 75 L122 95 L79 95 L83 85 L83 26 Z',
      /* A (131..188) — sweeping twin calligraphy strokes meeting at an angled brush apex & tapered crossbar */
      'M154 13 L169 13 L189 95 L171 95 L165 73 L151 73 L145 95 L129 95 Z M159 33 L153 61 L163 61 Z',
      /* C (195..245) — dramatic crescent brush arc with sharp flared upper entry & swept lower tail */
      'M245 21 L237 37 C231 30, 224 27, 217 28 C210 29, 206 39, 206 54 C206 70, 211 80, 219 81 C226 82, 232 78, 238 70 L246 86 C238 94, 228 97, 215 97 C199 97, 191 81, 191 54 C191 28, 200 13, 218 13 C229 13, 238 15, 245 21 Z',
      /* K (254..308) — commanding ink pillar with razor-sharp diagonal brush cuts */
      'M253 17 L271 13 L268 25 L268 49 L288 15 L307 14 L283 52 L309 95 L290 95 L273 63 L268 70 L268 86 L272 95 L252 95 L256 85 L256 26 Z',
    ].join(' ');

    /* Authentic Kimetsu no Yaiba Japanese brush-calligraphy vector letterforms for "STREAM" */
    const dsStreamPath = [
      /* S (330..380) — sinuous brush spine with crisp flared terminals */
      'M378 21 L370 36 C364 30, 357 26, 351 27 C345 28, 342 31, 343 36 C344 41, 350 44, 360 49 C372 54, 381 62, 380 75 C379 89, 367 97, 350 97 C339 97, 330 92, 324 84 L334 70 C339 78, 345 82, 353 82 C360 82, 365 78, 365 72 C365 66, 359 63, 349 58 C336 53, 329 45, 330 33 C331 20, 342 13, 356 13 C365 13, 373 16, 378 21 Z',
      /* T (386..438) — arched Japanese brush lintel with decisive central vertical stroke */
      'M385 18 C402 13, 423 13, 440 18 L434 33 C426 30, 421 29, 418 29 L418 85 L422 95 L402 95 L405 85 L405 29 C400 29, 394 31, 389 34 Z',
      /* R (445..498) — powerful vertical brush stroke, rounded ink bowl & sweeping diagonal leg */
      'M444 17 L462 13 C476 13, 488 15, 493 23 C497 29, 498 40, 494 49 C491 55, 486 59, 479 61 L499 95 L480 95 L465 64 L460 64 L460 85 L464 95 L443 95 L447 85 L447 26 Z M460 26 L460 52 L473 52 C479 52, 482 47, 482 39 C482 31, 479 26, 472 26 Z',
      /* E (505..548) — crisp calligraphic spine with tapered horizontal brush bars */
      'M504 17 L548 14 L543 29 L520 29 L520 48 L539 46 L536 61 L520 61 L520 81 L545 79 L548 95 L503 95 L507 85 L507 26 Z',
      /* A (552..608) — matching peaked calligraphic apex */
      'M574 13 L589 13 L609 95 L591 95 L585 73 L571 73 L565 95 L549 95 Z M579 33 L573 61 L583 61 Z',
      /* M (612..678) — bold double-pillar brush strokes framing a razor-sharp central valley */
      'M612 17 L630 14 L645 53 L660 14 L678 17 L674 27 L674 95 L658 95 L659 46 L649 78 L641 78 L631 46 L632 95 L612 95 L616 85 L616 26 Z',
    ].join(' ');

    return (
      <span
        data-testid={`anime-brand-logo-demon-slayer-${size}`}
        data-anime-logo="demon-slayer"
        data-custom-anime-lettering="true"
        className={`bs-anime-brand-logo bs-anime-brand-logo-demon-slayer inline-flex items-center shrink-0 select-none ${className}`}
      >
        <svg
          viewBox="0 0 694 112"
          role="img"
          aria-label="BLACK STREAM"
          className={`${sizeClass} overflow-visible`}
          fill="none"
        >
          <title>BLACK STREAM</title>
          <defs>
            {/* Authentic Kimetsu no Yaiba stark ivory-white sumi-e paper ink tone */}
            <linearGradient id={brushIvoryGrad} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#FFFFFF" />
              <stop offset="48%" stopColor="#F5F1E8" />
              <stop offset="86%" stopColor="#E4DDD1" />
              <stop offset="100%" stopColor="#CFC6B8" />
            </linearGradient>
            {/* Subtle bottom ink weight shading inside strokes */}
            <linearGradient id={brushEdgeShadeGrad} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="rgba(255, 255, 255, 0.24)" />
              <stop offset="55%" stopColor="rgba(255, 255, 255, 0)" />
              <stop offset="100%" stopColor="rgba(24, 18, 16, 0.26)" />
            </linearGradient>
            <filter id={dsShadow} x="-6%" y="-12%" width="112%" height="128%">
              <feDropShadow dx="0" dy="3.5" stdDeviation="2.6" floodColor="#020204" floodOpacity="0.96" />
              <feDropShadow dx="0" dy="0" stdDeviation="3.4" floodColor="#991B1B" floodOpacity="0.38" />
            </filter>
            <clipPath id={blackClip}>
              <path d={dsBlackPath} fillRule="evenodd" />
            </clipPath>
            <clipPath id={streamClip}>
              <path d={dsStreamPath} fillRule="evenodd" />
            </clipPath>
          </defs>

          <g filter={`url(#${dsShadow})`}>
            {/* 1. Grounded Deep Sumi-e Ink Depth Shadow */}
            <g transform="translate(2.5 4.2)">
              <path
                d={dsBlackPath}
                fillRule="evenodd"
                fill="#040406"
                stroke="#040406"
                strokeWidth="12.5"
                strokeLinejoin="round"
                paintOrder="stroke fill"
              />
              <path
                d={dsStreamPath}
                fillRule="evenodd"
                fill="#040406"
                stroke="#040406"
                strokeWidth="12.5"
                strokeLinejoin="round"
                paintOrder="stroke fill"
              />
            </g>

            {/* 2. Subtle Deep Crimson-Vermilion Outer Rim Echo (official Kimetsu title accent) */}
            <path
              d={dsBlackPath}
              fillRule="evenodd"
              fill="none"
              stroke="rgba(185, 28, 28, 0.55)"
              strokeWidth="12.2"
              strokeLinejoin="round"
            />
            <path
              d={dsStreamPath}
              fillRule="evenodd"
              fill="none"
              stroke="rgba(185, 28, 28, 0.55)"
              strokeWidth="12.2"
              strokeLinejoin="round"
            />

            {/* 3. Commanding Jet-Black Sumi-e Outline + Ivory Brush-Calligraphy Fill: BLACK */}
            <path
              d={dsBlackPath}
              fillRule="evenodd"
              fill={`url(#${brushIvoryGrad})`}
              stroke="#050507"
              strokeWidth="9.2"
              strokeLinejoin="round"
              paintOrder="stroke fill"
            />
            <g clipPath={`url(#${blackClip})`} pointerEvents="none">
              <rect x="10" y="10" width="306" height="92" fill={`url(#${brushEdgeShadeGrad})`} />
              {/* Subtle organic sumi-e ink hairline streaks across stroke terminals */}
              <path
                d="M22 24 L27 22 M95 85 L122 79 M163 24 L173 66 M206 38 L206 72 M268 48 L295 21"
                stroke="rgba(18, 14, 14, 0.16)"
                strokeWidth="1.25"
                strokeLinecap="round"
              />
            </g>

            {/* 4. Commanding Jet-Black Sumi-e Outline + Ivory Brush-Calligraphy Fill: STREAM */}
            <path
              d={dsStreamPath}
              fillRule="evenodd"
              fill={`url(#${brushIvoryGrad})`}
              stroke="#050507"
              strokeWidth="9.2"
              strokeLinejoin="round"
              paintOrder="stroke fill"
            />
            <g clipPath={`url(#${streamClip})`} pointerEvents="none">
              <rect x="320" y="10" width="366" height="92" fill={`url(#${brushEdgeShadeGrad})`} />
              <path
                d="M343 34 L369 68 M394 23 L431 21 M460 36 L488 86 M520 30 L520 82 M582 26 L594 82 M628 24 L645 64"
                stroke="rgba(18, 14, 14, 0.16)"
                strokeWidth="1.25"
                strokeLinecap="round"
              />
            </g>
          </g>
        </svg>
      </span>
    );
  }

  /* ---- CHAINSAW MAN — Bespoke Hand-Cut Manga Typography ("BLACK STREAM") Inspired Directly by Official Title Lettering ---- */
  if (theme === 'chainsaw-man') {
    const crimsonFillGrad = `bs-csm-crimson-${uid}`;
    const edgeHighlightGrad = `bs-csm-highlight-${uid}`;
    const bloodDropShadow = `bs-csm-shadow-${uid}`;
    const blackClip = `bs-csm-black-clip-${uid}`;
    const streamClip = `bs-csm-stream-clip-${uid}`;

    /* Hand-cut jagged uppercase display paths for "BLACK" (x: 14..264, y: 14..93) — angular saw-notched manga strokes */
    const csmBlackPath = [
      /* B (14..59) — heavy angular spine, dual open vaults, sharp notched corners */
      'M16 17 L46 15 L57 24 L56 44 L47 51 L58 59 L59 81 L46 92 L15 92 L17 64 L14 55 L17 44 Z M29 28 L29 44 L41 44 L44 39 L44 31 L40 28 Z M29 59 L29 80 L43 80 L46 75 L46 64 L42 59 Z',
      /* L (67..103) — raw slashed vertical stem + jagged protruding foot */
      'M69 18 L84 16 L82 44 L84 52 L81 76 L103 73 L99 92 L67 92 L70 61 L68 48 Z',
      /* A (107..157) — dynamic tilted peak with saw-cut legs & wide open triangular counter */
      'M128 14 L142 15 L157 92 L141 92 L137 74 L122 74 L118 92 L106 92 L117 48 L115 41 Z M133 34 L125 62 L138 62 Z',
      /* C (163..207) — chiseled angular crescent with sharp diagonal terminals */
      'M205 24 L196 39 L185 30 L177 35 L176 72 L185 78 L197 70 L207 84 L194 93 L172 92 L163 75 L165 32 L176 16 L195 16 Z',
      /* K (214..264) — jagged stem + violent slashing diagonal arms */
      'M215 16 L230 15 L228 47 L247 16 L263 18 L240 54 L264 92 L246 92 L231 64 L228 69 L228 92 L214 92 L216 56 L214 48 Z',
    ].join(' ');

    /* Hand-cut jagged uppercase display paths for "STREAM" (x: 291..592, y: 14..93) */
    const csmStreamPath = [
      /* S (291..335) — sharp diagonal saw-cut manga S */
      'M333 24 L323 37 L313 29 L306 33 L307 43 L325 53 L335 66 L331 85 L315 93 L296 90 L291 78 L301 67 L311 77 L320 74 L319 65 L302 55 L293 43 L297 23 L314 15 L328 18 Z',
      /* T (340..384) — tilted razor crossbar + tapered jagged stem */
      'M340 18 L384 15 L380 33 L369 31 L366 92 L351 92 L354 58 L352 48 L354 32 L342 34 Z',
      /* R (390..438) — heavy angled vault with open counter & slashing kick leg */
      'M391 16 L421 15 L434 25 L433 48 L422 57 L438 92 L422 92 L409 62 L405 62 L405 92 L390 92 L392 56 L390 48 Z M405 28 L405 47 L418 47 L421 42 L421 32 L417 28 Z',
      /* E (444..484) — notched spine + three slashed crimson arms */
      'M445 17 L484 16 L480 32 L460 32 L460 47 L477 46 L475 61 L460 61 L460 77 L483 76 L481 92 L444 92 L446 58 L444 49 Z',
      /* A (488..536) — fierce tilted apex matching BLACK A with clean open counter */
      'M509 14 L523 15 L537 92 L522 92 L518 74 L503 74 L499 92 L487 92 L498 48 L496 41 Z M514 34 L506 62 L519 62 Z',
      /* M (542..592) — bold jagged double peaks */
      'M543 16 L558 15 L567 49 L577 15 L592 16 L589 92 L575 92 L577 44 L570 72 L564 72 L557 44 L558 92 L542 92 L544 55 L542 47 Z',
    ].join(' ');

    return (
      <span
        data-testid={`anime-brand-logo-chainsaw-man-${size}`}
        data-anime-logo="chainsaw-man"
        data-custom-anime-lettering="true"
        className={`bs-anime-brand-logo bs-anime-brand-logo-chainsaw-man inline-flex items-center shrink-0 select-none ${className}`}
      >
        <svg
          viewBox="0 0 604 108"
          role="img"
          aria-label="BLACK STREAM"
          className={`${sizeClass} overflow-visible`}
          fill="none"
        >
          <title>BLACK STREAM</title>
          <defs>
            {/* Visceral Chainsaw Man Crimson Title Gradient */}
            <linearGradient id={crimsonFillGrad} x1="0%" y1="0%" x2="4%" y2="100%">
              <stop offset="0%" stopColor="#F43F3F" />
              <stop offset="32%" stopColor="#DC2626" />
              <stop offset="70%" stopColor="#B91C1C" />
              <stop offset="100%" stopColor="#7F1D1D" />
            </linearGradient>

            {/* Subtle Top Blade-Edge Specular Glint */}
            <linearGradient id={edgeHighlightGrad} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#FECACA" stopOpacity="0.45" />
              <stop offset="34%" stopColor="#EF4444" stopOpacity="0.08" />
              <stop offset="100%" stopColor="#090405" stopOpacity="0.28" />
            </linearGradient>

            {/* Hard Manga Poster Drop Shadow */}
            <filter id={bloodDropShadow} x="-6%" y="-10%" width="114%" height="126%">
              <feDropShadow dx="3.2" dy="4.2" stdDeviation="1.6" floodColor="#040203" floodOpacity="0.96" />
              <feDropShadow dx="0" dy="0" stdDeviation="3.4" floodColor="#DC2626" floodOpacity="0.28" />
            </filter>

            <clipPath id={blackClip}>
              <path d={csmBlackPath} fillRule="evenodd" />
            </clipPath>
            <clipPath id={streamClip}>
              <path d={csmStreamPath} fillRule="evenodd" />
            </clipPath>
          </defs>

          <g filter={`url(#${bloodDropShadow})`}>
            {/* 1. Deep Extruded Ink Backplate (Raw Manga Print Depth) */}
            <g transform="translate(3.2, 4.2)">
              <path
                d={csmBlackPath}
                fill="#070304"
                fillRule="evenodd"
                stroke="#070304"
                strokeWidth="7.5"
                strokeLinejoin="miter"
                strokeMiterlimit="3"
              />
              <path
                d={csmStreamPath}
                fill="#070304"
                fillRule="evenodd"
                stroke="#070304"
                strokeWidth="7.5"
                strokeLinejoin="miter"
                strokeMiterlimit="3"
              />
            </g>

            {/* 2. Heavy Jet-Black Outer Ink Contour */}
            <path
              d={csmBlackPath}
              fill="#090405"
              fillRule="evenodd"
              stroke="#090405"
              strokeWidth="8.2"
              strokeLinejoin="miter"
              strokeMiterlimit="3"
            />
            <path
              d={csmStreamPath}
              fill="#090405"
              fillRule="evenodd"
              stroke="#090405"
              strokeWidth="8.2"
              strokeLinejoin="miter"
              strokeMiterlimit="3"
            />

            {/* 3. Primary Visceral Crimson Letter Fill ("BLACK" + "STREAM") */}
            <path d={csmBlackPath} fill={`url(#${crimsonFillGrad})`} fillRule="evenodd" />
            <path d={csmStreamPath} fill={`url(#${crimsonFillGrad})`} fillRule="evenodd" />

            {/* 4. Subtle Raw Diagonal Slash Grain & Edge Contrast Inside Letters (Never Obstructing Readability) */}
            <g clipPath={`url(#${blackClip})`} pointerEvents="none">
              <rect x="10" y="12" width="260" height="84" fill={`url(#${edgeHighlightGrad})`} />
              <path
                d="M12 68 L268 48 L268 53 L12 73 Z"
                fill="#450A0A"
                opacity="0.34"
              />
            </g>
            <g clipPath={`url(#${streamClip})`} pointerEvents="none">
              <rect x="288" y="12" width="310" height="84" fill={`url(#${edgeHighlightGrad})`} />
              <path
                d="M288 64 L596 44 L596 49 L288 69 Z"
                fill="#450A0A"
                opacity="0.34"
              />
            </g>

            {/* 5. Crisp Inner Rim Definition */}
            <path
              d={csmBlackPath}
              fill="none"
              fillRule="evenodd"
              stroke="#FCA5A5"
              strokeOpacity="0.32"
              strokeWidth="1.15"
              strokeLinejoin="miter"
            />
            <path
              d={csmStreamPath}
              fill="none"
              fillRule="evenodd"
              stroke="#FCA5A5"
              strokeOpacity="0.32"
              strokeWidth="1.15"
              strokeLinejoin="miter"
            />
          </g>
        </svg>
      </span>
    );
  }

  /* ---- BLACK CLOVER — Rebuilt Black Bulls (Touros Negros) Premium 3D Emblem & Black/Gold Custom Logo ("BLACK STREAM") ---- */
  if (theme === 'black-clover') {
    const obsidianFaceGrad = `bs-bc-obsidian-${uid}`;
    const goldRimGrad = `bs-bc-gold-rim-${uid}`;
    const goldBevelGrad = `bs-bc-gold-bevel-${uid}`;
    const goldBarGrad = `bs-bc-gold-bar-${uid}`;
    const crestFillGrad = `bs-bc-crest-fill-${uid}`;
    const emblemShadow = `bs-bc-emblem-shadow-${uid}`;
    const blackClip = `bs-bc-black-clip-${uid}`;
    const streamClip = `bs-bc-stream-clip-${uid}`;

    /* Custom hand-drawn chiseled Black Bulls black-and-gold vector letterforms for "BLACK" (x: 116..348, y: 24..94) */
    const bcBlackPath = [
      /* B (116..158) — authoritative knightly chiseled spurs & open dual vaults */
      'M116 24 L144 24 C153 24 157 31 157 41 C157 48 153 54 146 57 C154 60 158 67 158 76 C158 87 151 94 140 94 L116 94 L119 86 L119 32 Z M130 35 L130 52 L140 52 C144 52 146 49 146 44 C146 39 144 35 140 35 Z M130 63 L130 83 L141 83 C145 83 147 79 147 73 C147 67 145 63 141 63 Z',
      /* L (166..198) — forged bevel foot spur */
      'M166 24 L182 24 L180 32 L180 81 L198 79 L195 94 L166 94 L169 86 L169 32 Z',
      /* A (204..252) — sharp regal spire apex with wide open triangular counter */
      'M221 22 L235 22 L252 94 L237 94 L233 77 L223 77 L219 94 L204 94 Z M228 38 L221 65 L235 65 Z',
      /* C (259..297) — carved heraldic crescent with crisp terminals */
      'M296 31 L290 45 C286 39 282 36 277 36 C271 36 269 44 269 59 C269 74 271 82 278 82 C283 82 287 79 291 73 L297 87 C291 93 284 95 276 95 C264 95 258 82 258 59 C258 36 264 23 277 23 C285 23 291 26 296 31 Z',
      /* K (305..348) — angular bull-horn diagonal arms */
      'M305 24 L321 24 L318 32 L318 53 L333 24 L348 24 L330 57 L348 94 L332 94 L320 67 L318 71 L318 86 L321 94 L305 94 L308 86 L308 32 Z',
    ].join(' ');

    /* Custom hand-drawn chiseled Black Bulls black-and-gold vector letterforms for "STREAM" (x: 374..646, y: 24..94) */
    const bcStreamPath = [
      /* S (374..413) */
      'M411 31 L405 44 C401 39 397 36 392 36 C388 36 386 38 386 42 C386 47 390 50 398 54 C408 59 413 65 413 75 C413 88 404 95 392 95 C384 95 377 91 373 85 L380 72 C384 79 388 82 393 82 C398 82 400 79 400 75 C400 71 396 68 389 64 C380 59 374 53 374 43 C374 31 382 23 394 23 C402 23 408 26 411 31 Z',
      /* T (419..459) — broad heraldic crossbar */
      'M419 24 L459 24 L456 39 L446 37 L446 86 L449 94 L429 94 L432 86 L432 37 L422 39 Z',
      /* R (465..507) — open upper bowl & strong diagonal leg */
      'M465 24 L490 24 C500 24 505 32 505 43 C505 52 501 59 493 62 L507 94 L492 94 L481 66 L478 66 L478 86 L481 94 L465 94 L468 86 L468 32 Z M478 35 L478 54 L487 54 C492 54 494 51 494 45 C494 39 492 35 487 35 Z',
      /* E (514..548) */
      'M514 24 L548 24 L544 38 L527 38 L527 53 L542 53 L540 65 L527 65 L527 81 L545 80 L548 94 L514 94 L517 86 L517 32 Z',
      /* A (554..602) — wide open triangular counter */
      'M571 22 L585 22 L602 94 L587 94 L583 77 L573 77 L569 94 L554 94 Z M578 38 L571 65 L585 65 Z',
      /* M (608..658) */
      'M608 24 L623 24 L633 55 L643 24 L658 24 L655 32 L655 94 L642 94 L643 52 L636 78 L630 78 L623 52 L624 94 L608 94 L611 86 L611 32 Z',
    ].join(' ');

    return (
      <span
        data-testid={`anime-brand-logo-black-clover-${size}`}
        data-anime-logo="black-clover"
        data-black-bulls-emblem="true"
        data-custom-anime-lettering="true"
        className={`bs-anime-brand-logo bs-anime-brand-logo-black-clover inline-flex items-center shrink-0 select-none ${className}`}
      >
        <svg
          viewBox="0 0 672 124"
          role="img"
          aria-label="BLACK STREAM"
          className={`${sizeClass} overflow-visible`}
          fill="none"
        >
          <title>BLACK STREAM</title>
          <defs>
            {/* Obsidian carved face gradient */}
            <linearGradient id={obsidianFaceGrad} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#35231E" />
              <stop offset="32%" stopColor="#1D1010" />
              <stop offset="70%" stopColor="#0E0707" />
              <stop offset="100%" stopColor="#211610" />
            </linearGradient>

            {/* Black Bulls Signature Metallic Champagne Gold */}
            <linearGradient id={goldRimGrad} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#FCF3D6" />
              <stop offset="28%" stopColor="#E6CF96" />
              <stop offset="60%" stopColor="#C4A460" />
              <stop offset="86%" stopColor="#94763E" />
              <stop offset="100%" stopColor="#DEC78D" />
            </linearGradient>

            {/* Diagonal Brushed Metallic Gold Bevel */}
            <linearGradient id={goldBevelGrad} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#FCF3D6" />
              <stop offset="38%" stopColor="#DEC78D" />
              <stop offset="74%" stopColor="#AE9050" />
              <stop offset="100%" stopColor="#7C6335" />
            </linearGradient>

            {/* Horizontal Forged Gold Accent Rule */}
            <linearGradient id={goldBarGrad} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#816E4F" />
              <stop offset="22%" stopColor="#DEC78D" />
              <stop offset="50%" stopColor="#FAF0CF" />
              <stop offset="78%" stopColor="#DEC78D" />
              <stop offset="100%" stopColor="#816E4F" />
            </linearGradient>

            {/* Deep Obsidian Bull Emblem Interior */}
            <linearGradient id={crestFillGrad} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#2A1515" />
              <stop offset="45%" stopColor="#190B0B" />
              <stop offset="100%" stopColor="#0D0606" />
            </linearGradient>

            {/* 3D Emblem Drop Shadow */}
            <filter id={emblemShadow} x="-10%" y="-14%" width="122%" height="134%">
              <feDropShadow dx="0" dy="3.5" stdDeviation="3.2" floodColor="#050303" floodOpacity="0.95" />
              <feDropShadow dx="0" dy="0" stdDeviation="2.6" floodColor="#DEC78D" floodOpacity="0.22" />
            </filter>

            <clipPath id={blackClip}>
              <path d={bcBlackPath} fillRule="evenodd" />
            </clipPath>
            <clipPath id={streamClip}>
              <path d={bcStreamPath} fillRule="evenodd" />
            </clipPath>
          </defs>

          <g filter={`url(#${emblemShadow})`}>
            {/* 1. Complementary Black Bulls Stylized 3D Bull-Head Emblem (Left Side — Harmoniously Separated from Text) */}
            <g transform="translate(52 62)" data-emblem="black-bulls-head">
              {/* 3D Embossed Metallic Bronze Under-Extrusion */}
              <g transform="translate(0 3)">
                <path
                  d="M-8 -48 L8 -48 C13 -48 15 -41 19 -39 C26 -39 34 -45 41 -39 C48 -33 48 -18 44 -9 C41 -2 34 2 29 -2 C26 -4 25 -1 24 6 C28 10 31 16 28 24 C25 31 19 33 15 36 C14 43 11 49 6 49 L-6 49 C-11 49 -14 43 -15 36 C-19 33 -25 31 -28 24 C-31 16 -28 10 -24 6 C-25 -1 -26 -4 -29 -2 C-34 2 -41 -2 -44 -9 C-48 -18 -48 -33 -41 -39 C-34 -45 -26 -39 -19 -39 C-15 -41 -13 -48 -8 -48 Z"
                  fill="#5A4728"
                  stroke="#080404"
                  strokeWidth="2.8"
                  strokeLinejoin="round"
                />
              </g>

              {/* Outer Metallic Champagne-Gold Double-Bordered Crest Silhouette */}
              <path
                d="M-8 -48 L8 -48 C13 -48 15 -41 19 -39 C26 -39 34 -45 41 -39 C48 -33 48 -18 44 -9 C41 -2 34 2 29 -2 C26 -4 25 -1 24 6 C28 10 31 16 28 24 C25 31 19 33 15 36 C14 43 11 49 6 49 L-6 49 C-11 49 -14 43 -15 36 C-19 33 -25 31 -28 24 C-31 16 -28 10 -24 6 C-25 -1 -26 -4 -29 -2 C-34 2 -41 -2 -44 -9 C-48 -18 -48 -33 -41 -39 C-34 -45 -26 -39 -19 -39 C-15 -41 -13 -48 -8 -48 Z"
                fill={`url(#${goldBevelGrad})`}
                stroke="#0B0606"
                strokeWidth="2.4"
                strokeLinejoin="round"
              />

              {/* Crisp Inner Dark Keyline Echoing the Official Black Bulls Trim */}
              <path
                d="M-6.5 -44.5 L6.5 -44.5 C10.5 -44.5 12.5 -38 17 -36 C24 -36 31.5 -41 37.5 -36 C43.5 -30.5 43.5 -18.5 40.5 -11 C38 -5.5 32.5 -3 28 -6 C24 -8.5 21 -3 20.5 6.5 C24.5 10.5 26.5 16 24 22 C21.5 27.5 16 29.5 12 33 C11.5 39 9 45 4.5 45 L-4.5 45 C-9 45 -11.5 39 -12 33 C-16 29.5 -21.5 27.5 -24 22 C-26.5 16 -24.5 10.5 -20.5 6.5 C-21 -3 -24 -8.5 -28 -6 C-32.5 -3 -38 -5.5 -40.5 -11 C-43.5 -18.5 -43.5 -30.5 -37.5 -36 C-31.5 -41 -24 -36 -17 -36 C-12.5 -38 -10.5 -44.5 -6.5 -44.5 Z"
                fill="none"
                stroke="#1B0D0D"
                strokeWidth="1.35"
                strokeLinejoin="round"
              />

              {/* Stylized Obsidian Bull Head, Sweeping Curved Horns, Crown Tuft & Tapered Snout */}
              <path
                d="M0 -42 L4 -35 L9 -37 L6 -31 C11 -30 14 -29 18 -30 C25 -34 34 -37 39 -31 C43 -25 43 -14 39 -8 C35 -4 29 -5 25 -9 C29 -11 32 -15 31 -19 C30 -22 24 -20 19 -16 C20 -6 20 3 16 11 C13 18 12 27 10 34 C9 39 6 41 2 40 L0 35 L-2 40 C-6 41 -9 39 -10 34 C-12 27 -13 18 -16 11 C-20 3 -20 -6 -19 -16 C-24 -20 -30 -22 -31 -19 C-32 -15 -29 -11 -25 -9 C-29 -5 -35 -4 -39 -8 C-43 -14 -43 -25 -39 -31 C-34 -37 -25 -34 -18 -30 C-14 -29 -11 -30 -6 -31 L-9 -37 L-4 -35 Z"
                fill={`url(#${crestFillGrad})`}
              />

              {/* Golden Cheek / Jaw Collar Tufts Flanking Lower Head */}
              <path
                d="M-15 11 C-20 12 -24 14 -24 18 C-21 18 -20 20 -23 23 C-19 24 -16 22 -13 19 Z"
                fill={`url(#${goldRimGrad})`}
                stroke="#1A0C0C"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
              <path
                d="M15 11 C20 12 24 14 24 18 C21 18 20 20 23 23 C19 24 16 22 13 19 Z"
                fill={`url(#${goldRimGrad})`}
                stroke="#1A0C0C"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />

              {/* Fierce Angular Golden Eye Slits & Sculpted Gold Snout Bridge */}
              <path d="M-15 -5 L-11 2 L-13 6 C-16 4 -17 -1 -15 -5 Z" fill="#DEC78D" />
              <path d="M15 -5 L11 2 L13 6 C16 4 17 -1 15 -5 Z" fill="#DEC78D" />
              <path
                d="M-5 24 L-2 31 L0 28 L2 31 L5 24 C7 29 7 35 4 38 L0 33 L-4 38 C-7 35 -7 29 -5 24 Z"
                fill={`url(#${goldRimGrad})`}
              />

              {/* Gold Seam / Fracture Lines & Horn Base Accents */}
              <path
                d="M-17 -29 L-16 -15 M17 -29 L16 -15 M0 -32 C1 -28 0 -25 0 -22 M0 -10 C1 -4 1 2 0 6 M0 6 C-4 9 -8 10 -12 8 M0 6 C4 9 8 10 12 8 M3 -11 C7 -5 12 -3 16 1 M-6 10 L-5 24 M6 10 L5 24"
                stroke="#DEC78D"
                strokeWidth="1.15"
                strokeLinecap="round"
                fill="none"
                opacity="0.88"
              />

              {/* Exact 5-Point Metallic Gold Star Centered on the Forehead */}
              <polygon
                points="1.2,-26.4 3.0,-18.3 11.2,-17.4 4.1,-13.2 5.8,-5.0 -0.5,-10.5 -7.7,-6.5 -4.4,-14.1 -10.5,-19.7 -2.3,-18.9"
                fill="#F7E8BE"
                stroke="#190B0B"
                strokeWidth="0.9"
                strokeLinejoin="round"
              />
            </g>

            {/* 2. Forged Metallic Gold & Obsidian Insignia Bar Anchoring BLACK STREAM */}
            <g>
              <path
                d="M116 103 L348 103 L361 108 L374 103 L656 103 L648 108 L374 108 L361 112 L348 108 L124 108 Z"
                fill={`url(#${goldBarGrad})`}
                stroke="#090505"
                strokeWidth="2.2"
                strokeLinejoin="round"
              />
              {/* Subtle Gold Diamond Clasp Between BLACK and STREAM */}
              <g transform="translate(361 59)">
                <polygon
                  points="0,-10 5.5,0 0,10 -5.5,0"
                  fill={`url(#${goldRimGrad})`}
                  stroke="#090505"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
                <polygon points="0,-4 2.1,0 0,4 -2.1,0" fill="#180B0B" />
              </g>
            </g>

            {/* 3. Custom Hand-Drawn 3D Black & Metallic Gold Wordmark: "BLACK" */}
            <g>
              {/* Deep Obsidian 3D Drop Extrusion */}
              <g transform="translate(0 5)">
                <path d={bcBlackPath} fill="#080404" fillRule="evenodd" stroke="#080404" strokeWidth="9.5" strokeLinejoin="round" />
              </g>
              {/* Antique Bronze 3D Bevel Depth */}
              <g transform="translate(0 2.4)">
                <path d={bcBlackPath} fill="#6E5731" fillRule="evenodd" stroke="#6E5731" strokeWidth="6.8" strokeLinejoin="round" />
              </g>
              {/* Bold Metallic Champagne-Gold Contour Trim */}
              <path d={bcBlackPath} fill={`url(#${goldRimGrad})`} fillRule="evenodd" stroke={`url(#${goldRimGrad})`} strokeWidth="5" strokeLinejoin="round" />
              {/* Razor-Sharp Inner Obsidian Face */}
              <path d={bcBlackPath} fill={`url(#${obsidianFaceGrad})`} fillRule="evenodd" stroke="#0C0606" strokeWidth="1.25" strokeLinejoin="round" />
              {/* Sculpted Upper Metallic Sheen & Subtle Gold Facet Glint */}
              <g clipPath={`url(#${blackClip})`}>
                <path d="M110 20 L354 20 L354 50 C272 58, 192 44, 110 54 Z" fill="#DEC78D" opacity="0.2" />
                <path d="M110 24 L354 24 L354 32 L110 32 Z" fill="#FAF0CF" opacity="0.16" />
                <path d="M110 78 L354 78 L354 98 L110 98 Z" fill="#050202" opacity="0.4" />
              </g>
              {/* Fine Inner Gold Filigree Specular Edge */}
              <path d={bcBlackPath} fill="none" fillRule="evenodd" stroke="#F7E8BE" strokeWidth="1.05" strokeLinejoin="round" opacity="0.76" />
            </g>

            {/* 4. Custom Hand-Drawn 3D Black & Metallic Gold Wordmark: "STREAM" */}
            <g>
              {/* Deep Obsidian 3D Drop Extrusion */}
              <g transform="translate(0 5)">
                <path d={bcStreamPath} fill="#080404" fillRule="evenodd" stroke="#080404" strokeWidth="9.5" strokeLinejoin="round" />
              </g>
              {/* Antique Bronze 3D Bevel Depth */}
              <g transform="translate(0 2.4)">
                <path d={bcStreamPath} fill="#6E5731" fillRule="evenodd" stroke="#6E5731" strokeWidth="6.8" strokeLinejoin="round" />
              </g>
              {/* Bold Metallic Champagne-Gold Contour Trim */}
              <path d={bcStreamPath} fill={`url(#${goldRimGrad})`} fillRule="evenodd" stroke={`url(#${goldRimGrad})`} strokeWidth="5" strokeLinejoin="round" />
              {/* Razor-Sharp Inner Obsidian Face */}
              <path d={bcStreamPath} fill={`url(#${obsidianFaceGrad})`} fillRule="evenodd" stroke="#0C0606" strokeWidth="1.25" strokeLinejoin="round" />
              {/* Sculpted Metallic Gold Interior Facets */}
              <g clipPath={`url(#${streamClip})`}>
                <path d="M368 20 L664 20 L664 50 C574 58, 476 44, 368 54 Z" fill="#DEC78D" opacity="0.22" />
                <path d="M368 24 L664 24 L664 32 L368 32 Z" fill="#FAF0CF" opacity="0.18" />
                <path d="M368 78 L664 78 L664 98 L368 98 Z" fill="#050202" opacity="0.4" />
              </g>
              {/* Fine Inner Gold Filigree Specular Edge */}
              <path d={bcStreamPath} fill="none" fillRule="evenodd" stroke="#F7E8BE" strokeWidth="1.05" strokeLinejoin="round" opacity="0.8" />
            </g>
          </g>
        </svg>
      </span>
    );
  }

  /* ---- VINLAND SAGA — Bespoke Chiseled Nordic Serif Typography ("BLACK STREAM") Inspired Directly by Official Title Lettering ---- */
  if (theme === 'vinland-saga') {
    const forgedFaceGrad = `bs-vs-forged-${uid}`;
    const bronzeEdgeGrad = `bs-vs-bronze-${uid}`;
    const nordicShadow = `bs-vs-shadow-${uid}`;
    const blackClip = `bs-vs-black-clip-${uid}`;
    const streamClip = `bs-vs-stream-clip-${uid}`;

    /* Chiseled monumental medieval Nordic serif letterforms for "BLACK" (x: 12..274, y: 12..94) — flared wedge serifs, tall monumental B bookend */
    const vsBlackPath = [
      /* B (12..60, tall monumental bookend y: 12..94) */
      'M12 12 L46 12 L56 20 L56 42 L48 50 L59 58 L59 84 L47 94 L12 94 L12 89 L18 85 L18 21 L12 17 Z M30 22 L30 46 L41 46 L45 41 L45 27 L41 22 Z M30 56 L30 84 L43 84 L47 78 L47 62 L43 56 Z',
      /* L (68..108, y: 18..90) */
      'M68 18 L89 18 L89 22 L84 26 L84 80 L99 80 L105 71 L108 71 L105 90 L68 90 L68 86 L73 82 L73 26 L68 22 Z',
      /* A (112..166, y: 16..90) */
      'M135 16 L143 16 L162 82 L166 86 L166 90 L145 90 L145 86 L150 82 L147 70 L129 70 L125 82 L130 86 L130 90 L112 90 L112 86 L116 82 Z M138 35 L131 61 L145 61 Z',
      /* C (172..218, y: 17..91) */
      'M216 20 L216 36 L212 36 L205 27 L193 27 L185 35 L185 73 L193 81 L206 81 L213 73 L217 73 L215 88 L201 91 L184 90 L172 76 L172 32 L184 18 L203 17 Z',
      /* K (224..274, y: 18..90) */
      'M224 18 L244 18 L244 22 L239 26 L239 50 L258 26 L254 22 L254 18 L272 18 L272 22 L267 26 L248 51 L269 82 L274 86 L274 90 L253 90 L253 86 L257 82 L241 58 L239 60 L239 82 L244 86 L244 90 L224 90 L224 86 L229 82 L229 26 L224 22 Z',
    ].join(' ');

    /* Chiseled monumental medieval Nordic serif letterforms for "STREAM" (x: 298..612, y: 12..94) — flared wedge serifs, tall monumental M bookend */
    const vsStreamPath = [
      /* S (298..342, y: 17..91) */
      'M340 20 L340 35 L336 35 L329 27 L315 27 L310 32 L310 41 L332 54 L342 66 L342 81 L330 91 L308 91 L298 87 L298 71 L302 71 L309 81 L325 81 L331 76 L331 67 L310 54 L299 42 L299 28 L311 17 L330 17 Z',
      /* T (348..396, y: 18..90) */
      'M348 18 L396 18 L396 35 L392 35 L387 27 L378 27 L378 82 L384 86 L384 90 L360 90 L360 86 L366 82 L366 27 L357 27 L352 35 L348 35 Z',
      /* R (402..452, y: 18..90) */
      'M402 18 L434 18 L446 27 L446 47 L436 56 L448 82 L452 86 L452 90 L434 90 L434 86 L437 82 L425 58 L419 58 L419 82 L424 86 L424 90 L402 90 L402 86 L408 82 L408 26 L402 22 Z M419 27 L419 49 L431 49 L435 44 L435 32 L431 27 Z',
      /* E (458..500, y: 18..90) */
      'M458 18 L499 18 L499 34 L495 34 L490 27 L474 27 L474 49 L488 49 L492 44 L492 62 L488 57 L474 57 L474 81 L491 81 L496 73 L500 73 L499 90 L458 90 L458 86 L463 82 L463 26 L458 22 Z',
      /* A (504..558, y: 16..90) */
      'M527 16 L535 16 L554 82 L558 86 L558 90 L537 90 L537 86 L542 82 L539 70 L521 70 L517 82 L522 86 L522 90 L504 90 L504 86 L508 82 Z M530 35 L523 61 L537 61 Z',
      /* M (562..612, tall monumental bookend y: 12..94) */
      'M562 12 L578 12 L587 54 L596 12 L612 12 L612 17 L607 21 L607 85 L612 89 L612 94 L593 94 L593 89 L597 85 L597 34 L589 74 L585 74 L577 34 L577 85 L581 89 L581 94 L562 94 L562 89 L567 85 L567 21 L562 17 Z',
    ].join(' ');

    return (
      <span
        data-testid={`anime-brand-logo-vinland-saga-${size}`}
        data-anime-logo="vinland-saga"
        data-custom-anime-lettering="true"
        className={`bs-anime-brand-logo bs-anime-brand-logo-vinland-saga inline-flex items-center shrink-0 select-none ${className}`}
      >
        <svg
          viewBox="0 0 624 108"
          role="img"
          aria-label="BLACK STREAM"
          className={`${sizeClass} overflow-visible`}
          fill="none"
        >
          <title>BLACK STREAM</title>
          <defs>
            {/* Weathered Forged-Iron & Antique Nordic Parchment-Bronze Gradient */}
            <linearGradient id={forgedFaceGrad} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#F5EFE2" />
              <stop offset="28%" stopColor="#DFCFAF" />
              <stop offset="56%" stopColor="#B89763" />
              <stop offset="82%" stopColor="#85653B" />
              <stop offset="100%" stopColor="#C8A972" />
            </linearGradient>

            {/* Subtle Chiseled Metallic Steel & Bronze Edge Specular */}
            <linearGradient id={bronzeEdgeGrad} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#FFFBEB" stopOpacity="0.68" />
              <stop offset="46%" stopColor="#C89B54" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#0C0E12" stopOpacity="0.5" />
            </linearGradient>

            {/* Grounded Carved Relief Drop Shadow */}
            <filter id={nordicShadow} x="-6%" y="-10%" width="114%" height="126%">
              <feDropShadow dx="2.2" dy="3.6" stdDeviation="1.6" floodColor="#040507" floodOpacity="0.96" />
              <feDropShadow dx="0" dy="0" stdDeviation="3.2" floodColor="#C89B54" floodOpacity="0.22" />
            </filter>

            <clipPath id={blackClip}>
              <path d={vsBlackPath} fillRule="evenodd" />
            </clipPath>
            <clipPath id={streamClip}>
              <path d={vsStreamPath} fillRule="evenodd" />
            </clipPath>
          </defs>

          <g filter={`url(#${nordicShadow})`}>
            {/* 1. Deep Forged-Iron Extruded Relief Backplate */}
            <g transform="translate(2.4, 3.6)">
              <path
                d={vsBlackPath}
                fill="#0A0B0D"
                fillRule="evenodd"
                stroke="#0A0B0D"
                strokeWidth="6.4"
                strokeLinejoin="miter"
                strokeMiterlimit="3"
              />
              <path
                d={vsStreamPath}
                fill="#0A0B0D"
                fillRule="evenodd"
                stroke="#0A0B0D"
                strokeWidth="6.4"
                strokeLinejoin="miter"
                strokeMiterlimit="3"
              />
            </g>

            {/* 2. Dark Tempered-Steel Outer Contour */}
            <path
              d={vsBlackPath}
              fill="#111317"
              fillRule="evenodd"
              stroke="#111317"
              strokeWidth="6.8"
              strokeLinejoin="miter"
              strokeMiterlimit="3"
            />
            <path
              d={vsStreamPath}
              fill="#111317"
              fillRule="evenodd"
              stroke="#111317"
              strokeWidth="6.8"
              strokeLinejoin="miter"
              strokeMiterlimit="3"
            />

            {/* 3. Primary Chiseled Nordic Bronze-Iron Letterforms */}
            <path d={vsBlackPath} fill={`url(#${forgedFaceGrad})`} fillRule="evenodd" />
            <path d={vsStreamPath} fill={`url(#${forgedFaceGrad})`} fillRule="evenodd" />

            {/* 4. Subtle Carved Stone/Metal Horizontal Facet Lighting & Weathered Grain Strictly Inside Letters */}
            <g clipPath={`url(#${blackClip})`} pointerEvents="none">
              <rect x="8" y="10" width="272" height="88" fill={`url(#${bronzeEdgeGrad})`} />
              <path d="M8 51 L280 51" stroke="#3B2B18" strokeWidth="1.2" opacity="0.44" />
              <path d="M8 49 L280 49" stroke="#FFFBEB" strokeWidth="0.9" opacity="0.34" />
              <path d="M18 32 L54 24 M118 68 L158 58 M228 74 L268 62" stroke="#18120B" strokeWidth="0.95" opacity="0.28" />
            </g>
            <g clipPath={`url(#${streamClip})`} pointerEvents="none">
              <rect x="294" y="10" width="322" height="88" fill={`url(#${bronzeEdgeGrad})`} />
              <path d="M294 51 L616 51" stroke="#3B2B18" strokeWidth="1.2" opacity="0.44" />
              <path d="M294 49 L616 49" stroke="#FFFBEB" strokeWidth="0.9" opacity="0.34" />
              <path d="M304 34 L338 25 M408 66 L448 56 M568 38 L606 28" stroke="#18120B" strokeWidth="0.95" opacity="0.28" />
            </g>

            {/* 5. Fine Chiseled Inner Edge Bevel */}
            <path
              d={vsBlackPath}
              fill="none"
              fillRule="evenodd"
              stroke="#FAF3E0"
              strokeWidth="0.85"
              strokeLinejoin="miter"
              opacity="0.62"
            />
            <path
              d={vsStreamPath}
              fill="none"
              fillRule="evenodd"
              stroke="#FAF3E0"
              strokeWidth="0.85"
              strokeLinejoin="miter"
              opacity="0.62"
            />
          </g>
        </svg>
      </span>
    );
  }

  if (theme === 'cyberpunk') {
    /* ---- CYBERPUNK: EDGERUNNERS — Bespoke Angular Kinetic Vector Title Logo ---- */
    const yellowGrad = `bs-cp-yellow-${uid}`;
    const cyanGrad = `bs-cp-cyan-${uid}`;
    const railGrad = `bs-cp-rail-${uid}`;
    const neonShadow = `bs-cp-shadow-${uid}`;
    const blackClip = `bs-cp-black-clip-${uid}`;
    const streamClip = `bs-cp-stream-clip-${uid}`;

    /* Custom angular chamfered vector letterforms for BLACK (zero generic fonts) */
    const cpBlackPath = [
      /* B (36..83) */
      'M36 26 L73 26 L82 35 L82 51 L74 58 L83 66 L83 87 L73 96 L36 96 Z M50 37 L50 53 L65 53 L69 49 L69 41 L65 37 Z M50 66 L50 85 L66 85 L70 81 L70 70 L66 66 Z',
      /* L (90..130) */
      'M90 26 L104 26 L104 83 L130 83 L126 96 L90 96 Z',
      /* A (134..184) */
      'M151 26 L167 26 L184 96 L169 96 L165 79 L153 79 L149 96 L134 96 Z M159 43 L155 67 L163 67 Z',
      /* C (191..235) */
      'M200 26 L235 26 L231 39 L208 39 L205 42 L205 80 L208 83 L235 83 L231 96 L200 96 L191 87 L191 35 Z',
      /* K (243..293) */
      'M243 26 L257 26 L257 54 L276 26 L292 26 L270 59 L293 96 L276 96 L260 69 L257 73 L257 96 L243 96 Z',
    ].join(' ');

    /* Custom angular chamfered vector letterforms for STREAM (zero generic fonts) */
    const cpStreamPath = [
      /* S (320..366) */
      'M329 26 L366 26 L362 39 L336 39 L334 42 L334 52 L337 54 L358 54 L366 62 L366 87 L357 96 L320 96 L324 83 L350 83 L352 80 L352 69 L349 67 L328 67 L320 59 L320 35 Z',
      /* T (373..419) */
      'M373 26 L419 26 L415 39 L403 39 L403 96 L389 96 L389 39 L373 39 Z',
      /* R (426..475) */
      'M426 26 L463 26 L472 35 L472 56 L463 65 L475 96 L459 96 L449 68 L440 68 L440 96 L426 96 Z M440 38 L440 56 L455 56 L459 52 L459 42 L455 38 Z',
      /* E (482..524) */
      'M482 26 L524 26 L520 39 L496 39 L496 54 L517 54 L514 66 L496 66 L496 83 L524 83 L520 96 L482 96 Z',
      /* A (528..578) */
      'M545 26 L561 26 L578 96 L563 96 L559 79 L547 79 L543 96 L528 96 Z M553 43 L549 67 L557 67 Z',
      /* M (584..642) */
      'M584 26 L599 26 L613 61 L627 26 L642 26 L642 96 L628 96 L628 52 L617 79 L609 79 L598 52 L598 96 L584 96 Z',
    ].join(' ');

    return (
      <span
        data-testid={`anime-brand-logo-cyberpunk-${size}`}
        data-anime-logo="cyberpunk"
        data-custom-anime-lettering="true"
        className={`bs-anime-brand-logo bs-anime-brand-logo-cyberpunk inline-flex items-center shrink-0 select-none ${className}`}
      >
        <svg
          viewBox="0 0 676 132"
          role="img"
          aria-label="BLACK STREAM"
          className={`${sizeClass} overflow-visible`}
          fill="none"
        >
          <title>BLACK STREAM</title>
          <defs>
            <linearGradient id={yellowGrad} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#FFFBEB" />
              <stop offset="18%" stopColor="#FCEE0A" />
              <stop offset="72%" stopColor="#FACC15" />
              <stop offset="100%" stopColor="#CA8A04" />
            </linearGradient>
            <linearGradient id={cyanGrad} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#ECFEFF" />
              <stop offset="22%" stopColor="#00F0FF" />
              <stop offset="74%" stopColor="#06B6D4" />
              <stop offset="100%" stopColor="#0369A1" />
            </linearGradient>
            <linearGradient id={railGrad} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#FCEE0A" />
              <stop offset="46%" stopColor="#00F0FF" />
              <stop offset="76%" stopColor="#FF2A85" />
              <stop offset="100%" stopColor="#FCEE0A" />
            </linearGradient>
            <filter id={neonShadow} x="-8%" y="-14%" width="118%" height="136%">
              <feDropShadow dx="0" dy="4" stdDeviation="3.2" floodColor="#04040A" floodOpacity="0.96" />
              <feDropShadow dx="0" dy="0" stdDeviation="3.5" floodColor="#00F0FF" floodOpacity="0.32" />
            </filter>
            <clipPath id={blackClip}>
              <path d={cpBlackPath} fillRule="evenodd" />
            </clipPath>
            <clipPath id={streamClip}>
              <path d={cpStreamPath} fillRule="evenodd" />
            </clipPath>
          </defs>

          <g filter={`url(#${neonShadow})`}>
            {/* 1. Angular Night City Typographic Upper & Lower Frame Rails (pure framing, no unrelated emblems) */}
            <path
              d="M36 14 L298 14 L306 20 L654 20"
              stroke="#05050A"
              strokeWidth="6.4"
              strokeLinecap="square"
            />
            <path
              d="M36 14 L298 14 L306 20 L654 20"
              stroke={`url(#${railGrad})`}
              strokeWidth="2.4"
              strokeLinecap="square"
              opacity="0.92"
            />
            <path
              d="M24 114 L318 114 L328 106 L646 106"
              stroke="#05050A"
              strokeWidth="8.2"
              strokeLinecap="square"
            />
            <path
              d="M24 114 L318 114 L328 106 L646 106"
              stroke={`url(#${railGrad})`}
              strokeWidth="3.4"
              strokeLinecap="square"
            />
            {/* Kinetic speed ticks flanking the lower rail */}
            <polygon points="334,114 366,114 360,120 328,120" fill="#FCEE0A" stroke="#05050A" strokeWidth="1.6" />
            <polygon points="374,114 402,114 396,120 368,120" fill="#00F0FF" stroke="#05050A" strokeWidth="1.6" />
            <polygon points="410,114 426,114 420,120 404,120" fill="#FF2A85" stroke="#05050A" strokeWidth="1.6" />

            {/* 2. Slanted Kinetic Letterforms Group */}
            <g transform="translate(16 0) skewX(-9)">
              {/* Chromatic Edgerunners Glitch Offset Layers */}
              <g transform="translate(-3.4 -1.6)" opacity="0.88">
                <path d={cpBlackPath} fillRule="evenodd" fill="#00F0FF" />
                <path d={cpStreamPath} fillRule="evenodd" fill="#FF2A85" />
              </g>
              <g transform="translate(4.2 4.6)">
                <path
                  d={cpBlackPath}
                  fillRule="evenodd"
                  fill="#05050A"
                  stroke="#05050A"
                  strokeWidth="11"
                  strokeLinejoin="miter"
                  paintOrder="stroke fill"
                />
                <path
                  d={cpStreamPath}
                  fillRule="evenodd"
                  fill="#05050A"
                  stroke="#05050A"
                  strokeWidth="11"
                  strokeLinejoin="miter"
                  paintOrder="stroke fill"
                />
              </g>

              {/* Main Cyber-Yellow BLACK Letters */}
              <path
                d={cpBlackPath}
                fillRule="evenodd"
                fill={`url(#${yellowGrad})`}
                stroke="#05050A"
                strokeWidth="7.2"
                strokeLinejoin="miter"
                paintOrder="stroke fill"
              />
              {/* Internal Cybernetic Scanline Highlight & Lower Hard-Shade on BLACK */}
              <g clipPath={`url(#${blackClip})`} pointerEvents="none">
                <rect x="30" y="25" width="270" height="22" fill="rgba(255, 255, 255, 0.28)" />
                <rect x="30" y="57" width="270" height="3.2" fill="rgba(5, 5, 10, 0.34)" />
                <rect x="30" y="81" width="270" height="17" fill="rgba(120, 53, 15, 0.36)" />
                <path
                  d={cpBlackPath}
                  fillRule="evenodd"
                  fill="none"
                  stroke="rgba(254, 249, 195, 0.72)"
                  strokeWidth="1.6"
                />
              </g>

              {/* Main Electric-Cyan STREAM Letters */}
              <path
                d={cpStreamPath}
                fillRule="evenodd"
                fill={`url(#${cyanGrad})`}
                stroke="#05050A"
                strokeWidth="7.2"
                strokeLinejoin="miter"
                paintOrder="stroke fill"
              />
              {/* Internal Netrunner Scanline Highlight & Lower Hard-Shade on STREAM */}
              <g clipPath={`url(#${streamClip})`} pointerEvents="none">
                <rect x="315" y="25" width="335" height="22" fill="rgba(255, 255, 255, 0.3)" />
                <rect x="315" y="57" width="335" height="3.2" fill="rgba(5, 5, 10, 0.34)" />
                <rect x="315" y="81" width="335" height="17" fill="rgba(8, 47, 73, 0.42)" />
                <path
                  d={cpStreamPath}
                  fillRule="evenodd"
                  fill="none"
                  stroke="rgba(207, 250, 254, 0.74)"
                  strokeWidth="1.6"
                />
              </g>

              {/* Crisp Diagonal Voltage Divider Bar Separating BLACK & STREAM */}
              <polygon
                points="303,24 313,24 307,98 297,98"
                fill="#05050A"
                stroke="#05050A"
                strokeWidth="4"
              />
              <polygon points="304,26 311,26 306,96 299,96" fill="#FF2A85" />
              <polygon points="305.5,26 308.5,26 305.5,64 302.5,64" fill="#FCEE0A" />
            </g>
          </g>
        </svg>
      </span>
    );
  }

  if (theme === 'elfen-lied') {
    const porcelainGrad = `bs-el-porcelain-${uid}`;
    const carmineGrad = `bs-el-carmine-${uid}`;
    const hairlineGrad = `bs-el-hairline-${uid}`;
    const elShadow = `bs-el-shadow-${uid}`;
    const blackClip = `bs-el-black-clip-${uid}`;
    const streamClip = `bs-el-stream-clip-${uid}`;

    /* Authentic Elfen Lied inspired classical European Didone / Jugendstil high-contrast serif letterforms
       for "BLACK" — slender vertical stems, razor-fine hairlines, graceful flared serifs, zero generic fonts or invented emblems */
    const elBlackPath = [
      /* B (24..76) — tall refined Didone serif stem with delicate upper/lower loops & hairline waist */
      'M22 20 L53 20 C65 20, 73 26, 73 36 C73 45, 67 50, 58 53 C69 55, 76 62, 76 73 C76 85, 66 93, 52 93 L22 93 L22 90 C28 89, 30 87, 30 81 L30 32 C30 26, 28 24, 22 23 Z M42 25 L42 51 L51 51 C58 51, 61 46, 61 37 C61 29, 57 25, 50 25 Z M42 56 L42 88 L52 88 C60 88, 63 82, 63 72 C63 62, 59 56, 51 56 Z',
      /* L (86..132) — tall aristocratic pillar with fine serif cap & graceful flared base terminal */
      'M86 20 L110 20 L110 23 C104 24, 102 26, 102 32 L102 87 L119 87 C125 87, 128 83, 131 74 L134 74 L132 93 L86 93 L86 90 C92 89, 93 87, 93 81 L93 32 C93 26, 92 24, 86 23 Z',
      /* A (137..196) — hairline upstroke contrasting bold shaded downstroke & thin classical crossbar */
      'M165 18 L170 18 L193 83 C195 88, 197 89, 201 90 L201 93 L176 93 L176 90 C181 89, 182 87, 180 82 L175 68 L153 68 L148 82 C146 87, 147 89, 153 90 L153 93 L135 93 L135 90 C139 89, 141 87, 143 82 Z M164 33 L155 62 L173 62 Z',
      /* C (205..259) — lyrical classical crescent with teardrop upper finial & tapered lower curve */
      'M256 22 L258 41 L254 41 C251 31, 245 24, 236 24 C224 24, 218 37, 218 56 C218 76, 225 88, 238 88 C247 88, 253 82, 257 73 L260 75 C255 87, 246 95, 234 95 C215 95, 204 79, 204 57 C204 34, 216 18, 235 18 C243 18, 249 21, 253 23 Z',
      /* K (267..323) — poised vertical stem with hairline upper arm & flowing tapered lower leg */
      'M267 20 L291 20 L291 23 C285 24, 283 26, 283 32 L283 55 L307 28 C310 25, 309 23, 304 23 L304 20 L324 20 L324 23 C319 24, 315 26, 311 31 L293 51 L317 83 C320 88, 323 89, 327 90 L327 93 L301 93 L301 90 C305 89, 306 87, 303 83 L285 57 L283 60 L283 81 C283 87, 285 89, 291 90 L291 93 L267 93 L267 90 C273 89, 274 87, 274 81 L274 32 C274 26, 273 24, 267 23 Z',
    ].join(' ');

    /* Authentic Elfen Lied inspired classical European Didone / Jugendstil high-contrast serif letterforms for "STREAM" */
    const elStreamPath = [
      /* S (348..397) — graceful high-contrast S-curve with fine finials and swelling spine */
      'M392 21 L394 39 L390 39 C387 29, 381 24, 373 24 C365 24, 360 28, 360 35 C360 42, 366 46, 377 51 C390 56, 398 63, 398 75 C398 87, 388 95, 373 95 C364 95, 357 92, 352 90 L349 94 L347 73 L351 73 C354 84, 362 90, 372 90 C381 90, 386 85, 386 78 C386 71, 381 66, 370 61 C356 56, 349 49, 349 38 C349 26, 359 18, 372 18 C380 18, 386 21, 389 23 Z',
      /* T (403..459) — symmetrical flared Didone cross-bar with commanding central stem */
      'M404 20 L458 20 L460 38 L456 38 C453 28, 450 25, 442 25 L436 25 L436 81 C436 87, 438 89, 445 90 L445 93 L417 93 L417 90 C424 89, 426 87, 426 81 L426 25 L420 25 C412 25, 409 28, 406 38 L402 38 Z',
      /* R (466..522) — tall classic stem, poised upper bowl & sweeping curved tail */
      'M466 20 L498 20 C512 20, 520 27, 520 39 C520 49, 513 55, 502 58 L517 83 C520 88, 522 89, 526 90 L526 93 L504 93 L504 90 C507 89, 507 87, 504 82 L491 60 L485 60 L485 81 C485 87, 487 89, 493 90 L493 93 L466 93 L466 90 C472 89, 474 87, 474 81 L474 32 C474 26, 472 24, 466 23 Z M485 25 L485 55 L495 55 C503 55, 507 49, 507 39 C507 29, 503 25, 495 25 Z',
      /* E (531..579) — refined vertical stem with crisp hairline cross-arms and bracketed beaks */
      'M531 20 L578 20 L580 37 L576 37 C573 28, 570 25, 561 25 L549 25 L549 53 L560 53 C566 53, 568 50, 570 44 L573 44 L573 67 L570 67 C568 61, 566 58, 560 58 L549 58 L549 87 L562 87 C571 87, 575 84, 578 74 L582 74 L580 93 L531 93 L531 90 C537 89, 539 87, 539 81 L539 32 C539 26, 537 24, 531 23 Z',
      /* A (584..644) — matching classical hairline-to-stem apex */
      'M612 18 L617 18 L640 83 C642 88, 644 89, 648 90 L648 93 L623 93 L623 90 C628 89, 629 87, 627 82 L622 68 L600 68 L595 82 C593 87, 594 89, 600 90 L600 93 L582 93 L582 90 C586 89, 588 87, 590 82 Z M611 33 L602 62 L620 62 Z',
      /* M (653..730) — slender twin pillars with delicate diagonal hairlines and poised inner vertex */
      'M653 20 L674 20 L692 72 L710 20 L731 20 L731 23 C725 24, 723 26, 723 32 L723 81 C723 87, 725 89, 731 90 L731 93 L705 93 L705 90 C711 89, 713 87, 713 81 L713 33 L692 93 L688 93 L667 34 L667 81 C667 87, 669 89, 675 90 L675 93 L653 93 L653 90 C659 89, 661 87, 661 81 L661 32 C661 26, 659 24, 653 23 Z',
    ].join(' ');

    return (
      <span
        data-testid={`anime-brand-logo-elfen-lied-${size}`}
        data-anime-logo="elfen-lied"
        data-custom-anime-lettering="true"
        className={`bs-anime-brand-logo bs-anime-brand-logo-elfen-lied inline-flex items-center shrink-0 select-none ${className}`}
      >
        <svg
          viewBox="0 0 756 122"
          role="img"
          aria-label="BLACK STREAM"
          className={`${sizeClass} overflow-visible`}
          fill="none"
        >
          <title>BLACK STREAM</title>
          <defs>
            {/* Porcelain-ivory bone-white gradient evoking Elfen Lied's pale contrast */}
            <linearGradient id={porcelainGrad} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#FFFFFF" />
              <stop offset="42%" stopColor="#FAF5F6" />
              <stop offset="78%" stopColor="#E4D7DC" />
              <stop offset="100%" stopColor="#B8A3AC" />
            </linearGradient>
            {/* Velvety blood-carmine to deep rose gradient faithful to Elfen Lied's title aesthetic */}
            <linearGradient id={carmineGrad} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#FFF1F2" />
              <stop offset="22%" stopColor="#FDA4AF" />
              <stop offset="56%" stopColor="#BE123C" />
              <stop offset="88%" stopColor="#881337" />
              <stop offset="100%" stopColor="#4C0519" />
            </linearGradient>
            {/* Delicate classical typographic rule beneath the title */}
            <linearGradient id={hairlineGrad} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="rgba(255, 241, 242, 0)" />
              <stop offset="18%" stopColor="rgba(244, 228, 232, 0.58)" />
              <stop offset="48%" stopColor="rgba(190, 18, 60, 0.92)" />
              <stop offset="82%" stopColor="rgba(244, 228, 232, 0.58)" />
              <stop offset="100%" stopColor="rgba(255, 241, 242, 0)" />
            </linearGradient>
            <filter id={elShadow} x="-6%" y="-12%" width="114%" height="130%">
              <feDropShadow dx="0" dy="3.2" stdDeviation="2.8" floodColor="#040204" floodOpacity="0.96" />
              <feDropShadow dx="0" dy="0" stdDeviation="3.6" floodColor="#9F1239" floodOpacity="0.42" />
            </filter>
            <clipPath id={blackClip}>
              <path d={elBlackPath} fillRule="evenodd" />
            </clipPath>
            <clipPath id={streamClip}>
              <path d={elStreamPath} fillRule="evenodd" />
            </clipPath>
          </defs>

          <g filter={`url(#${elShadow})`}>
            {/* Subtle calligraphic italic poise matching Elfen Lied's classical title flow */}
            <g transform="translate(12 0) skewX(-5)">
              {/* Grounded obsidian depth shadow */}
              <g transform="translate(2.4 3.6)">
                <path
                  d={elBlackPath}
                  fillRule="evenodd"
                  fill="#050205"
                  stroke="#050205"
                  strokeWidth="8.5"
                  strokeLinejoin="round"
                  paintOrder="stroke fill"
                />
                <path
                  d={elStreamPath}
                  fillRule="evenodd"
                  fill="#050205"
                  stroke="#050205"
                  strokeWidth="8.5"
                  strokeLinejoin="round"
                  paintOrder="stroke fill"
                />
              </g>

              {/* Soft carmine contour halo behind the dark outline */}
              <path
                d={elBlackPath}
                fillRule="evenodd"
                fill="none"
                stroke="rgba(159, 18, 57, 0.44)"
                strokeWidth="7.8"
                strokeLinejoin="round"
              />
              <path
                d={elStreamPath}
                fillRule="evenodd"
                fill="none"
                stroke="rgba(251, 113, 133, 0.36)"
                strokeWidth="7.8"
                strokeLinejoin="round"
              />

              {/* Primary Porcelain-White BLACK Letterforms */}
              <path
                d={elBlackPath}
                fillRule="evenodd"
                fill={`url(#${porcelainGrad})`}
                stroke="#070306"
                strokeWidth="4.6"
                strokeLinejoin="round"
                paintOrder="stroke fill"
              />
              <g clipPath={`url(#${blackClip})`} pointerEvents="none">
                <rect x="18" y="16" width="318" height="24" fill="rgba(255, 255, 255, 0.22)" />
                <path
                  d={elBlackPath}
                  fillRule="evenodd"
                  fill="none"
                  stroke="rgba(255, 241, 242, 0.55)"
                  strokeWidth="0.9"
                />
              </g>

              {/* Primary Deep-Carmine STREAM Letterforms */}
              <path
                d={elStreamPath}
                fillRule="evenodd"
                fill={`url(#${carmineGrad})`}
                stroke="#070306"
                strokeWidth="4.6"
                strokeLinejoin="round"
                paintOrder="stroke fill"
              />
              <g clipPath={`url(#${streamClip})`} pointerEvents="none">
                <rect x="342" y="16" width="398" height="24" fill="rgba(255, 241, 242, 0.24)" />
                <path
                  d={elStreamPath}
                  fillRule="evenodd"
                  fill="none"
                  stroke="rgba(254, 205, 211, 0.52)"
                  strokeWidth="0.9"
                />
              </g>
            </g>

            {/* Classical Elfen Lied delicate baseline rule (pure typographic flourish, no invented emblem) */}
            <line
              x1="44"
              y1="107"
              x2="716"
              y2="107"
              stroke={`url(#${hairlineGrad})`}
              strokeWidth="1.5"
              strokeLinecap="round"
            />
            <polygon
              points="342,103.5 346,107 342,110.5 338,107"
              fill="#BE123C"
              stroke="#FFE4E6"
              strokeWidth="0.7"
            />
          </g>
        </svg>
      </span>
    );
  }

  /* ---- JUJUTSU KAISEN — Bespoke Hand-Drawn Cursed-Energy Anime Title Logo ---- */
  const spectralGrad = `bs-jjk-spectral-${uid}`;
  const crimsonGrad = `bs-jjk-crimson-${uid}`;
  const auraGrad = `bs-jjk-aura-${uid}`;
  const sealGrad = `bs-jjk-seal-${uid}`;
  const slashGrad = `bs-jjk-slash-${uid}`;
  const cursedShadow = `bs-jjk-shadow-${uid}`;
  const blackClip = `bs-jjk-black-clip-${uid}`;
  const streamClip = `bs-jjk-stream-clip-${uid}`;

  /* Custom hand-drawn razor-calligraphic vector letterforms for BLACK (zero generic fonts) */
  const jjkBlackPath = [
    /* B (86..130) */
    'M86 27 L116 27 L128 35 L128 51 L120 59 L130 68 L130 88 L117 97 L85 97 L90 88 L90 35 Z M102 38 L102 54 L112 54 L117 49 L117 43 L112 38 Z M102 65 L102 86 L113 86 L118 81 L118 71 L113 65 Z',
    /* L (135..166) */
    'M135 27 L151 27 L148 35 L148 84 L166 82 L162 97 L134 97 L138 88 L138 35 Z',
    /* A (168..210) */
    'M183 24 L195 24 L210 97 L195 97 L191 80 L185 80 L181 97 L167 97 Z M189 42 L185 68 L192 68 Z',
    /* C (215..254) */
    'M253 33 L247 47 L238 40 L230 43 L227 62 L230 81 L239 84 L248 77 L254 91 L242 98 L227 98 L215 84 L215 40 L227 26 L243 26 Z',
    /* K (258..301) */
    'M258 27 L274 27 L271 35 L271 55 L286 27 L301 27 L283 60 L302 97 L285 97 L273 70 L271 75 L271 89 L274 97 L258 97 L261 89 L261 35 Z',
  ].join(' ');

  /* Custom hand-drawn cursed-crimson vector letterforms for STREAM (zero generic fonts) */
  const jjkStreamPath = [
    /* S (324..366) — aggressive jagged focal S with thorn serifs */
    'M364 31 L357 46 L347 38 L338 40 L336 46 L345 53 L359 60 L366 72 L364 89 L351 99 L334 99 L323 90 L330 76 L340 85 L350 84 L353 77 L345 70 L331 62 L324 50 L327 34 L340 24 L356 24 Z',
    /* T (369..412) */
    'M369 27 L412 27 L408 41 L396 40 L396 89 L399 97 L382 97 L385 89 L385 40 L372 41 Z',
    /* R (416..457) */
    'M416 27 L442 27 L454 36 L454 55 L442 64 L457 97 L441 97 L430 68 L428 68 L428 89 L431 97 L416 97 L419 89 L419 35 Z M428 38 L428 56 L437 56 L442 51 L442 43 L437 38 Z',
    /* E (461..496) */
    'M461 27 L496 27 L492 40 L474 40 L474 55 L490 55 L487 68 L474 68 L474 84 L493 84 L496 97 L461 97 L464 89 L464 35 Z',
    /* A (500..542) */
    'M515 24 L527 24 L542 97 L527 97 L523 80 L517 80 L513 97 L499 97 Z M521 42 L517 68 L524 68 Z',
    /* M (547..601) */
    'M547 27 L562 27 L573 58 L584 27 L601 27 L598 35 L598 97 L584 97 L585 55 L577 81 L570 81 L562 55 L563 97 L547 97 L550 89 L550 35 Z',
  ].join(' ');

  /* Sweeping cursed-energy ink slash beneath the entire title */
  const cursedSlashPath =
    'M48 112 C136 125, 224 103, 310 116 C398 129, 502 104, 608 111';

  return (
    <span
      data-testid={`anime-brand-logo-jujutsu-kaisen-${size}`}
      data-anime-logo="jujutsu-kaisen"
      data-custom-anime-lettering="true"
      className={`bs-anime-brand-logo bs-anime-brand-logo-jujutsu-kaisen inline-flex items-center shrink-0 select-none ${className}`}
    >
      <svg
        viewBox="0 0 622 146"
        role="img"
        aria-label="BLACK STREAM"
        className={`${sizeClass} overflow-visible`}
        fill="none"
      >
        <title>BLACK STREAM</title>
        <defs>
          <linearGradient id={spectralGrad} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="28%" stopColor="#F3E8FF" />
            <stop offset="62%" stopColor="#C084FC" />
            <stop offset="100%" stopColor="#581C87" />
          </linearGradient>
          <linearGradient id={crimsonGrad} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#FFF1F2" />
            <stop offset="26%" stopColor="#FB7185" />
            <stop offset="60%" stopColor="#DC2626" />
            <stop offset="100%" stopColor="#7F1D1D" />
          </linearGradient>
          <linearGradient id={auraGrad} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#3B0764" />
            <stop offset="45%" stopColor="#9333EA" />
            <stop offset="78%" stopColor="#DC2626" />
            <stop offset="100%" stopColor="#1E0536" />
          </linearGradient>
          <radialGradient id={sealGrad} cx="50%" cy="50%" r="52%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="28%" stopColor="#E879F9" />
            <stop offset="64%" stopColor="#7E22CE" />
            <stop offset="100%" stopColor="#090314" />
          </radialGradient>
          <linearGradient id={slashGrad} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#7E22CE" />
            <stop offset="32%" stopColor="#C084FC" />
            <stop offset="52%" stopColor="#EF4444" />
            <stop offset="78%" stopColor="#A855F7" />
            <stop offset="100%" stopColor="#38BDF8" />
          </linearGradient>
          <filter id={cursedShadow} x="-8%" y="-12%" width="118%" height="132%">
            <feDropShadow dx="0" dy="4" stdDeviation="3.4" floodColor="#05010D" floodOpacity="0.95" />
            <feDropShadow dx="0" dy="0" stdDeviation="4" floodColor="#9333EA" floodOpacity="0.34" />
          </filter>
          <clipPath id={blackClip}>
            <path d={jjkBlackPath} fillRule="evenodd" />
          </clipPath>
          <clipPath id={streamClip}>
            <path d={jjkStreamPath} fillRule="evenodd" />
          </clipPath>
        </defs>

        <g filter={`url(#${cursedShadow})`}>
          {/* 1. Supernatural Cursed-Energy Dark-Ink Flame Ribbons Behind Lettering */}
          <g>
            {/* Upper sweeping cursed-energy shadow wave */}
            <path
              d="M68 29 C112 10, 152 24, 194 14 C236 6, 266 25, 312 16 C358 7, 404 26, 456 15 C508 5, 560 20, 610 14 L596 28 C544 33, 496 22, 444 30 C394 38, 352 24, 308 31 C254 38, 212 22, 162 32 C122 39, 92 28, 68 38 Z"
              fill={`url(#${auraGrad})`}
              stroke="#04010A"
              strokeWidth="3.2"
              strokeLinejoin="round"
              opacity="0.92"
            />
            {/* Jagged dark cursed flame tongues rising off left and right corners */}
            <path
              d="M78 36 C68 18, 84 6, 98 16 C92 22, 95 28, 106 32 Z"
              fill="#7E22CE"
              stroke="#04010A"
              strokeWidth="2.6"
              strokeLinejoin="round"
            />
            <path
              d="M578 34 C590 12, 610 10, 614 26 C604 28, 598 34, 594 42 Z"
              fill="#DC2626"
              stroke="#04010A"
              strokeWidth="2.6"
              strokeLinejoin="round"
            />
            {/* Floating cursed-energy ember shards */}
            <polygon points="158,10 164,16 156,19" fill="#E879F9" stroke="#04010A" strokeWidth="1.4" />
            <polygon points="452,8 460,13 451,17" fill="#FB7185" stroke="#04010A" strokeWidth="1.4" />
            <polygon points="604,54 614,58 606,65" fill="#C084FC" stroke="#04010A" strokeWidth="1.4" />
          </g>

          {/* 2. Sweeping Razor Cursed-Energy Slash & Black Flash Undertow */}
          <g>
            <path
              d={cursedSlashPath}
              stroke="#04010A"
              strokeWidth="12.5"
              strokeLinecap="round"
            />
            <path
              d={cursedSlashPath}
              stroke={`url(#${slashGrad})`}
              strokeWidth="6.4"
              strokeLinecap="round"
            />
            <path
              d={cursedSlashPath}
              stroke="#FAF5FF"
              strokeWidth="1.6"
              strokeLinecap="round"
              opacity="0.82"
            />
            {/* Crackling crimson Black Flash sparks along the lower slash */}
            <polyline
              points="196,120 218,107 232,122 256,108"
              stroke="#04010A"
              strokeWidth="5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points="196,120 218,107 232,122 256,108"
              stroke="#EF4444"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points="446,121 470,108 486,122 512,107"
              stroke="#04010A"
              strokeWidth="5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points="446,121 470,108 486,122 512,107"
              stroke="#C084FC"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>

          {/* 3. Heavy 3D Supernatural Block Extrusion Behind Custom Letterforms */}
          <g transform="translate(4 5.6)">
            <path
              d={jjkBlackPath}
              fillRule="evenodd"
              fill="#240742"
              stroke="#030108"
              strokeWidth="12"
              strokeLinejoin="miter"
              paintOrder="stroke fill"
            />
            <path
              d={jjkStreamPath}
              fillRule="evenodd"
              fill="#3B060D"
              stroke="#030108"
              strokeWidth="12"
              strokeLinejoin="miter"
              paintOrder="stroke fill"
            />
          </g>

          {/* 4. Outer Luminous Cursed-Aura Rim Contour for Instant Contrast on Dark Scenes */}
          <path
            d={jjkBlackPath}
            fillRule="evenodd"
            fill="none"
            stroke="rgba(216, 180, 254, 0.42)"
            strokeWidth="10.4"
            strokeLinejoin="miter"
          />
          <path
            d={jjkStreamPath}
            fillRule="evenodd"
            fill="none"
            stroke="rgba(251, 113, 133, 0.48)"
            strokeWidth="10.4"
            strokeLinejoin="miter"
          />

          {/* 5. Main Custom-Drawn Razor-Calligraphic BLACK Letters */}
          <path
            d={jjkBlackPath}
            fillRule="evenodd"
            fill={`url(#${spectralGrad})`}
            stroke="#04010A"
            strokeWidth="7.4"
            strokeLinejoin="miter"
            paintOrder="stroke fill"
          />
          <g clipPath={`url(#${blackClip})`} pointerEvents="none">
            <path
              d="M80 22 L308 22 L308 48 C236 56, 152 40, 80 52 Z"
              fill="rgba(255, 255, 255, 0.34)"
            />
            <path
              d="M80 79 L308 79 L308 104 L80 104 Z"
              fill="rgba(34, 6, 62, 0.46)"
            />
            <path
              d={jjkBlackPath}
              fillRule="evenodd"
              fill="none"
              stroke="rgba(243, 232, 255, 0.62)"
              strokeWidth="1.7"
            />
          </g>

          {/* 6. Main Custom-Drawn Cursed-Crimson STREAM Letters */}
          <path
            d={jjkStreamPath}
            fillRule="evenodd"
            fill={`url(#${crimsonGrad})`}
            stroke="#04010A"
            strokeWidth="7.4"
            strokeLinejoin="miter"
            paintOrder="stroke fill"
          />
          <g clipPath={`url(#${streamClip})`} pointerEvents="none">
            <path
              d="M320 22 L606 22 L606 49 C518 57, 412 41, 320 53 Z"
              fill="rgba(255, 255, 255, 0.3)"
            />
            <path
              d="M320 80 L606 80 L606 104 L320 104 Z"
              fill="rgba(69, 6, 12, 0.48)"
            />
            <path
              d={jjkStreamPath}
              fillRule="evenodd"
              fill="none"
              stroke="rgba(254, 205, 211, 0.56)"
              strokeWidth="1.7"
            />
          </g>

          {/* 7. Crackling Black Flash Crimson-Black Lightning Fissure Splitting BLACK & STREAM */}
          <g>
            <polyline
              points="318,12 304,45 316,50 301,83 313,87 303,124"
              stroke="#030108"
              strokeWidth="8.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points="318,12 304,45 316,50 301,83 313,87 303,124"
              stroke="#EF4444"
              strokeWidth="3.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points="318,12 304,45 316,50 301,83 313,87 303,124"
              stroke="#FFF1F2"
              strokeWidth="1.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Secondary violet cursed spark branching off fissure */}
            <polyline
              points="314,49 324,38 320,30"
              stroke="#E879F9"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>

          {/* 8. Integrated Left Cursed Domain / Hollow-Purple Seal Medallion Crest */}
          <g transform="translate(44 65)">
            {/* Dark Cursed-Energy Flame Swirl Halo */}
            <path
              d="M-36 -6 C-42 -26, -22 -42, 0 -46 C18 -49, 36 -36, 36 -16 C28 -28, 12 -32, 0 -30 C-18 -27, -28 -14, -26 4 Z"
              fill="#6B21A8"
              stroke="#04010A"
              strokeWidth="3"
              strokeLinejoin="round"
            />
            <path
              d="M36 8 C40 28, 22 44, -2 46 C-20 48, -36 34, -36 16 C-26 28, -10 32, 4 29 C20 26, 29 14, 27 -2 Z"
              fill="#B91C1C"
              stroke="#04010A"
              strokeWidth="3"
              strokeLinejoin="round"
            />

            {/* 4 Cardinal Ritual Diamond Spikes */}
            <polygon points="0,-42 6,-28 0,-22 -6,-28" fill="#E879F9" stroke="#04010A" strokeWidth="2.4" />
            <polygon points="0,42 6,28 0,22 -6,28" fill="#FB7185" stroke="#04010A" strokeWidth="2.4" />
            <polygon points="-40,0 -26,-6 -20,0 -26,6" fill="#38BDF8" stroke="#04010A" strokeWidth="2.4" />
            <polygon points="40,0 26,-6 20,0 26,6" fill="#EF4444" stroke="#04010A" strokeWidth="2.4" />

            {/* Outer Dark Obsidian Cursed Seal Ring */}
            <circle cx="0" cy="0" r="28" fill="#080212" stroke="#030108" strokeWidth="5.4" />
            <circle cx="0" cy="0" r="24" fill="none" stroke="#A855F7" strokeWidth="3.6" />
            <circle
              cx="0"
              cy="0"
              r="20"
              fill="none"
              stroke="#EF4444"
              strokeWidth="1.6"
              strokeDasharray="6 4"
            />

            {/* Colliding Limitless Blue & Reversal Red Vortex Arcs + Hollow Purple Singularity Core */}
            <path
              d="M-16 -4 C-12 -16, 6 -18, 14 -6"
              stroke="#38BDF8"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
            <path
              d="M16 4 C12 16, -6 18, -14 6"
              stroke="#EF4444"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
            <circle cx="0" cy="0" r="12.5" fill={`url(#${sealGrad})`} stroke="#F5D0FE" strokeWidth="1.4" />
            {/* Cursed-Energy Four-Point Star Singularity */}
            <path
              d="M0 -9.5 L2.4 -2.4 L9.5 0 L2.4 2.4 L0 9.5 L-2.4 2.4 L-9.5 0 L-2.4 -2.4 Z"
              fill="#FFFFFF"
            />
          </g>
        </g>
      </svg>
    </span>
  );
});

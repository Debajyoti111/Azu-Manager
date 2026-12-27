import type { TipsApi } from './api.js';

/** The public website. */
export const SITE = 'https://questline.azublazestudios.com';

/**
 * A legal page. The website has a tip box, and an app from Google Play may not lead to a way to pay
 * outside Google Play, so for that build the pages leave out their links to the rest of the site.
 */
export const legalPage = (name: 'privacy' | 'terms', tips: TipsApi | undefined): string =>
  `${SITE}/${name}.html${tips?.way.kind === 'store' ? '?from=play' : ''}`;

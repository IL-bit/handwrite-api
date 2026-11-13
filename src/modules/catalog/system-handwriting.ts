import { SYSTEM_HANDWRITING_RELEASES } from '../compiler/handwriting/system-handwriting-assets.js';

export const SYSTEM_HANDWRITING_PROFILES = SYSTEM_HANDWRITING_RELEASES.map(
  ({ code, name }) => ({ code, name }),
);

export const SYSTEM_HANDWRITING_CODES = SYSTEM_HANDWRITING_PROFILES.map(
  ({ code }) => code,
);

export const CUSTOM_HANDWRITING_PRICING_KEY = 'CUSTOM_DEFAULT';

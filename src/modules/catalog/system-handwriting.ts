export const SYSTEM_HANDWRITING_PROFILES = [
  { code: 'INTER', name: 'Inter' },
  { code: 'MONTSERRAT', name: 'Montserrat' },
] as const;

export const SYSTEM_HANDWRITING_CODES = SYSTEM_HANDWRITING_PROFILES.map(
  ({ code }) => code,
);

export const CUSTOM_HANDWRITING_PRICING_KEY = 'CUSTOM_DEFAULT';

/** Mismos valores que gnode-api / G-Earth. */
export const HDirection = Object.freeze({
  TOCLIENT: 0 as const,
  TOSERVER: 1 as const,
  identify(val: number): 'TOCLIENT' | 'TOSERVER' | undefined {
    return val === 0 ? 'TOCLIENT' : val === 1 ? 'TOSERVER' : undefined;
  },
});
export type HDirection = 0 | 1;

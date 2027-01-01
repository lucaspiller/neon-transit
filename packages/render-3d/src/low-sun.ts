import { uniform } from 'three/tsl';

/**
 * How low the sun stands, 0 to 1, below the morning's benchmark height (0 at it and above, and by
 * night): the one number the shade's cool lift (atmosphere.ts) and the lawn's green (grass-look.ts)
 * both follow. Set by the sky glow.
 */
export const lowSun = uniform(0);

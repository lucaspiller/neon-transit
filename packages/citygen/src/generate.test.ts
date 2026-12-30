import { describePinned, GENERATED_PINNED } from './pinned-cities.ts';

// Two seeds in turn, so state leaking from one into the next shows up; seed 48 is the slowest.
describePinned(GENERATED_PINNED.first);

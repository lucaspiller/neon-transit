# Notes for agents

## Generated cities are not fixed

The pinned city hashes (`packages/citygen/src/pinned-cities.ts`) and the goldens are there to catch
changes nobody meant to make, not to freeze the cities. When a change to generation, Road Lab or
anything they use makes for different cities, that is expected: update the pins and goldens in the
same branch, say why in the commit, and check the new cities still pass `validateCity`. Don't
twist a design, or give up a simpler one, just to keep the same hashes.

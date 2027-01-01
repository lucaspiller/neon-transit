# Wider pavements: investigation and plan

Status: built. "As built" below is what shipped; the rest is the plan as first written, kept for
its measurements and reasoning.

## As built

| Street kind (`StreetKind`) | Before | Now                                              |
| -------------------------- | ------ | ------------------------------------------------ |
| lane ("residential")       | 1.8 m  | 1.8 m                                            |
| street                     | 1.8 m  | 2.2 m; 1.8 m in the old town, or if it won't fit |
| avenue                     | 1.8 m  | 3 m                                              |
| boulevard                  | 1.8 m  | 3.5 m                                            |
| sixLane                    | 1.8 m  | 3.5 m                                            |
| oneWay, slip               | 1.8 m  | 1.8 m                                            |

- Road Lab: `verge(type)` is a table (`packages/roadlab/src/network.ts`), 1.8 m by default. The
  narrow street is its own road type, `oldStreet` (the same as `street` but for the pavement), so
  layout, spacing and memo keys follow the type with nothing else to invalidate.
- Core: `StreetFlag.oldPavement` on an edge; `roadType(kind, flags)` maps a street with it to
  `oldStreet`. `streetWidth` and `pavementCentreOf` take the flags; every per-edge caller in sim,
  render and citygen uses them.
- Citygen: `markOldPavements` (`growth.ts`) flags every street whose middle is in the old town (the
  same test that picks the winding style). In `fit.ts`, "Roads overlap" and "Roads too close" first
  narrow a street's pavement before straightening or removing anything, and "Change road type"
  carries the flag round a bend. Avenues and boulevards through the old town keep their new widths.
- Saves: version 17. Loading an older save flags every street, so it draws and walks as before.
- On seeds 42, 7 and 125 every old-town street is narrow, and the fit fallback narrows only 2 to
  4 km of streets elsewhere.

## The ask

Pavements are 1.8 m on every street. Going forward they should be:

| Street kind (`StreetKind`) | Today | Proposed                                                |
| -------------------------- | ----- | ------------------------------------------------------- |
| lane ("residential")       | 1.8 m | 2.2 m                                                   |
| street                     | 1.8 m | 2.5 m                                                   |
| avenue                     | 1.8 m | 3 m                                                     |
| boulevard                  | 1.8 m | 3.5 m                                                   |
| sixLane (airport road)     | 1.8 m | 3.5 m (not in the ask; same carriageway as a boulevard) |

Where there isn't room, above all in the old town, a street keeps today's 1.8 m.

Assumption: "Residential" means `lane`, the 6 m two-lane street with no parking. Nearly all
generated streets are `street` (about 120 km of 165 km on seed 42; lanes are about 5 km), so the
`street` number is the one that moves the cities.

## How pavement width works today

- One number. `verge(type)` in `packages/roadlab/src/network.ts` returns 1.8 for every road type
  (0.35 rail, 2 for paths). The full width of a street is `2 * (types[type].half + verge(type))`.
- Everything follows from it. Road Lab calls `verge()` in about 15 places: the swept road surface
  (`geometry-sweep.ts`), junction pieces and bend radii (`geometry.ts`, `geometry-node.ts`,
  `geometry-plan.ts`), the overlap and spacing checks (`spacing.ts`), zebras, elevation pads, stop
  marks. `packages/core/src/city.ts` turns it into `STREET_WIDTH`, `PAVEMENT_CENTRE` (where people
  walk and wait) and `KERB_HALF`, keyed by street kind.
- Plots follow. `citygen/src/lots.ts` cuts lots back from each street by `STREET_WIDTH / 2`, so
  wider pavements shrink plots automatically. Citygen's fitting (`fit.ts`) resolves Road Lab's
  overlap and spacing problems by straightening, narrowing a street one kind, or removing it, so
  wider streets also mean some streets go.
- Sim: walkers, stops and waiting crowds stand at `PAVEMENT_CENTRE` (`walk-paths.ts`,
  `walkways.ts`, `sim-output.ts`, `transit-outputs.ts`). They follow with no change.
- Render: street furniture, lamps and traffic lights are placed from the kerb, so they stay at the
  kerb and the extra width is free room behind them. One hard-coded copy: `VERGE = 1.8` in
  `render-3d/src/street-life/terraces.ts`. `front-layout.ts`, `front-station.ts` and the map use
  `STREET_WIDTH` and follow.
- Saves hold the generated city (`sim/src/save.ts`, `SAVE_VERSION` 16). An old save's lots were cut
  for 1.8 m pavements.

## What the new widths do to the cities (measured)

A throwaway patch of `verge()` to the proposed widths (no old-town exception), run on the five
pinned seeds and then reverted:

| Seed | Streets | Lot area | Homes  | Old-town homes | `validateCity` |
| ---- | ------- | -------- | ------ | -------------- | -------------- |
| 42   | -1.9%   | -4.1%    | -5.5%  | -5.7%          | 0 problems     |
| 7    | -3.2%   | -4.1%    | -4.8%  | -12.7%         | 0 problems     |
| 48   | -1.3%   | -4.0%    | -0.8%  | -5.3%          | 0 problems     |
| 125  | -1.9%   | -5.6%    | -10.2% | -22.1%         | 0 problems     |
| 186  | -0.9%   | -6.0%    | -9.1%  | -12.2%         | 0 problems     |

(Old town: lots and streets within 560 m of the medieval centre, the radius `growth.ts` grows
medieval streets in.)

Takeaways:

- It works as is: every seed still validates. This is a tuning change, not a rewrite.
- Cities lose 4 to 6% of plot area and up to 10% of homes. Lot counts move both ways, because
  plots split differently.
- The old town takes the brunt: 3 to 8% of its streets go and up to 22% of its homes. That is where
  the 1.8 m exception pays.

## Plan

### 1. Pavement width per street kind (Road Lab)

- Replace the flat 1.8 in `verge()` with a table: lane 2.2, street 2.5, avenue 3, boulevard 3.5,
  sixLane 3.5. Keep oneWay and slip at 1.8 unless we want them wider too (the Road Lab editor uses
  them; citygen doesn't).
- `geometry.ts` exports `sidewalk = verge('street')`, used for bend handles and outer junction
  corners, and `core/src/roads.ts:172` uses `verge('street')` behind a path. Each should use the
  verge of the road at hand, or the corners come out wrong on wide streets.
- `terraces.ts`: drop the `VERGE = 1.8` copy and use the street's real verge.

### 2. A narrow-pavement street (the old-town exception)

The verge depends only on road type today, so a per-street exception needs a per-street bit:

- Add `StreetFlag.oldPavement = 16` in `core/src/city.ts` (the flags byte has room; add it to
  `knownFlags` in `validate.ts`).
- Road Lab `Road` gets an optional `narrowVerge?: true`, carried over from the flag in
  `streetNetwork()` the way `bridge` is. Add `roadVerge(road)`; the `verge(type)` callers that
  have a road switch to it. `spacing.ts` and the layout memo (`memo.ts`) must key on it too, or a
  cached layout is reused at the wrong width.
- `STREET_WIDTH`, `PAVEMENT_CENTRE` (and the 2D map widths) become functions of the edge:
  `streetWidth(edges, e)`, `pavementCentre(edges, e)`. About 15 call sites in citygen, sim,
  render-3d and render-map; all already have the edge index to hand.

Who sets the flag:

- **Old town:** `growth.ts` already knows a street is grown in medieval style (`styleAt`). Streets
  and lanes grown there get `oldPavement`. Avenues and boulevards through the old town get the new
  widths.
- **When it doesn't fit elsewhere:** in `fit.ts`, `untangle` already narrows a wide street one kind
  before removing anything. Add a step before that: set `oldPavement` on the offending street. A
  street keeps its kind and lanes and only loses pavement, which is cheaper than losing a lane or
  the whole street.

### 3. Saves

Bump `SAVE_VERSION` to 17. Loading an older save sets `oldPavement` on every edge, so it draws and
walks exactly as before, with lots that fit. New cities get the new widths.

### 4. Hand-built maps and tests

- `sim/src/test-maps.ts` and `town-map.ts` place lots from `STREET_WIDTH`, so they follow, but their
  blocks are fixed size: check the town still has room for houses and depots.
- `render-3d` tests with fixed distances (`roads.test.ts`, `build-outs.test.ts`,
  `trees/placement.test.ts`, `street-life/median.test.ts`) may need new numbers.
- Update the pinned hashes (`citygen/src/pinned-cities.ts`) and the goldens (`yarn golden`), and
  run `yarn citycheck --seeds 200` so more than five seeds validate. Per AGENTS.md this is expected;
  say why in the commit.

### 5. Look

Check before and after with `yarn shot city --seed 42 --poses … --compare <main worktree>`: an old-town
street (should look unchanged), a street with parking, an avenue and a boulevard with stops. The
extra pavement is empty until street life uses it. Worth a later pass: put trees, benches and
terraces in the new room (`street-life/pavement.ts` `ACROSS`, `terraces.ts` `LEAST_BEHIND_KERB`).

## Order and size

1. Steps 1 and 3 with the table only (the flag exists but only the save loader sets it): small, and
   valid on its own. It gives the numbers measured above.
2. Step 2: the flag through Road Lab and core, set in growth and fit. This is most of the work and
   wins back most of the old-town loss.
3. Step 4 pins, goldens and a 200-seed citycheck, with step 5's screenshots.

Roughly one focused session for 1, one or two for 2, and the pins and goldens at the end of each.

## Open questions

- Is "Residential" `lane`? If it means `street`, streets would be 2.2 and the city loses less.
- Should sixLane (airport road), oneWay and slip change?
- Old-town exception: medieval-grown streets only, fit's "when it doesn't fit" step only, or both
  (recommended)?

# City tiles: edits that cost the same in any size of city

An edit to the city (a depot today, player-built roads soon) makes a new `City`. Everything worked out from the city is then worked out again for the whole map: the street network, its lanes, the zones, the height fields, crossings and who gives way. At 3 km that's about 130 ms outside routing. At 18 km it would be about 5 s.

This doc splits the city into square tiles. Each edit records which tiles it touched, and each structure built from the city copies the untouched tiles' part from the city before the edit and works out only the rest. The principle: the cost of an edit follows the size of the edit.

Routing (the walking trees and the route table) grows with the square of the map and needs its own change (hierarchical routing, below). It builds on the same tiles.

## What an edit costs today

Measured on seed 42 (3 km, 2,469 nodes, 3,119 streets, 334 zones), placing a depot, each piece worked out cold for the new city. `packages/cli/src/tmp-parts.ts` did the timing; it isn't kept.

| Piece                                                    | ms       | Grows with      |
| -------------------------------------------------------- | -------- | --------------- |
| Depot check (`depotJunction`: layout, problems compared) | 16 to 24 | the map         |
| `RoadNetwork` (with `StreetLanes`)                       | 18 to 28 | the map         |
| Height fields, every layer                               | 23 to 28 | the map         |
| Walking graph (`walkingFor`)                             | 25 to 30 | the map         |
| Zones (`zonesOf`)                                        | 15 to 18 | the map         |
| Lane links, crossings, priorities                        | 20       | the map         |
| Walking trees to every zone                              | 420      | the map squared |
| Route table                                              | 90       | the map squared |

Pass 2 of the edit-cost work hid all of this by doing it ahead, a piece per frame. That works while the total is under a second or so. At 36 times the area it isn't, and a player dragging roads won't wait.

## The pieces

### Tiles

A tile is a square of `TILE_SIZE` metres (256 m: 12 by 12 at 3 km, 71 by 71 at 18 km). A node belongs to the tile it stands in. A street belongs to the tile of its first node. A lot belongs to the tile of its first corner.

`cityTiles(city)` returns, per tile, its node, street and lot ids (CSR arrays). It's cached per `City` like `cityRoads`.

### The edit record

`CityEdit` says what an edit changed:

- `before`: the city it was made from.
- `nodes`, `streets`, `lots`: the ids it added or changed. Ids it didn't list keep their meaning and their data. Lots taken out of use are listed as changed.
- `area`: a box round everything it changed, in metres.

`recordEdit(city, edit)` keeps it with the new city (a `WeakMap`, like the other caches) and `editOf(city)` reads it. The depot edit records one. Player road edits will record one too.

The ids rule matters: an edit appends new nodes and streets and may change some in place, but it never renumbers the rest. The depot edit already works this way (the split street keeps its id, the rest and the access road go last). Road Lab's `removeRoad` compacts ids today, so road removal will need tombstones or a map (see `docs/ingame-editing-design.md`).

### How a structure patches

Each structure built from a city does the same thing:

1. If `editOf(city)` is set and the structure was built for `edit.before`, patch.
2. Otherwise build it whole, as now.

A patch copies the old structure's arrays (a `memcpy`, about a millisecond at 18 km) and works out again the entries in the **dirty tiles**: the tiles the edit's `area` touches, grown by a margin for anything that looks at its neighbours (a junction's arms, a lot's front street, a height field's blend).

Patching has to give exactly what building whole gives. Every patch has a test that builds the structure both ways after a few edits and compares them field by field. That way the sim's hashes don't move.

## The order to build it in

Each step is measured on its own and merged on its own.

1. **Tiles and the edit record.** `cityTiles`, `CityEdit`, `recordEdit`, `editOf`. The depot edit records its edit.
2. **`RoadNetwork` and `StreetLanes`.** Per-street arrays copied, dirty streets worked out again, the node CSR rebuilt (cheap) or patched.
3. **Height fields.** The elevation grid is already tiled lazily (`elevation-grid.ts`); untouched tiles come over from the old city's layers.
4. **Zones and the walking graph.** Per-lot and per-node arrays patched in the dirty tiles.
5. **Lane links, crossings and priorities.** Per junction, reused where the junction's `NodePlan` didn't change.
6. **The depot check.** Road Lab's problems worked out only in the dirty tiles, compared with the old city's there.
7. **The page and scene workers.** Post the edit record to the workers, not the whole city, and patch the street job (lamps, traffic lights) per tile.

Steps 2 to 6 take the sim-side edit from about 130 ms to a few ms at any map size. Step 7 does the same for the page.

## Routing on tiles, later

The walking trees (one shortest-path tree per zone, each over the whole map) and the route table (next hop per zone and directed street) grow with the square of the map. At 18 km they'd be about 21 GB and minutes to build. They need:

- Districts made of tiles (a kilometre or two), exact paths inside each, and a small table between the districts' border nodes.
- A trip's path found when it starts, from that, and cached.
- An edit that redoes one district's inside and the border table.

That's a separate piece of work once steps 1 to 6 are in.

## How to check it

- The equivalence tests: patched equals built whole, for every structure, after several edits.
- `yarn test`, and the sim hashes unchanged.
- An edit's cost on seed 42 and on a 6 km city (seed 42 four times over, side by side): the per-structure cost of an edit should be the same on both.

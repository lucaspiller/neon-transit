# Reference cities

Real European towns as test material for citygen: the terrain as a height grid
in our format, and the real street network as our street graph. We run citygen
on the real terrain and compare its streets with what really grew there.

Built by `yarn refcities` (see `tools/reference-cities/main.ts`). Raw downloads
are cached in `.cache/reference-cities/` (git-ignored); this folder holds only
the converted files.

| City      | Centre (lat, lon) | Why                                                                                           |
| --------- | ----------------- | --------------------------------------------------------------------------------------------- |
| bruges    | 51.2089, 3.2247   | Flat medieval core inside an oval canal ring where the walls stood; canals everywhere.        |
| krakow    | 50.0580, 19.9390  | Planned 13th-century grid core, the Planty ring on the old walls, Wawel hill and the Vistula. |
| cologne   | 50.9375, 6.9500   | Roman and medieval core on a big river, semicircular Ring boulevard, Deutz opposite.          |
| ljubljana | 46.0500, 14.5060  | Small river town wrapped around a castle hill, old core on both banks.                        |
| prague    | 50.0870, 14.4130  | Four grown-together towns across a river, castle hill.                                        |
| dubrovnik | 42.6475, 18.1000  | Walled harbour town on a steep coast, stepped lanes.                                          |
| lisbon    | 38.7110, -9.1350  | Steep hills with stairs around the planned Pombaline Baixa grid, on an estuary.               |
| bergen    | 60.3940, 5.3240   | Harbour town on a fjord inlet between steep mountains.                                        |
| siena     | 43.3186, 11.3307  | Hill town without water: streets along three ridges.                                          |
| barcelona | 41.3830, 2.1750   | Medieval Ciutat Vella next to the planned Eixample grid, by the sea and port.                 |
| tbilisi   | 41.6925, 44.8050  | Old town in a river gorge under a fortress ridge.                                             |

## Files

Each city is a 3000 m square centred on the point above, in a local
equirectangular frame: metres, origin at the south-west corner, x east, y
north, like a generated city.

- `<city>.heights.bin`: 257 × 257 heights in metres, little-endian Float32,
  row 0 at the south edge, column 0 at the west edge; sample (i, j) sits at
  x = i · 3000 / 256, y = j · 3000 / 256 (as `sampleGrid` in
  `packages/core/src/city.ts` reads it). Water is below 0.
- `<city>.json`: metadata (`centre`, `size`, `samples`, `level`, `sources`,
  `why`) and the street graph: `nodes.x`, `nodes.y` (0.1 m) and
  `edges.from`, `edges.to`, `edges.kind` (`StreetKind`), `edges.flags`
  (`StreetFlag`).

Load one with `loadReferenceCity(name)` from `tools/reference-cities/load.ts`.

## How the terrain is made

1. DEM heights at each grid point, bilinear between the pixels of the zoom 14
   Terrarium tiles (about 6 to 7 m per pixel; the data under them is mostly
   30 m SRTM / EU-DEM class in these places, so stairs, quay walls and cliffs
   are smoothed over a few grid cells).
2. Water from OSM: `natural=water` ways and multipolygons (without
   `water=basin|fountain|reflecting_pool|wastewater|pool|swimming_pool`, covered
   or underground water), `waterway=riverbank|dock`, and the sea from
   `natural=coastline` (sea is right of the line). Each grid cell is tested at
   4 × 4 points; a sample is water when at least 35 % of its cell is. Rivers
   mapped only as a centre line (no area) are not water.
3. `level` = the lower quartile of DEM heights of land samples next to water,
   capped at the 5th percentile of all land (so a pond on a hill doesn't set
   it); without water, the 5th percentile of land. Land becomes
   `max(dem - level, 0) + 1.5` (shore at about +1.5 m, as citygen's terrain),
   rounded to 0.1 m; water becomes -3. One level per city: a river that drops a
   few metres across the square leaves its upstream banks a few metres high.

## How the streets are made

OSM ways with `highway` in motorway, trunk, primary, secondary, tertiary (and
their `_link`s), unclassified, residential, road, living_street, pedestrian,
steps, and `service` with `service=alley`; without `area=yes`; tunnels dropped
(they cross other streets without a junction), building passages kept.

| OSM `highway`                           | `StreetKind`  |
| --------------------------------------- | ------------- |
| motorway, trunk, primary                | arterial (4)  |
| secondary, tertiary                     | avenue (2)    |
| any of the above with a ring-like name  | boulevard (3) |
| unclassified, residential, road         | street (1)    |
| living_street, pedestrian, steps, alley | lane (0)      |

Ring-like name: ends in `ring`, `gürtel` or `vest`, or contains `boulevard`,
`bulevar`, `bulwar`, `ronda`, `podwale`, `příkop` or `wall`. A heuristic: it
finds Cologne's Ring and Bruges's vesten, misses Kraków's Planty streets.

Flags: bridge from `bridge=*` (not `no`), stairs from `highway=steps`, narrow
for pedestrian, living_street, alley or a `width` under 6 m.

Ways are clipped to the square, split at every node shared by two ways or at a
way's end, and the points between junctions are thinned (Douglas–Peucker,
1 m). Points that round to the same 0.1 m are one node. Stairs that dead-end
are removed repeatedly, since the footways they joined are not kept. Dual
carriageways stay as 2 lines, and flyovers cross without a node, so the graph
is planar apart from a few places.

## Sources, licences and attribution

- Streets and water: © OpenStreetMap contributors, available under the Open
  Database License (ODbL) 1.0, https://www.openstreetmap.org/copyright.
  Fetched through the Overpass API (overpass-api.de); the OSM data timestamp
  is in each `<city>.json` under `sources.osmTimestamp`. The street graphs and
  water masks here are derived databases under the ODbL: keep this notice
  with them.
- Elevation: AWS Terrain Tiles (Registry of Open Data on AWS,
  `s3://elevation-tiles-prod`, Terrarium encoding), Mapzen / Tilezen
  joerd. Attribution as listed at
  https://github.com/tilezen/joerd/blob/master/docs/attribution.md, which for
  these places includes: SRTM (NASA, public domain), EU-DEM (produced using
  Copernicus data and information funded by the European Union), ETOPO1 and
  GMTED (NOAA, USGS, public domain), and national datasets where available.

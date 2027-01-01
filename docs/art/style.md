# Neon Transit: style bible

This is what the city should look like, written down so a generator can be judged against it. The agent reads it before critiquing a contact sheet, and Luca's approval of a sheet is the final check. When a sheet and this doc disagree and the sheet looks better, change the doc.

The one-line version: an alternative near future in an unnamed Northern European metropolis with Baltic character. Old and contemporary buildings stand alongside European vehicles with newer technology fitted over time. At night, warm interiors and restrained neon light the city and catch in reflections.

Think of an expensive model railway with premium die-cast vehicles: believable little vehicles and buildings, clear shapes, and enough detail to suggest a history. Keep real wheels on the road. Different eras sit together: an old cab might have a newer sensor or an electric conversion while its neighbour still runs older equipment. Use industrial numbering, fictional brands and municipal colours to give the city character without fixing it to a real place.

## Visual references

The 2 concept images are art references, not screenshots of the game. Use them to judge the intended shapes, atmosphere and level of detail.

The [primary metropolis concept](reference-metropolis.webp) sets the overall direction: layered brick and contemporary buildings, pitched metal roofs and dormers, setbacks and terraces, taller offices, warm street-front life and trees. Its original arched, glazed barrel-vault metro station, with a warm interior visible through the glass, is the station shape to aim for. Clear transit structures, graphic fictional advertising and restrained neon reflections should still read as a miniature city.

The [secondary industrial concept](reference-industrial.webp) adds older and working districts: reused brick buildings, a chimney, everyday kiosks, bold infrastructure, cables, municipal vehicles and occasional retrofits.

Ignore the real place names, flags, recognisable landmarks, labels and UI in both images, and the angular concrete station roof in the secondary image. Create fictional branding and use functional route information where needed. Neither image fixes the city's name, geography or permanent place identity.

The Baltic night study (in `/Users/luca/code/personal/neon-transit-concept`, branch `concept/baltic-live`) is the look we picked and then brought into the game. It was rendered with the game's engine. Use [its aerial view](study-aerial.webp) for the city from play height: quarters of slate, zinc and copper roofs, warm windows, the lit glass vault of the station, planted medians and lamp-lit squares. Use [its street view](study-street.webp) for street level: wet asphalt between pale pavements, warm shopfronts, blade signs in two or three neon colours, lindens along a planted median, and people in winter coats. The cars and the bus in it are older stand-ins; the vehicles section below is what they should look like.

## What the camera sees

Most of the game is played from 150 to 600 metres up, looking down at 35 to 60 degrees. That decides almost everything below.

- **Silhouette and light beat surface detail.** A building is a dark mass with a pattern of lit windows and a few signs. Detail smaller than about 30 cm is invisible from play height, so it's only worth modelling if it catches light (a lit window frame, a sign edge, a lamp head).
- **Roofs matter.** From above you see more roof than facade. Pitched metal roofs and dormers give way to terraces and flat roofs with plant, vents, antennas, stair huts or a billboard. Give flat roofs enough detail to read without cluttering every surface.
- **Contact sheets are shot closer** (a single asset filling the frame, about 25 degrees down) so problems show up early. Judge them at that size, and imagine them at a quarter of it.

## Palette

The ground and structures stay close to black at night. Emissive light gives the city its colour, with brighter painted vehicles and signs as deliberate exceptions. These hex values match the 2D map's land-use colours in `packages/render-map/src/map-view.ts`, so the two views read the same.

| Role                       | Colour                    | Hex                    |
| -------------------------- | ------------------------- | ---------------------- |
| Homes (windows)            | warm amber                | `#ffa63d`              |
| Offices (windows)          | cyan                      | `#24e1ff`              |
| Retail (shopfronts, signs) | magenta                   | `#ff2bd6`              |
| Leisure and parks          | acid green                | `#b4ff2b`              |
| Industry                   | orange-red                | `#ff4a1c`              |
| Schools                    | pale lilac                | `#d2c4ff`              |
| Sodium street light        | deep amber                | `#ff9a3c`              |
| LED street light           | cold white                | `#cfe6ff`              |
| Sky glow, overhead         | dark grey-blue            | `#0e1222` (x1.5 in 3D) |
| Sky glow, horizon and haze | cool grey                 | `#3a4258` (x1.5 in 3D) |
| Ground, asphalt            | near black, slightly blue | `#0a0b12`              |
| Stone, plaster             | dark warm grey            | `#2a2624` to `#4a4440` |
| Concrete                   | dark cool grey            | `#2b2e33` to `#45494f` |
| Glass (unlit)              | blue-black, glossy        | `#05070d`              |

A city sky is never black. Its own light comes back off haze and low cloud, so the sky is a dull cool grey, brightest at the horizon, and it lights every wall and roof a little. No surface in the city reads as pure black.

Keep unlit buildings around 30% brightness in albedo or below. The table's wall, roof and stone colours are what each surface is, and the 3D shader lifts them by 2.2 in linear light (about 1.4 on screen) on top. Without that the whole city was one black mass and roofs didn't read at all from above.

Vehicle paint and safety markings can be lighter: an ambulance needs readable pale paint, a recovery truck needs its yellow, and a refuse truck can carry muted teal. Use off-white rather than pure white for paint, keep the surrounding city dark, and check that these colours still read under night lighting. Neon belongs on signs and lamps and in their reflections, not on every panel.

## Emissive budget

Bloom does 60% of the look, so emissive is the most important thing a generator outputs, and the easiest to overdo. Rules of thumb, as share of a building's visible facade area:

- **Lit windows:** 15 to 40% of windows lit on homes, 30 to 70% on offices. Never 100%. Never a perfectly regular pattern: whole floors dark, a run of lit windows, one odd colour.
- **Window intensity:** a lit window is 1.4 times the brightness that maps to white before tonemapping, or 0.7 of that for a dimmer room. 2 levels and no more: a spread up to 4x turned the city into bloomed white dots that fought the signs. Signs are brighter (4 to 8), so they're the first thing the eye finds.
- **Big panes glow less each.** A curtain wall's windows are most of the facade, so the shader dims each pane by its area. The first tower sheet without this was a solid cyan column with no dark mass left.
- **Interiors are dim.** Shop windows, lobbies and bus interiors sit at 0.3 to 0.8, well under a window light. Anything brighter reads as a flat white slab once it's bigger than a window.
- **Signs:** 0 to 2 big signs per building, plus small stuff at street level. A sign is a shape (a blade, a box, a strip) with a bright edge or face. Use graphic fictional brands, abstract glyphs or functional route information where appropriate.
- **Accent strips:** at most one per building (a roofline strip, a crown band on a tower, a stair light). They outline the silhouette.
- **Vehicles:** headlights, tail lights and destination signs pick out a vehicle at night. Keep the body and its livery readable around them; a bus interior stays dim.

If a sheet looks like a Christmas tree, cut emissive area before cutting intensity.

## Materials

Surfaces are mostly dark and a bit rough. Wetness lowers roughness on horizontal surfaces and at the base of walls, so they catch nearby lights. The shapes and colours must work in dry daylight and at night too, without relying on a temporary rain setup.

- **Stone and plaster** (older buildings): warm dark grey, low-frequency stains, darker toward the ground, streaks under windows.
- **Concrete** (later buildings): cool grey, panel joints, rust or water streaks from fittings.
- **Glass** (offices and towers): very dark, smooth, a little metallic. Lit by the windows behind it. Station glazing can reveal a warm interior through the arched roof.
- **Metal** (fittings, vehicles, poles): dark, mid roughness, worn brighter on edges.
- **Painted** (vehicles and signs): muted, readable colour with lighter safety markings where needed. Use wear sparingly at exposed edges and working parts.

## The night street

How the game now looks at street level and from just above it, after the port of the Baltic night study. Values are the ones in the code, so change them there first.

- **Ground and pavement.** Roads stay near black and wet (asphalt `#0a0b0e`), with pavement and kerbs paler (`#4c4a47`, `#5e5c58`) so the road reads as a dark band between them from above. Bare earth is a dark damp `#141318` to `#161a14`. Lamp pools sit on top as warm patches. The pavement is the one place the "close to black" rule bends, on purpose.
- **Warm windows.** Lit homes are mostly `#ffb45a`, with `#ffbc6e` for the paler ones (about 55 to 45), always at the two intensity levels above. The odd accent window takes the district's colour.
- **Neon by quarter.** Every quarter picks one of five sets of three sign colours (`quarterNeon`), shared by all its shopfronts and blade signs, so a street keeps one look and a different street gets another. No fourth colour on a building.
- **Shopfronts have moods.** Most are an amber room, some a dim orange bar, and goods shops are sometimes a cool white pharmacy. Cafés carry a back-lit menu board of short lines with prices. Interiors stay dim (the emissive budget), with stock on lit back shelves.
- **Blade signs** are columns of neon tube letters in a frame, often with a bent-tube pictogram (a cup, a bed, a cross). Past the distance where a letter is a pixel, they fall back to an even glow.
- **Winter trees.** Streets and squares are mostly linden and maple, parks add oak, birch, rowan and a few conifers, wild ground and slopes are pine and spruce. About 8% of broadleaves stand bare and 18% thin, picked by each tree's own seed; conifers keep their needles. A tree is the same tree at every level of detail, only simpler further off.
- **People.** Nine types (commuter, parka, umbrella, elder, kid, bag, pram, dog, sitter) in muted winter coats, with now and then a yellow, red or orange one. They are die-cast figures with three levels of detail, changing at 70 m and 240 m from the camera, one draw per type and level. Sitters take café chairs and benches.
- **Skyline.** A faint ring of made-up rooftops, spires and chimneys 1.7 km or more out, in one flat colour just under the horizon glow and dissolving into the ground haze. It is an outline for depth, never detail, and it fades out once the camera is 70 m up.
- **Traffic lights.** Graphite poles and heads, like the street lamps, on a black backboard whose thin off-white rim is the one detail that reads at night. A pole stands at the kerb by the stop line, with a repeater across wide junctions, and boulevards and six-lane roads get an overhead frame with a head over each lane and a cool LED line under the beam. Trams get their own bar signals and walkers a small head with a figure. Red and amber show together for the last 2 s before green, as in Nordic and Baltic cities. By day a lit lens is lit glass, not a glow. From a block away the lenses dim, and further out each head becomes a small coloured pinprick so a junction still reads.
- **Level crossings** use the traffic lights' style: graphite post, rimmed black board, St Andrew's cross, twin red lenses flashing in turn and a red and white boom. They are a model only for now, because the city has no street-level rail.
- **Airport.** A terminal with a lit glass curtain wall (cooler departures above, warm below), a shallow barrel roof with a deep overhang, gate stubs on legs and a control tower. Airliners carry five fictional carriers (Baltica, Nordwing, Skarra, Vesper, Aurel): a muted tail colour with a pale mark on the fin, and the cheatline following the tail.
- **Wet streaks.** Wet roads reflect lamps, signs and car lights as broken streaks that point at the light and slide as the camera moves. Close to the road they are long and thin; from high up they stop being drawn at all.

## Buildings and quarters

The city's age shows in its outline. Each archetype has a shape you can name from the skyline alone, and the city reads as separate quarters rather than one grey mass.

- **Quarters.** Every lot belongs to a quarter of about 260 m (`quarterSeed` in `packages/render-3d/src/fit.ts`). Buildings in a quarter share a facade family, a roof form and covering, a plaster palette and how keen the street is on solar panels. Each building still picks its own height, massing and rhythm, so a street reads as one place of many buildings, and the next quarter over looks different.
- **Tenement** (the old core): narrow, 4 to 7 floors, a cornice, and a roof the quarter mostly agrees on: a slate or zinc mansard with dormers, a pitched tile roof, or a flat roof with plant behind a parapet. Chimneys. Plaster in deep oxblood, brick red, ochre and grey. A shopfront or a lit door on the street side. Side walls are blank party walls unless they face open ground.
- **Roof coverings:** slate `#2c3138`, red tile `#5a2618`, zinc `#737c84`, dark zinc `#3c434b`, green copper patina `#3f7666` and new copper `#7a4630`. A quarter uses three or four of them. From above, the roofs are a big part of what makes the city read as Baltic.
- **Mid-rise block** (the later quarters): 5 to 10 floors in one of five facade families (punched concrete, ribbon windows, brick, tile grid, render), each with its own window rhythm. It is one of four shapes: a single block, a set-back top, a podium, or a taller wing beside a lower one. A lower roof becomes a planted terrace with tubs, a small tree and pale pavers. Every street wall gets relief (balconies, full-height fins or a ledge at each floor), and the top gets a cornice. The flat roof has plant, some solar panels kept clear of it, and now and then a billboard.
- **Facades up close.** Windows sit in real 20 to 30 cm recesses with sills, and some with hoods. A block without shops has a lobby set 1.8 m back with a warm lit back wall, under a 2 m canopy with its own downlight. The ground floor is taller, with glazing 40 cm back between piers under a lintel.
- **Tower:** 12 to 40 floors, 1 or 2 set-backs, a lit crown, a mast with a red aircraft light.
- **Station:** the arched, glazed barrel vault with its warm interior showing through the glass, so transit reads from above.

Fit buildings to their lots and keep irregular footprints where they occur.

## Streets and squares

The street is where the city feels lived in. It is placed from the city alone, the same at every level of detail.

- **Boulevard medians:** granite kerbs, a paved middle band carrying the double lamps with short warm lanterns beside it, lime trees in square pits, and low clipped hedges in uneven runs with gaps. Medians stop short of crossings and junctions and leave tram track alone.
- **Café terraces and pavement furniture:** tables, chairs and umbrellas outside cafés, with people at about two in five tables. Benches, bins and planters along the pavement, always kept clear of doorways.
- **Shop forecourts:** one level surface of paving at the shop floor's height, darker further off.
- **Squares and parks:** paved squares with trees, planters and lamps that still look planted from 140 m up, and parks with paths, lawns and the winter tree mix.
- **Bus stops:** a shelter on the kerb, with queues of people at busy stops. Nothing that marks a stop is drawn on the road. How many are waiting shows as a thin lit strip along the shelter's roof edge, filling up with the queue: teal, amber from 20 waiting, pink from 60 (more than a bus seats). From about 220 m a small badge with the count floats over the stop.
- **Selection:** one marker for anything you pick. Close up, corner brackets on the ground round it; from 60 m a beam that widens with distance so it reads zoomed out. The model itself is never tinted, and the marker fades out after 5 s with no input.

## Vehicles

Every vehicle is a premium die-cast miniature: sculpted, tapered and bevelled, with real wheels on the road. Never a stack of boxes, and never a cute "game character". Private vehicles are European road vehicles adapted over time. Public transport is current and civic. A few old and new designs sit comfortably in the same street.

Spend geometry on the profile: taper the cab and body, slope the windscreen, shape the roof and wheel arches, and give edges a face that catches light. Even the high level of detail should have a shaped silhouette. Use simple face colours for panels, stripes and markings; avoid spending triangles on tiny grilles, bolts and trim that disappear at play height.

### Cars, vans and working vehicles

Start with a recognisable cab, wheels and working body. Add technology as a distinct fitted part, such as a sensor housing, charging equipment or a replacement light bar.

- **Car makes.** Four fictional makes, each with a design language you can name from above:
  - **Kroner:** older German saloons. The 320E is in dark red, with twin kidneys and quad round lamps in a dark band, and a visible electric retrofit. The Kroner taxi is a W123-style saloon.
  - **Vektor:** Eastern European and old VW boxiness, including the Vektor Estate and panel van.
  - **Nordwerk:** Swedish, upright and safe.
  - **Sfera:** a modern, compact, aerodynamic EV.

  Retro character is fine on private cars, and a fitted near-future accessory sits on top of each.

- **Working vehicles:**
  - **Recovery 04:** yellow, with a dark crane and a large industrial 04.
  - **Refuse:** muted teal, with a distinctive rear loading end.
  - **Ambulance:** pale, with blue lights and clear medical markings.
  - **Fire engine and police car.**
  - **Lorries and vans:** articulated lorry, cement mixer, reefer, parcel van and utility van.

  The working end of each should read from above and from behind.

- **Brands and graphics.** Liveries, shop signs, billboards and shelter posters all come from one library of fictional brands, `packages/assets/src/brands.ts`. Each brand has a mark, a dot-matrix wordmark, a palette and a livery style (band, stripe, diagonal, chevrons or full). Use industrial graphics with a purpose: fleet numbers, hazard stripes, service symbols and fictional lettering at different scales. Never use a real brand. Let paint, replacement parts and restrained edge wear suggest age; avoid uniform rust or noise.

### Buses, trams and trains

Public transport is the city's public face: modern and civic, built to the same miniature standard as the cars, never retro.

- **One fleet scheme for buses and trams:**
  - an off-white body with one continuous dark glass band down the side
  - the line colour as a frame round the windscreen, a sweep up the rear corner and a thin roof-edge line
  - a big raked windscreen that wraps into the sides, a thin LED band, compact headlamps, and a destination display above
  - deep skirts over the wheels, the sides leaning in above the glass, and a smooth roof fairing over the batteries and air-con

  The line colour changes per line (`LINE_COLORS`, eight colours from the land-use palette) and the scheme stays the same.

- **Bus:** a 12 m battery-electric low-floor bus, a made-up cousin of current Nordic city buses.
- **Tram:** a modern low-floor articulated tram with a slightly pointed nose. The glass band carries on over the dark joints, and both end cars are finished as cabs, because it runs both ways.
- **Commuter train:** a 4-car bi-level electric unit, about 25 m per car, in graphite with a silver upper band and roof fairings, and one amber neon belt line round the whole train. Its single-arm pantographs lie stowed in roof wells.
- **No wires.** The city has no trolley or tram wires. Buses and trams run on batteries and have no pantographs.
- **No mirrors** on buses, trams or trains. At play height they only add noise.
- **Glass and doors:**
  - Doors are glazed, and the window band runs through them at the same height, with a thin dark frame at each door's edges.
  - The windows use the shared `cabin` material: dark smoked blue-grey glass with a faint cool glow by day, and at night the cabin lit warm behind it.
  - Interiors stay dim (see the emissive budget).

### Material groups

Every vehicle builds into the same groups, so the city can light and tint them alike:

| Group  | What goes in it                         |
| ------ | --------------------------------------- |
| paint  | the body and its livery                 |
| cabin  | windows onto the cabin                  |
| metal  | chrome, wheel rims, bright fittings     |
| rubber | tyres, seals, dark trim                 |
| glow   | headlamps, tail lamps, signs, LED bands |

Paint uses off-white rather than pure white. At night the city's vehicle paint goes through `nightPaint`, which keeps pale paints from turning violet under the blue sky.

### Levels of detail

Every vehicle has five levels, and the city picks one by distance from the camera:

| Level    | Used from | What it is                                                      |
| -------- | --------: | --------------------------------------------------------------- |
| ultra    |       0 m | the close-up: everything, including interiors behind open doors |
| high     |      20 m | the full shape, with simpler fittings                           |
| standard |      80 m | what most of the city is drawn at                               |
| low      |     200 m | the outline in colour blocks                                    |
| lowest   |     300 m | a few shapes                                                    |

A vehicle holds its level 2 m past the 20 m line and 6% past the others, so one sitting on a line doesn't flicker. Every fleet is built when the city loads, so switching never stalls.

**The switch must not show.** A far level keeps the silhouette, size and livery of the level before it, along with its glass heights and colour and its night brightness. Drop small parts (roof gear, mirrors, wheel detail) before anything that changes the outline or the colour. Check every switch with `yarn shot asset <name> --review`, which puts each level beside the one it replaces at the distance where it takes over (`pop.png`), by day and at night.

Other things use the same idea at their own distances:

| What                 | Levels                    | Switch distances    |
| -------------------- | ------------------------- | ------------------- |
| Buildings            | full, medium, low, lowest | 0, 100, 400, 1200 m |
| People               | three                     | 0, 70, 240 m        |
| Traffic light heads  | full, boxes, a lit point  | 0, 70, 320 m        |
| Walkers' light heads | full, boxes, gone         | 0, 60, 220 m        |

### Triangle budgets

These are the limits the asset tests hold every seed under (`BUDGET` in `packages/assets/src/generators.test.ts`). Spend them where the silhouette and light response improve. Simplify small fittings first at lower levels. Each level must come in under the one above it.

| Vehicle                                       | Ultra | High | Standard | Low | Lowest |
| --------------------------------------------- | ----: | ---: | -------: | --: | -----: |
| Car makes, taxi, panel van, police car        |  2001 |  500 |      240 |  60 |     40 |
| Ambulance, parcel van, utility van            |  2501 |  550 |      250 |  65 |     41 |
| Truck (bare rigid 6x4; three-axle up to 2801) |  2501 |  500 |      240 |  60 |     40 |
| Recovery, refuse, fire engine                 |  4001 | 1000 |      450 | 100 |     55 |
| Cement mixer, reefer                          |  4001 | 1000 |      450 | 100 |     60 |
| Articulated lorry                             |  5001 | 1200 |      550 | 120 |     65 |
| Bus                                           |  3350 | 1950 |     1600 | 175 |     66 |
| Tram, whole (four cars)                       |  8400 | 3300 |     2550 | 480 |    170 |
| Tram front car alone                          |  2300 |  920 |      740 | 156 |     58 |
| Commuter train, whole (four cars)             | 14800 | 6800 |     4100 | 730 |    255 |
| Commuter train front car                      |  3800 | 1900 |     1120 | 210 |     70 |
| Commuter train middle car                     |  3450 | 1400 |      860 | 140 |     48 |

Transit budgets are about 10% over the worst of seeds 1–20, with open doors. The city draws thousands of cars, so their standard level is the one that matters most for frame rate.

Buildings, at medium and lowest:

| Building | Medium | Lowest |
| -------- | -----: | -----: |
| Tenement |   2000 |    100 |
| Mid-rise |   3000 |    150 |
| Tower    |   3000 |    250 |
| House    |   1000 |     60 |
| Shed     |   2000 |        |
| Terminal |   2500 |        |

The frontage in front of each building near the camera has 1200 at medium and 2500 at full.

## Building a new building

The recipe the houses, tenements and depots follow. The depot (`packages/assets/src/generators/depot*.ts`, `packages/render-3d/src/transit-depots.ts`) is the worked example. Reuse the shared code below; don't fork it. For the look itself see [Materials](#materials) and [Buildings and quarters](#buildings-and-quarters).

- **Walls.** Brick and render are drawn by the facade shader (`packages/assets/src/facade-dress.ts`), never by textures. Pick a finish with `WALL_STYLES` (`plain`, `brick`, `render`, `stone`) and put it in the wall's paint: `facade` is `[bay, storey, 0, seed]` and the last `windows` value is `usePair(land use, land use, style)` (see `skin()` in `generators/depot-skin.ts`). Mortar, per-brick tone, the string course, the stone plinth and the stains and streaks all come from the shader, keyed off the wall's uvs in metres, and fade with distance. Give every box in a wall the wall's own uvs so neighbours shade alike.
- **Windows and glass.** Windows are drawn by `packages/assets/src/facade-glass.ts`: shaded reveals, glazing bars, dark glass that reflects a soft sky, and lit glass with a room behind it (ceiling-light falloff, curtains, a lamp). The lit share is the third `windows` value (about 0.6 is a busy wall); the shader lights roughly 1.15 times it. Lit tones stay warm (`#ffb45a`, `#ffbc6e`) as in [The night street](#the-night-street). A bay door shows a dim interior, not a lit card: a dark back wall with a few lamps, roof beams and a bus or tram parked in it with its windscreen lit (`bayFittings()` in `generators/depot-shed.ts`). Halls and workshops use `Pane.bare`, which drops the curtains and lamp and draws the window as `hallGlass()` instead: many small panes (about 0.55 by 0.6 m) in a steel grid, each a shade of its own, dark ones showing the sky gradient and a few lit warm at night (a lit window lights most of its panes, a dark one keeps a few; by day the lit ones are only a pale glow). A saw-tooth's north light is such a window on a vertical face of `render` wall, not a coloured bar.
- **Roofs.** Pitched roofs take a covering from `packages/assets/src/roof-cover.ts` (`slate`, `clay`, `seam`): courses, tone variation, moss and streaks toward the eaves. Choose one with `pickCovering(random, only?)` and paint it with `coveringPaint(cover, bold?)` (`generators/roof-trim.ts`; `bold` 1 is for a big roof seen from a distance: more tone between slates and panels, darker joints, and the courses kept to a greater distance; the depot also lays its uvs at half scale so its courses are large enough to read from the road), then add ridge and hip rolls and gutters with `roofTrim()`. Draw the covering's roll from its own `Random` stream (the depot uses `new Random(seed * 53 + 11)`), so adding a part elsewhere doesn't reshuffle every roof. Coverings stay dull at night: no emissive, no lamp wash.
- **Frontages.** Where a building's front meets the pavement, the forecourt ramps from `lotFloor` up to the pavement (`forecourtFront` in `packages/render-3d/src/front-layout.ts`), the ground is held under it (`groundCaps` in `packages/render-3d/src/floors.ts`), and furniture stands on `forecourtTop` (`packages/render-3d/src/street-life/terraces.ts`). Paving is the `paving` material (flags, joints, puddles) over a plain grey colour from the shop forecourts' range, never the facade shader's stone, which brightens under the lamps: a depot yard's is `PAVING` in `generators/depot-skin.ts`, `0x363534`, a little darker than a shop's because its lamps are strong. Its normals follow the ground's slope, not each triangle's, so a hillside yard shades evenly. The paving must never cut into the terrain or float above it, on a sloped lot too. Copy `packages/render-3d/src/forecourts.test.ts` and run it over many sites; `depot-yards.test.ts` does it for a depot's yard, which is laid on the drawn terrain mesh's own cells.
- **No coplanar boxes.** Two boxes whose faces share a plane and overlap z-fight, and each box with its own uvs also shades differently. The tenement front had this (`766600a`). Let neighbouring boxes meet edge to edge, share the wall's uvs and paint, and keep any trim proud by a few centimetres. Check by looking at a wall in the asset viewer at 10 to 25 m while the camera moves: a shimmering patch is a z-fight.
- **Levels of detail.** The close levels get the detail and the far ones colour only (see [Levels of detail](#levels-of-detail)). Windows, glazing bars, furniture and small trim go first; the outline, the colour and the night brightness stay. Overview triangles and draws stay flat, so a new building may not add a draw per level; reuse `facade`, `roof` and `glow` (the depot's yard paving also takes `paving`, at the two near levels only, as a forecourt does; further off it is colour in `facade`). Some things stay on at standard (`medium`): the depot's district name and clock, dropped only from `low` down. Keep the full level under its budget in [Triangle budgets](#triangle-budgets) and the `BUDGET` table in `generators.test.ts`.
- **Checking it.** Close range: `yarn shot asset depot --seed 1 --distance 40 --yaw=-35 --pitch 20 [--day] [--detail full|medium|low|lowest]`, or `yarn dev` and `/?asset=depot`. Use two seeds, by day and at night, and both ultra (`full`) and standard (`medium`). In a city: `yarn shot city --seed 42 --poses poses.json` (see `AGENTS.md`), or a play such as `saves/plays/depot-frontage.play` for things the poses can't place (`yarn new-save shots/port/depots/seed42.json --seed 42`, then `yarn shot play shots/port/depots/seed42.json <script> --out <dir>`, and again with `--night` for the night lighting: a play by day never shows the lamps or lit windows; a shot waits for the finer terrain to be built, so the coarse ground never lies over a cut yard or road); put a building beside houses and tenements, and shoot a sloped lot at 10 to 40 m and from above. Look at 5, 15, 40 and 120 m. Then refresh the pins and snapshots (`npx vitest run packages/assets -u`), say why in the commit, and run `yarn check`.

## Too clean, too noisy

These are the 2 ways a sheet goes wrong.

**Too clean** looks like a CAD render: uniform colours, every window the same, every edge sharp, nothing on the roof, no dirt. If you can't tell 2 seeds apart from across the room, it's too clean.

**Too noisy** looks like a texture sample: high-frequency noise everywhere, every surface a different material, emissive specks all over, more than 3 colours of light on one building. If the eye can't find the main shape in a second, it's too noisy.

Somewhere between: one big shape, a clear rhythm of windows, 2 or 3 accents, and wear concentrated where water and hands would put it.

## Variety

A contact sheet of 20 seeds of one generator should show 20 buildings that clearly belong to the same street, and that you'd never mistake for copies. Seeds vary proportions, floor count, roof form, window rhythm, lit pattern, signage and wear. Seeds don't vary the palette rules or the archetype's basic outline.

## Checklist for a sheet

Run through this before showing a sheet to Luca.

1. Check daylight and night, both close up and at gameplay distance. Does each asset read as its archetype without rain or reflections?
2. Is the brightest thing in each tile a sign or a lamp, and not a wall?
3. Do buildings stay within the dark stone and concrete ranges, and do brighter vehicle paint and markings remain readable without dominating the scene?
4. Are 2 adjacent tiles distinguishable?
5. Do the emissive views stay within the budget above?
6. Do roofs read from above, with pitched forms, dormers, terraces or appropriately placed plant?
7. Do vehicle profiles, wheels and working shapes read from above? For a vehicle, run `yarn shot asset <name> --review` and open `pop.png` zoomed in: does any level switch show? At close range, do the fitted technology, industrial graphics and subtle wear make sense?
8. Do stations and transit structures read clearly from above, with the glazed barrel vault and warm interior visible where used?
9. Are the backend line and the error count in the shot output clean?

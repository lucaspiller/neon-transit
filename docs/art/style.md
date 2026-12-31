# Neon Transit: style bible

This is what the city should look like, written down so a generator can be judged against it. The agent reads it before critiquing a contact sheet, and Luca's approval of a sheet is the final check. When a sheet and this doc disagree and the sheet looks better, change the doc.

The one-line version: an alternative near future in an unnamed Northern European metropolis with Baltic character. Old and contemporary buildings stand alongside European vehicles with newer technology fitted over time. At night, warm interiors and restrained neon light the city and catch in reflections.

Think of a model railway: believable little vehicles and buildings, clear shapes, and enough detail to suggest a history. Keep real wheels on the road. Different eras sit together: an old cab might have a newer sensor or an electric conversion while its neighbour still runs older equipment. Use industrial numbering, fictional brands and municipal colours to give the city character without fixing it to a real place.

## Visual references

These 2 concept images are art references, not screenshots of the game. Use them to judge the intended shapes, atmosphere and level of detail.

The [primary metropolis concept](reference-metropolis.webp) sets the overall direction: layered brick and contemporary buildings, pitched metal roofs and dormers, setbacks and terraces, taller offices, warm street-front life and trees. Its original arched, glazed barrel-vault metro station, with a warm interior visible through the glass, is the station shape to aim for. Clear transit structures, graphic fictional advertising and restrained neon reflections should still read as a miniature city.

The [secondary industrial concept](reference-industrial.webp) adds older and working districts: reused brick buildings, a chimney, everyday kiosks, bold infrastructure, cables, municipal vehicles and occasional retrofits.

Ignore the real place names, flags, recognisable landmarks, labels and UI in both images, and the angular concrete station roof in the secondary image. Create fictional branding and use functional route information where needed. Neither image fixes the city's name, geography or permanent place identity.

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
- **Winter trees.** Streets and squares are mostly linden and maple, parks add oak, birch, rowan and a few conifers, wild ground and slopes are pine and spruce. About 8% of broadleaves stand bare and 18% thin, picked by each tree's own seed; conifers keep their needles.
- **People.** Nine types (commuter, parka, umbrella, elder, kid, bag, pram, dog, sitter) in muted winter coats, with now and then a yellow, red or orange one. They are die-cast figures with three levels of detail, changing at 70 m and 240 m from the camera, one draw per type and level. Sitters take café chairs and benches.
- **Skyline.** A faint ring of made-up rooftops, spires and chimneys 1.7 km or more out, in one flat colour just under the horizon glow and dissolving into the ground haze. It is an outline for depth, never detail, and it fades out from the air.
- **Wet streaks.** Wet roads reflect lamps, signs and car lights as broken streaks that point at the light and slide as the camera moves. Close to the road they are long and thin; from high up they stop being drawn at all.

## Vehicles

Vehicles should look like European road vehicles adapted over time, not generic sci-fi boxes. Start with a recognisable cab, wheels and working body. Add technology as a distinct fitted part, such as a sensor housing, charging equipment or a replacement light bar. A few old and new designs should sit comfortably in the same fleet.

Spend geometry on the profile: taper the cab and body, slope the windscreen, shape the roof and wheel arches, and give edges a face that catches light. Even the high level of detail should have a shaped silhouette rather than a stack of boxes. Use simple face colours for panels, stripes and markings; avoid spending triangles on tiny grilles, bolts and trim that disappear at play height.

These vehicle examples show how the direction applies to different jobs:

- **Recovery 04:** yellow working truck, pale cab roof, dark crane and a large industrial 04. The boom and cab should read from above; the number and fitted equipment give it character up close.
- **Refuse:** muted teal body, pale cab roof and a distinctive rear loading shape. Keep the municipal markings broad and the working end recognisable from behind.
- **Ambulance:** pale body, blue lights and clear medical and safety markings. Give the cab a sloped profile and keep the markings legible without making the whole vehicle glow.
- **Kroner 320E:** an older European saloon in dark red, with a tapered bonnet and cabin, real wheels and a visible electric retrofit. Its silhouette should still say car before the added technology catches the eye.

Use industrial graphics with a purpose: fleet numbers, hazard stripes, service symbols and fictional lettering at different scales. Let paint, replacement parts and restrained edge wear suggest age; avoid uniform rust or noise across every surface.

### Triangle targets

These are proposed targets per asset, not measured counts or hard limits. Spend them where the silhouette and light response improve; simplify small fittings first at lower detail levels.

| Vehicle       |  High | Standard |  Low | Lowest |
| ------------- | ----: | -------: | ---: | -----: |
| Ordinary car  |  ~400 |     ~200 |  ~50 |    ~30 |
| Ambulance     |  ~550 |     ~250 |  ~65 |    ~40 |
| Heavy vehicle | ~1000 |     ~450 | ~100 |    ~55 |

For comparison, measured reference car medians are 424 / 174 / 44 / 26 triangles at high / standard / low / lowest. The targets are a starting point for review, not a claim about current assets.

## Silhouette rules

The city's age shows in its outline. Each archetype has a shape you can name from the skyline alone.

- **Tenement:** narrow, 4 to 7 floors, a cornice, a pitched or mansard roof with chimneys and dormers. Shopfront on the street side.
- **Mid-rise block:** 5 to 10 floors, flat roof cluttered with plant, maybe a set-back top floor, balconies as horizontal lines.
- **Tower:** 12 to 40 floors, 1 or 2 set-backs, a lit crown, a mast with a red aircraft light.

Mix brick and contemporary buildings, pitched roofs, setbacks and terraces. Include warm shopfronts and trees at street level. An arched glazed station can expose its warm interior and make transit legible from above. Fit buildings to their lots and keep irregular footprints where they occur.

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
7. Do vehicle profiles, wheels and working shapes read from above? At close range, do the fitted technology, industrial graphics and subtle wear make sense?
8. Do stations and transit structures read clearly from above, with the glazed barrel vault and warm interior visible where used?
9. Are the backend line and the error count in the shot output clean?

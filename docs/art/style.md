# Neon Transit: style bible

This is what the city should look like, written down so a generator can be judged against it. The agent reads it before critiquing a contact sheet, and Luca's approval of a sheet is the final check. When a sheet and this doc disagree and the sheet looks better, change the doc.

The one-line version: a wet, dark European city at night, lit almost entirely by its own windows, signs and lamps. Old stone and concrete under a layer of cheap neon. Seen mostly from above, at a distance.

## What the camera sees

Most of the game is played from 150 to 600 metres up, looking down at 35 to 60 degrees. That decides almost everything below.

- **Silhouette and light beat surface detail.** A building is a dark mass with a pattern of lit windows and a few signs. Detail smaller than about 30 cm is invisible from play height, so it's only worth modelling if it catches light (a lit window frame, a sign edge, a lamp head).
- **Roofs matter.** From above you see more roof than facade. Every roof gets something: AC units, water tanks, vents, antennas, stair huts, a billboard. A bare flat roof is a bug.
- **Contact sheets are shot closer** (a single asset filling the frame, about 25 degrees down) so problems show up early. Judge them at that size, and imagine them at a quarter of it.

## Palette

The ground and structures stay close to black. Colour comes from emissive light. These hex values match the 2D map's land-use colours in `packages/render-map/src/map-view.ts`, so the two views read the same.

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

Unlit surfaces never go above about 30% brightness in albedo. Pure white albedo doesn't exist in this city. The table's wall, roof and stone colours are what each surface is, and the 3D shader lifts them by 2.2 in linear light (about 1.4 on screen) on top. Without that the whole city was one black mass and roofs didn't read at all from above.

## Emissive budget

Bloom does 60% of the look, so emissive is the most important thing a generator outputs, and the easiest to overdo. Rules of thumb, as share of a building's visible facade area:

- **Lit windows:** 15 to 40% of windows lit on homes, 30 to 70% on offices. Never 100%. Never a perfectly regular pattern: whole floors dark, a run of lit windows, one odd colour.
- **Window intensity:** a lit window is 1.4 times the brightness that maps to white before tonemapping, or 0.7 of that for a dimmer room. 2 levels and no more: a spread up to 4x turned the city into bloomed white dots that fought the signs. Signs are brighter (4 to 8), so they're the first thing the eye finds.
- **Big panes glow less each.** A curtain wall's windows are most of the facade, so the shader dims each pane by its area. The first tower sheet without this was a solid cyan column with no dark mass left.
- **Interiors are dim.** Shop windows, lobbies and bus interiors sit at 0.3 to 0.8, well under a window light. Anything brighter reads as a flat white slab once it's bigger than a window.
- **Signs:** 0 to 2 big signs per building, plus small stuff at street level. A sign is a shape (a blade, a box, a strip) with a bright edge or face. Text isn't needed; abstract glyph patterns read as text from play height.
- **Accent strips:** at most one per building (a roofline strip, a crown band on a tower, a stair light). They outline the silhouette.
- **Vehicles:** headlights, tail lights, the destination sign and the lit interior are the bus. The body is a dark shape around them.

If a sheet looks like a Christmas tree, cut emissive area before cutting intensity.

## Materials

Surfaces are dark, a bit rough, and wet. Wetness is a lower roughness on horizontal surfaces and at the base of walls, so they catch reflections of the lights around them.

- **Stone and plaster** (old core): warm dark grey, low-frequency stains, darker toward the ground, streaks under windows.
- **Concrete** (later quarters): cool grey, panel joints, rust or water streaks from fittings.
- **Glass** (offices and towers): very dark, smooth, a little metallic. Lit by the windows behind it.
- **Metal** (fittings, vehicles, poles): dark, mid roughness, worn brighter on edges.
- **Painted** (bus livery): saturated but dark. The line colour shows up properly only on the emissive stripe.

## Silhouette rules

The city's age shows in its outline. Each archetype has a shape you can name from the skyline alone.

- **Tenement** (old core): narrow, 4 to 7 floors, a cornice, a pitched or mansard roof with chimneys and dormers. Shopfront on the street side.
- **Mid-rise block** (later quarters): 5 to 10 floors, flat roof cluttered with plant, maybe a set-back top floor, balconies as horizontal lines.
- **Tower** (business district): 12 to 40 floors, 1 or 2 set-backs, a lit crown, a mast with a red aircraft light.

Buildings are fitted to irregular lots, so walls meet at odd angles. Keep that. Never square up a footprint.

## Too clean, too noisy

These are the 2 ways a sheet goes wrong.

**Too clean** looks like a CAD render: uniform colours, every window the same, every edge sharp, nothing on the roof, no dirt. If you can't tell 2 seeds apart from across the room, it's too clean.

**Too noisy** looks like a texture sample: high-frequency noise everywhere, every surface a different material, emissive specks all over, more than 3 colours of light on one building. If the eye can't find the main shape in a second, it's too noisy.

Somewhere between: one big shape, a clear rhythm of windows, 2 or 3 accents, and wear concentrated where water and hands would put it.

## Variety

A contact sheet of 20 seeds of one generator should show 20 buildings that clearly belong to the same street, and that you'd never mistake for copies. Seeds vary proportions, floor count, roof form, window rhythm, lit pattern, signage and wear. Seeds don't vary the palette rules or the archetype's basic outline.

## Checklist for a sheet

Run through this before showing a sheet to Luca.

1. Does every asset read as its archetype at a quarter of the sheet size?
2. Is the brightest thing in each tile a sign or a lamp, and not a wall?
3. Is any unlit surface brighter than the stone and concrete range above?
4. Are 2 adjacent tiles distinguishable?
5. Do the emissive views stay within the budget above?
6. Does every roof have something on it?
7. Are the backend line and the error count in the shot output clean?

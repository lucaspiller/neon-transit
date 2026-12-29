# Road Lab

Road Lab is a standalone Vite and TypeScript sandbox for Neon Transit's road geometry. It opens on a mixed-width junction and a railway level crossing you can inspect and reshape.

```sh
yarn workspace @neon-transit/roadlab-editor dev
```

Add `?seed=1` to the address to open a generated city instead, laid on its terrain. By default it opens the roads within 600 m of the city centre. Use `&r=` to change the radius, or `&r=0` for the whole city, which takes about a minute to draw. Use `&x=` and `&y=` (city metres) to centre the window elsewhere. **Rule breaks** lists what the city's layout breaks, such as roads that overlap or meet at too sharp an angle. These are marked in red on the map, and tapping one in the list centres the view on it. You can edit the city like any other network. Edits that would add a new rule break are refused, but the ones the city already has don't block you.

Choose a road type and tap or click the two ends of a **Straight** road. In **Curve** mode, tap the start, a point to pull the bend toward, then the end. Tapping the middle of an existing road splits it to make a junction. Tapping the paved area of a junction reuses its node. If a split just outside that area would be too close, Road Lab tries the nearby node instead. Watch the prompt at the top of the map for the next step.

A **Lane** is 6 m with one lane each way. A **Street** is 12 m with a lane each way and parking. **6 lane** roads have three traffic lanes each way. A **Boulevard** is the same 21 m wide (before sidewalks), with two traffic lanes each way and a 7 m centre reservation. The reservation has two directional slots for trams and is excluded from car lane links. Use **Tram → Lay track** on either half of the reservation, then link it like any other tram lane.

Drawing or extending railway track does not set its direction. A tram connection sets one-way travel along the connected railway. To build a level crossing, select **Railway** and draw across a road with both track endpoints beyond the pavement. You can also draw the road across an existing track. Keep the crossing away from junctions and use an angle of at least 30°. The rails pass through the asphalt without adding a graph node, barriers or crossing markings.

Select **Tram → Lay track**, then tap a road lane. Tracks placed separately stay disconnected. To join them, select **Link tracks** and tap the two lanes on adjoining segments. You can also tap a lane and then a nearby point on a standalone railway, or the other way round. The link lays any missing lane track as part of the same edit. A level crossing alone never connects the tracks. Tram lanes follow road traffic. Links only run from an incoming track to a compatible outgoing track, regardless of tap order. Use the same tool between two nearby railway segments to make an explicit switch. Links stretch along their approaches to keep bends at least 10 metres in radius. If the curve cannot fit, try giving the approaches more room.

**Roads** shows the finished surfaces, **Graph** shows nodes and centrelines, and **Overlay** shows both plus the junction cuts. Select **Move** and drag a node to see the attached roads update. Releasing at an invalid position leaves the network where it was. With keyboard focus on the map, use the arrows to move the cursor and Enter to pick up or drop a node.

**Overlay** also shows who gives way at each junction. Signs lie flat on the right-hand kerb of each approach: a yellow diamond marks the priority road, and a give way triangle, pointing at the driver, marks the rest. The two arms of the biggest road class get priority even where they meet at a corner. Among roads of the same class, the straightest pair runs through, so the top of a T beats its stem. Where two through routes tie, such as a crossroads of equal streets, a white ring marks the node and the right-hand rule applies. One-way roads leaving a junction get no sign.

Some junctions are flagged for traffic lights, though the lights don't run yet. Overlay draws a light head at the node and a stop bar across each approach. Bars of the same colour are a phase: the approaches that would get green together, which are the priority road first, then the straightest pairs of what's left. A junction gets lights when three or more big arms (4 lanes or wider) meet, when a two-way street or bigger crosses a big road at a crossroads, when it has five arms, or when a tram link runs through it. A T on a big road, lanes, slip roads and one-way feeders stay give way. Junctions with a level crossing within 30 m on an approach get no lights. Where two lit junctions are within 60 m along the road, only the busier one keeps its lights. Each lit junction gets a fixed-time plan by Webster's formula, labelled at the light head (cycle) and on each stop bar (that phase's green). Until the simulation counts real traffic, demand is guessed per lane from the road type, from 80 cars an hour on a lane to 600 on a 6 lane road, against 1,800 cars an hour draining on green. The cycle stays between 40 and 120 seconds, every phase gets at least 7 seconds, and each crossing gets time to walk over at 1.2 m/s. The rules are in `packages/roadlab/src/priority.ts`.

**Lane links** is a read-only view of allowed car movements. Each connection line matches the colour of its incoming lane. Tap an incoming lane arrow to isolate its exits. At a junction, the inner lane can turn left, the outer lane can turn right, and both can continue straight if there's a through road. Arrows only end in lanes travelling away from the node. Where a straight route widens, each incoming lane gets its own group of exit lanes. Dashed links show lanes that share an exit when the road narrows. These are default right-hand traffic rules, separate from manual tram links.

**Track links** shows travel arrows on tram lanes and oriented railways, dots on railways with no direction yet, and lines for connections that actually exist. Tap an incoming arrow to isolate its links.

Joining two roads makes a through connection. Matching road types round the bend and carry lane and edge paint through it. At a two-road width transition, white dividers follow the lane groups, and the boulevard reservation rounds off into the centre markings. Three or more approaches make a junction, without turn paths painted across it. The road-level movement rules allow travel onto another road in the permitted direction and exclude returning along the incoming segment.

The paint follows the white M1, M2 and M8 styles in Sweden's [Vägmärkesförordning, chapter 4](https://www.riksdagen.se/sv/dokument-och-lagar/dokument/svensk-forfattningssamling/vagmarkesforordning-200790_sfs-2007-90/). The demo doesn't model stop signs or signals, so it doesn't paint M13 stop lines.

Drag empty space to pan and scroll or pinch to zoom. **Clear** and **Load example** can both be undone. Changes are kept in the current page only.

The shared code lives in `packages/roadlab`, used by this editor and the game. `src/network.ts` there owns the nodes and Bézier segments. `src/geometry.ts` takes that graph and produces trimmed road surfaces and junction boundaries with no browser or game dependencies. `src/draw.ts` paints those surfaces and their markings in SVG. This pass only handles flat, at-grade roads; elevation, bridges and lane routing are out of scope.

```sh
yarn test packages/roadlab/src/geometry.test.ts
yarn workspace @neon-transit/roadlab-editor build
```

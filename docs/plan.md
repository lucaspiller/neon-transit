# Neon Transit: plan for v1

Neon Transit is a bus network game set in a procedurally generated cyberpunk city. You can't touch the city, you only build the transport on top of it, and the game scores you on how well people get around. This plan covers what v1 is, how the pieces fit together, and the order I'd build them in.

Two ideas drive the design. Everything visual is code that an agent can read, render, look at and improve (the pipeline from `docs/local/asset-pipeline-idea.md`, cut down to what one game needs). And the simulation runs without a window, so the same agent loop that tunes a building generator can also tune game balance.

Worth knowing up front: the repo is empty. The game comes first on a 2D map, and the 3D city is built alongside it once there's something to play.

## What v1 is

One city per save, generated from a seed, on hilly terrain. One vehicle type (buses, with bigger and smaller models unlocked as upgrades). Citizens who live somewhere, work somewhere, shop and go out. An open-ended campaign: you play a city for as long as you like, and the arcade mechanics supply the pressure and the rewards.

Out of v1: trams, metros, building or editing the city, scenarios with win conditions, a day and night cycle (it's always night), multiplayer, mod support.

## The game

### Core loop

You place stops on streets, draw lines through them, and put buses on the lines. Citizens decide for each trip whether your network beats walking or driving. Fares come in, running costs go out, and you reinvest.

The twist that makes it a network puzzle: everyone you fail to serve drives, and cars are traffic. A bad network slows its own buses down. A good one clears the streets and gets faster.

### Cars

Cars are simplified so they produce traffic and parking pressure without an ownership model.

- A car belongs to someone only while they're driving it. Parked, anyone can take it.
- Cars park on the street. Each street edge has a number of kerb spaces, fewer in the old core.
- A driver takes a parked car near their origin. If there isn't one within a short walk, one spawns at the kerb. Driving is therefore available everywhere, always.
- At the destination they park in a free space nearby. If there isn't one, the car despawns on arrival.

The spawn and despawn rules keep the car count self-balancing, and nobody circles for parking. Scarce kerb space still costs the driver: the router adds a parking penalty for areas where spaces are mostly full.

### Traffic

Traffic is a simple load model, chosen so that congestion is real and gridlock can't lock up for good.

- Each street segment has a travel time that grows with the number of vehicles on it. Cars and buses are drawn at points along the segment, and buses share the delay.
- A junction with signals is a fixed delay on the segments entering it. Signal priority removes that delay for buses.
- Segments have a capacity. A vehicle that can't enter a full segment waits. After a short wait it squeezes on anyway, so rings of full streets round a block can't lock each other for good. A driver stuck too long gives up: they pull over at the nearest free kerb space (on their street, or further along if there's none), leave the car there for the next driver, and go into a building, finishing the trip off the map. Cars never vanish mid-street. That's the valve that clears a jam.

### Arcade layer

A pure simulation lets you sit and watch. These mechanics give you something to do with your hands and a reason to care about the next 60 seconds.

- **Nightly report.** Each in-game day (45 real minutes at 1x) ends with a report card: ridership, punctuality, profit, a star rating. It's a rhythm and a scoreboard, and the game carries on whatever the score.
- **Upgrades.** Ridership milestones let you pick 1 of 3 upgrades (a new bus model, cheaper stops, a bigger depot, signal priority on one avenue...).
- **District licences.** You start licensed for the old core and one neighbouring district, so there are cross-district journeys worth a bus from the first minute. Hitting ridership targets opens more. Lines can only stop in licensed districts, and can pass through others. This gives the early game a small, readable problem and the late game a sprawling one.
- **Flow meter.** The one meter for how well you're doing. On-time deliveries build it, stranded passengers drain it. High Flow multiplies fare income and makes citizens more willing to try the bus; low Flow does the reverse, and you can always climb back. The city reacts visibly: signage pulses harder and the soundtrack layers up as Flow climbs.
- **Patience.** Every waiting passenger has a visible patience ring. When it runs out they storm off and drive instead, which drains Flow and adds a car to the road.
- **Daily rhythm.** Demand changes through the day on a fixed pattern you can learn and plan for: the morning commute, the lunch run to the shops, school and shift changes, the evening commute, the night out, the last bus home. Each has its own origins and destinations, so a network tuned for 08:00 is wrong at 23:00.
- **Surges.** Timed events with a countdown: a concert letting out, a stadium match, a blackout closing an avenue, acid rain that doubles demand. Each one is a small contract with a reward.
- **Dispatcher abilities.** 3 cooldown-based powers you trigger by hand: Green Wave (one line gets signal priority for 30 real seconds), Express (a spare bus from the line's depot joins it for a while, which leaves the depot short if a bus needs to come in), Hold (freeze a bunched bus to restore spacing).

There's no fail state and no end. Money can go negative up to a credit limit, after which you can't buy until you're back in the black. (Not built yet: for now building never stops, however negative money goes.) Scenarios with win conditions can come later on top of the same systems.

### Time and speed

A day lasts 45 real minutes at 1x, so a game hour is just under 2 real minutes. Everything that moves goes at 1.5 times believable real speed: a bus does about 45 km/h on screen and crosses the city in around 4 real minutes, and a typical commute (1.5 to 2 km) takes about 2 hours on the clock, closer to 3 in the rush. That's the price of a short day: a 45-minute day runs the clock 32 times faster than real life, and 1.5x movement only claws back part of it. Speeding up only the vehicles would make walking look worse, so walkers get the same factor.

Both numbers come from measurement. With the first plan's 10-minute day and real speeds, the average trip took about 170 real seconds, which is about 7 game hours. Citizens spent most of the day travelling and the roads locked up. Shipped games hit the same wall: Cities in Motion 2 kept a short day and its rush hours arrived hours late, and Cities: Skylines II went to a day of about an hour. The research is in `reports/City game time and travel scale.md`.

What follows from that:

- **The clock schedules the day.** Citizens plan to arrive on time: someone due at work at 9 leaves at 9 minus their usual trip time. Time of day decides which kinds of trip are starting (commutes in the morning, the night out late) and which windows are lit. A citizen who's running late joins in late.
- **Everything the player reacts to is in real seconds.** Patience, cooldowns, surge countdowns, headways.
- **Citizens make a few trips a day.** Typically 2 or 3, with short walks in between. Travel takes about a quarter of a citizen's day.
- **The morning rush builds from about 05:00, peaks around 09:00 and clears by midday,** about 10 real minutes at 1x, with the evening rush 20 or so minutes later. That's long enough to watch a jam form and fix it.

Pause, 1x, 4x, 10x. Speed scales both clocks together. Building while paused is allowed. The sky follows the clock, mostly night: dawn 06:00 to 09:00, day till 15:00, dusk 15:00 to 18:00 (`daylightAt` in `packages/core/src/time.ts`).

## The city

### Generation

The city is built in layers, each one reading the output of the one before. The same seed gives the same city on the same version of the generator, which is what makes a bug reproducible and a contact sheet comparable. There's no promise across versions: once a game starts, the generated city is stored in the save.

1. **Land and water.** A heightfield with real hills, ridges and a valley or 2, plus a coastline or a river (sometimes both). Slopes too steep to build on stay as cliffs and parkland. Water and ridges matter for gameplay because bridges and passes are chokepoints.
2. **Growth centres.** 1 old core and 2 to 5 later centres, placed with spacing rules. Each centre has an age and a street style.
3. **Airport.** One per city: a flat, dry site about a kilometre out from the old core (the city may have grown round it since), levelled, fenced by a perimeter road and joined to the arterials by an access road. Streets never grow inside it.
4. **Arterials.** Roads between centres that follow valleys and the coast, climb hills along the contours, and cross water at sensible places.
5. **Streets.** Streets grow outward from the centres the way a European city did, with no grid anywhere. The old core is a tangle of narrow lanes around a few squares. A ring boulevard marks where the walls stood. Beyond it, radial avenues fan out and later quarters fill the wedges between them with bent, uneven streets. On hills, streets follow the contours and link with short steep connectors and stairs. Streets fill the land between the centres, so there's no empty countryside inside the city. They're tight in the old core and space out with distance, with bigger blocks and lots further out. The lot budget stays the same, and the wider outer streets leave room for tram and metro lines later. This is a transport game, not a city builder, so the main roads are there from the start: where the streets leave two nearby parts of the city joined only the long way round (a river with no bridge, a hill), a new avenue is routed across, and the best street path between neighbouring districts is upgraded to an avenue. The main roads form one network.
6. **Blocks and lots.** Faces of the street graph become blocks, and no 2 are the same shape. Bridges are left out when finding blocks, since they cross other streets without meeting them, and their footprint is cut out of the lots below. Blocks are built up around their edges with courtyards inside, and split into lots with frontage on a street: narrow in the old core, wider further out. Lots are irregular polygons, and buildings are fitted to them. Some blocks stay open as squares and markets. Parks are blocks too, each one a single open lot. The airport is one block: terminal and hangar lots round its edge, the runway field open in the middle.
7. **Land use.** See below.
8. **Districts.** The city is cut into 6 to 10 districts along the ring, the radial avenues and the water. A district is the one unit for names, licences and signage palettes.
9. **Buildings and props.** Each lot gets a building from the generator library, sized by density and styled by district.

Target size for v1: roughly 3 by 3 km, 4,000 to 6,000 lots, 15,000 to 25,000 simulated citizens. That's a thin population for the area, and it's a budget for the simulation, so the fiction doesn't lean on the number.

Generated cities are checked by a test over 200 seeds as well as by eye: the street graph is connected, every lot touches a street, no lots overlap, no sliver edges, every bridge lands at both ends and leads on into the streets, the main roads form one network that joins neighbouring districts without an absurd detour, at most 8% of buildable land is more than 150 m from a street, and every city has exactly 1 airport, at least 1 park and some industry.

I'd build stages 1 to 6 with a 2D map renderer first (PNG out). It's the fastest way to judge whether cities feel organic, and a contact sheet of 20 seeds tells you more than flying around one.

### Land use that clusters on its own

Each lot holds capacity for 4 uses: homes, jobs, retail and leisure. Jobs carry a tag (office, industry, school), and each lot has a cap per use set by its density. Most lots are mixed. A tenement has flats upstairs and a noodle bar downstairs.

Clusters come from an agglomeration pass, with no zoning map painted first. City-wide totals per use stay fixed while capacity moves between lots:

1. Score every lot for accessibility (how central it is in the street graph, how much through-movement passes it, estimated from a sample of shortest paths, distance to water and parks).
2. Hand out a base layer: homes everywhere scaled by density, and a corner shop on a share of residential lots. This guarantees local errands stay local.
3. Iterate. Offices move toward central lots and toward other offices. Retail moves toward high accessibility (the stand-in for footfall, since nobody's walking yet) and other retail, up to the lot caps. Leisure moves toward water, parks and retail. Industry goes to the edges near arterials, and homes back away from it.

Three kinds of zone sit on top of that, and each one plays like a use that already exists, so the trip model needs nothing new:

- **Industrial estates** are job areas, the same as offices to a citizen: somewhere to commute to. 1 to 3 per city, on gentle ground by the water, the arterials or the airport, with big deep lots for sheds.
- **Parks** are leisure. A park lot holds visitors in proportion to its area and nothing else, and leisure on nearby lots leans toward it.
- **The airport** is a terminal and hangars. The terminal counts its travellers as retail visitors and its staff as office jobs; the hangars are industry. One industrial estate always backs onto the airport fence, and homes fade out within 300 m of it, so the airport sits in a belt of depots and sheds, not houses.

After a few rounds you get a business district, a shopping street or 2, a nightlife strip by the water, and corner shops everywhere else. A cluster can straddle 2 districts; it's a pattern in the lots, and districts stay the unit for everything else.

Use is readable from the air: warm amber windows for homes, cyan for offices, magenta for retail, acid green for leisure and parks, orange-red for industry. The airport reads as a dark field ringed by hangars. That's the art direction doing the job of a zoning overlay.

### Citizens and trips

Every citizen is a persistent agent with a home and (mostly) a job. Their day is a loose chain of trips: home, work, maybe a shop or a bar, home.

- **Work** is picked once at generation with a gravity model, so most people work fairly near home and some commute across town.
- **Retail and leisure** are picked per trip. Each errand has a type. "Daily goods" takes the nearest shop, almost always walkable. "Big shop" and "night out" weigh the size of a cluster against travel cost, so the retail district pulls from the whole city.
- **Route** is the cheapest door-to-door journey, and a journey can mix modes. See below.

### Journeys mix modes

v1 has 3 ways to move: walking, driving and buses. A journey is a chain of legs, and any leg can use any of them. Walk to a stop, ride, change to another line, walk the last 200 metres. Or drive to a stop on the edge of town, park, and take the bus into the old core where there's nowhere to leave a car.

Routing works between zones, and individual journeys look their route up. The city is divided into a few hundred small zones (a grid cell of about 150 metres, clipped to land). For each pair of zones the router keeps the best journey of each shape: walk all the way, drive all the way, walk to a bus, drive to a bus, bus then drive. A citizen starting a trip takes the cheapest shape for their zone pair and adds the short walk from their door.

The table is rebuilt in the background when you change the network, and refreshed a few times a day for traffic and parking pressure. Results switch in at a fixed simulation tick, so a rebuild never changes the outcome of a replay.

Cost is generalised time: walking (more uphill), waiting, riding, driving in current traffic, a penalty per change, the fare, and the parking penalty where kerb space is scarce.

Park-and-ride falls out of this without a special rule. So does the reason to build a stop next to streets with lots of parking, or to run a feeder line up a hill nobody wants to climb.

The cost function is tested against a handful of tiny hand-built cities with a known best answer: walking wins, the bus wins, park-and-ride wins, a steep hill flips the answer, full kerbs flip driving.

Trams, metros and trains slot in later as more line types. The journey shapes and the cost function don't change.

Bus legs use a frequency-based model (expected wait from headway), recomputed when you change the network. No timetables in v1.

## Buses

The transit toolset is small on purpose, and each part earns its place by creating a decision.

- **Stops** snap to street edges. Catchment radius is shown while placing.
- **Lines** are drawn stop to stop. The path follows streets automatically and you can drag it onto a different street. Every line is a loop through its stops in order, closing from the last back to the first, as in Cities in Motion.
- **Vehicles** start with one standard bus. A minibus (cheap, small) and an articulated bus (huge, slow to board, banned from streets tagged narrow) arrive as upgrades. All of them slow down on climbs, the big ones most.
- **Per line** you set how often a bus comes (the headway) and the fare. The bus count follows from the headway and the round trip. (G3 shipped the other way round, see below.)
- **Depots** hold the buses. Every line has a home depot, buses start and end their day there, and they go back to it for servicing. See Depots and service below.

### Depots and service (G3.5)

This turns G3's bus count into a service you set, and gives the buses somewhere to live. The idea comes from Cities in Motion, where buses start and end their run at a depot and the time they spend there is their maintenance. I've dropped its timetable screen, which mostly meant copying the same pattern onto every line by hand.

**Service frequency is the setting.** Each line has a headway ("every 8 minutes"), and its home depot sends buses out at that interval. That's the timetable, worked out, never edited. A line's panel shows what it needs and what it has: "needs 9, has 11, 2 spare". Needs is the round trip over the headway, rounded up, using the round trip the sim has been measuring, so a line stuck in traffic needs more buses.

**One service profile for the city.** Demand follows the daily rhythm, so the headway does too. The city has 1 profile with 4 levels timed to it: peak, day, evening and night. Each level stretches the base headway by a factor (peak 1x, day 1.5x, evening 2x, night 3x, as a first guess), and night can be off. Every line follows the profile unless you override it on that line ("this one runs all night", "every 4 minutes in the peak"). You never have to touch it.

When the headway gets longer, buses that aren't needed go back to the depot at the end of their loop. When it gets shorter, the depot sends more out and slots them into the biggest gaps.

**Depots are buildings on real lots.** You can't build the city, so a depot takes over an existing lot (a warehouse becomes a bus garage). Only some lots are eligible: big enough, on a street a bus can use, and not in the old core's narrow lanes. Price follows the lot's accessibility score, so industrial estates and the belt round the airport are cheap and the few inner sites are dear. That's the real trade-off: a depot far from your lines costs nothing to buy and a lot to run.

- A depot has spaces, which cap how many buses it holds. Bigger depot (already an upgrade) adds spaces and speeds up servicing.
- You buy buses into a depot, and they belong to the depot. Lines take them as they need them, and buses on no line wait at the depot as spares.
- Each line has a home depot, the nearest one by default, and you can change it. A depot serves any number of lines.
- A line with no depot can't run. Drawing your first line asks you to place one.
- The drive from the depot to the line and back is empty running. It costs running money and time, so a depot near your busy lines pays for itself.

**Buses wear out.** Each bus has a condition from 1 down to 0. It drops with distance, faster on climbs and with a full load, and faster still for the articulated bus once it exists. A worn bus is slower and gives a rougher ride, which adds a small comfort cost to its line in the route table and, once G4 has it, drains Flow. Condition comes back while the bus sits in the depot.

That makes the fleet size the maintenance budget. Overnight and in the dip after the morning peak, buses that aren't needed sit in the depot and get serviced without you doing anything. A line that runs all day and night, or a city with a heavy evening, needs spares to cover for buses that go in. A lean fleet slowly gets worse through the day, slower and rougher, until a quiet spell lets it catch up.

**When a bus goes in.** There are 2 thresholds:

- **Due** (condition under about 0.6). The bus goes in the next time its loop passes near the depot, meaning the detour costs under about 3 minutes. It only goes if a spare can take its place or the line has more buses than it needs right now; otherwise it keeps running and keeps wearing. A bus whose line never passes near the depot is never due this way, so it runs on until it's urgent.
- **Urgent** (condition under about 0.25). The bus heads for the depot as soon as possible: it lets its riders off at the next stop (they keep waiting for the next bus, their wait so far still counting) and drives straight back. It goes whether or not there's a spare, and if there isn't, the line runs one short until it's done.

Either way, when a bus leaves the line the depot sends a spare if it has one, and the spare joins where the loop comes nearest the depot, in the biggest gap. Driver shift changes, when they arrive, use the same due rule.

**Breakdowns** are left for G4. They plug into condition: a worn bus has a chance of breaking down, stops in its lane, and traffic goes round it (merging past on streets with 2 lanes each way, waiting for a gap in the other direction on streets with 1). It stays until a recovery truck from the home depot tows it, so depots spread round the city also mean shorter jams. Trams, when they arrive, can't go round, so the same model with a "can pass" flag makes a broken tram block its whole line.

**What changes in the sim and saves.**

- New commands: placeDepot, removeDepot, setLineDepot, buyBuses and sellBuses (per depot), setLineHeadway and setServiceProfile. setLineBuses goes.
- `SimOutput` gains depots (position, spaces, buses in and out, spares) and each bus's condition. Each line view gains needs and has.
- A save from before depots gets a free depot on the nearest eligible lot to its first line, with every line's buses moved into it, and each line's headway set to its current round trip over its bus count. `saves/fixtures/one-line.recipe.json` gets a placeDepot so `yarn replay` keeps working.
- `yarn replay` rows gain empty running, buses serviced and average condition.

Bunching, dwell time at busy stops and congestion all come out of the simulation and the traffic model above. They're the problems the dispatcher abilities exist to solve.

**Depots on the street.** Each depot gets a shed on its lot with an open bay door facing the street. A bus pulling out takes about 8 seconds to drive from inside the shed to the kerb, and one coming in does the same in reverse, so you can watch the depot work.

**Panels.** Lines, depots and buses each get a panel with the same shape: a header with a one-line status and a coloured dot, a row of actions, then tabs. The information comes from Cities in Motion, but the look fits ours.

- Line: running has of needs. Actions are add stop, go to depot, change depot (a list with each depot's spares and how far it is, plus picking one on the map) and remove. Info shows today's and yesterday's takings, costs and net, then length, round trip, headways, needs now and at peak, boardings and condition. Stops lists the depot first, then each call with its time after the first ("+3:20"), how many are waiting and how many gave up today. Buses lists each bus with its load, condition and what it's doing.
- Depot: available spares of buses owned. Info shows spaces, value and the lines it serves. Buses lists every bus it owns, parked or out, with a sell button.
- Bus: its load. Actions are follow with the camera, send to depot, sell and centre. Info shows condition, value, line and boardings. Riders lists who's on board, where they get off and for how long they've been on.

Several panels can be open at once. Opening a depot or bus from inside a panel opens a new one beside it; clicking on the map swaps the panel of that kind. Panels open next to what was clicked and can be dragged by their header, and anything that removes or sells asks first.

Every duration in the panels is game time. Headways step through 10, 12, 15, 20, 30 and 45 minutes, then 1, 1.5, 2, 3 and 4 hours. Ten minutes is the floor so each bus has time to pull out before the next.

Money is tracked per line, not per bus: buses on one line all earn about the same, so a per-bus figure wouldn't tell you anything. A line's costs are its buses' running costs while out on the road. A bus the player sends in stays in the depot until it's serviced back to full.

### Trams (G3.6, as built)

Trams are a second kind of line that runs on track you lay. They carry more, run faster and cost more than buses, and they only go where the track goes, including to and from their depot.

**Laying track.** The Track tool (key 6) works exactly like Road Lab's Tram mode, with the same 2 steps:

- **One Track tool, laying and linking.** A click lays track along the lane under the cursor, one way, for the whole street; a 2-way tram street takes 2 clicks. The lane laid or clicked last stays picked, and the next click links on from it: it lays and links every lane on to the one clicked, the shortest way through at most `TRACK_REACH` (5) links, or back from the clicked lane to the picked one when that is clearly shorter. A run that would go round a block to get there (more than 1.5 times the distance across) isn't offered. So a click past a short stretch of street or round a corner joins up without clicking each piece, and on laid track it just links. A click on laid track with nothing to link picks it, to link on from there; Esc lets go. The link is Road Lab's curve (`planTramLink`), and before the click the cursor shows what will happen (`trackStep`): the picked lane in gold, like a lane laid, the lanes and curves it will link in green, yellow where a lane is just laid, orange with Road Lab's reason in the hint where it meets the picked lane but won't link (facing the wrong way, no room for a smooth curve), and white over laid track it would pick. There are no automatic links beyond that and no fallback for tight corners: trams turn only where the track is linked. Shift-click takes a lane up again.

Track costs §6 a metre, for lanes and link curves alike, so a 300 m lane is §1,800. Taking it up gives a quarter back. The sim refuses to take up track a tram line runs on, a tram is driving on, or a tram depot's only lane.

**Track lives in the sim, not the city.** `TransitSnapshot.track` holds the lanes and links in Road Lab's terms (`TramLane`, `TramLink`), and they're saved and hashed with the rest of the network. A save with no track hashes as it did before. `cityRoads` stays cached; when the sim or a renderer needs the track it adds it to a copy of the network. `TramTrack` (`sim/src/tram-track.ts`) is the routing graph: each laid lane is a node, each link an edge, and Dijkstra finds the way. A tram never changes lanes except through a link.

**Tram lines and depots.** The Line and Depot tools get a Bus/Tram switch.

- A tram depot is a normal depot on an eligible lot. Its road links to the street's track both ways; a street with no track (or none that links) gets its middle lane each way laid with the depot, charged with it, so a depot can go down before any track. Trams leave and come back by track.
- A tram stop has to be on a track lane on the stop's kerb side. Lines are loops as with buses: stops in order, then back to the first, only over linked track. If there's no way through, the line isn't made and the notice says so.
- Trams reuse the bus rows in the sim (`Buses`) and the same commands (buyBuses, sellBuses, sendBusToDepot). A vehicle is a tram when its depot is a tram depot. This kept commands and saves small.
- The line being drawn shows straight dashes between stops in tram mode, because the draft planner only knows the bus network.

**The tram.** Fixed at 4 cars, each 8 m, with a joint every 8.6 m, so about 34 m in all.

| | Bus | Tram |
| --- | --- | --- |
| Seats | 60 | 200 |
| Price | §6,000 | §20,000 |
| Running cost | §10 an hour | §24 an hour |
| Top speed | 11.1 m/s × movement speed | 13.9 m/s × movement speed |
| Road load | 2 cars | 4 cars, 0 on a boulevard |

There's no acceleration yet. A tram jumps to its speed as buses do. That will come later, for both. On a boulevard the track counts as reserved: trams add nothing to traffic there and run at top speed whatever the cars are doing. Elsewhere they share the lane and slow with it like buses.

**Bending at the joints.** The sim works out each car's pose and outputs it in `tramCars` (4 cars × x, y, z and heading per vehicle). Each car's middle and heading come from its 2 ends, traced back along the path the tram has driven, including through link curves. That makes the cars bend round a corner instead of swinging as one long box. `busTram` marks which vehicles are trams and `fleetTram` does the same for the panels.

**What the views draw.**

- 3D: the `tram` asset (`assets/src/generators/tram.ts`) has a front cab, middle cars and a rear cab in the line's livery, plus bellows. `TransitLayer` instances each kind of car per line and places every car from `tramCars`, gliding between outputs as buses do. Rails are their own mesh (`render-3d/src/rails.ts`): a dark bed and 2 rails at standard gauge, draped on the street surface and rebuilt only when the network changes. Laying track doesn't rebuild the roads.
- Map: track is drawn as Road Lab draws it, thin lines in its track colour (#efb582) under the routes.
- Panels say Tram instead of Bus where it applies: names, seats, prices and the depot's buy and sell buttons. Tram lines and depots are marked in their titles.

**Scripts.** Recipes accept layTrack, linkTrack and removeTrack, and createLine and placeDepot take `mode: "tram"`. `packages/sim/src/tram.test.ts` builds a 400 m square of avenues with a loop of links and checks that track is laid a lane at a time, a tram line needs linked track between its stops, used track can't be taken up, trams run the loop with their 4 cars bending at the corners, and a save with a tram out loads back to the same state.

## The asset pipeline

This is the idea doc, scoped to one game. Every asset is TypeScript source that produces geometry and materials. A CLI renders them in a browser with no visible window, and the agent looks at the pictures and iterates. Saving a generator hot-reloads it, so one look-and-revise cycle takes about a second.

### Layers

| Layer | What it holds |
| --- | --- |
| Geometry kit | Primitives, bevelled extrusion of 2D shapes, polygon inset, walls with metre-scale UVs, revolve, loft, tube sweeps and Bézier curves. Noise deformation is added when the first asset needs it |
| Materials | Written directly in Three.js shader nodes: noise, Voronoi, warping, ramps, tiling patterns, grime and edge-wear masks. No kit of our own on top. Per-vertex attributes carry the facade grid and window parameters, so every part with the same material merges into one mesh |
| Components | Windows, doors, shopfronts, signs, AC units, vents, pipes, antennas, awnings, wheels, light fittings |
| Generators | Buildings by archetype, buses, cars, bus stops, street furniture, billboards, bridges |

There's no asset compiler in v1. Everything is generated when the game loads, which takes milliseconds for a few buses and props. SDF modelling, L-systems, skeletal animation and boolean ops are left out too. A night-time city seen from above doesn't need them, and each is a week of work.

### 2 kinds of asset

Lots are irregular, so buildings can't be a fixed set of meshes dropped onto a grid.

- **Kit assets** (buses, cars, stops, props, signs) are generated once at load and instanced.
- **Fitted assets** (buildings, bridges, road surfaces) are generated when a city loads. The generator takes a footprint polygon, a height, a district style and a land-use mix. Buildings are merged into one mesh per city tile of about 300 metres, and tiles outside the view are skipped. If generation gets slow, the result is cached under a key of the city data plus the generator code, so an edited generator never shows stale buildings.

Both kinds use the same kit and the same materials.

### The feedback loop

The `shot` CLI is the part that makes this agentic. It drives a headless Chrome through Playwright, opens a render page with the request in the URL, and saves a PNG:

- a turntable of one asset
- a contact sheet of N seeds of one generator
- debug views: wireframe, normals, depth, albedo only, emissive only
- a city from fixed camera presets (overview, district, street)
- a 2D map of a generated city, with land-use and demand overlays
- a frame timing breakdown

The loop for a new asset: write a brief, write the generator, render a contact sheet, critique it against the style bible, revise, repeat up to a fixed number of rounds, then show you the sheet for a yes or no. Approved sheets are committed as reference images, so a later change to a shared component that wrecks 30 buildings shows up as a diff. References are rendered on this Mac, on a fixed frame with anti-aliasing jitter off, and compared with a small tolerance.

`shot` checks which graphics backend the page got and stops with an error if it isn't WebGPU. Otherwise Three.js would quietly fall back, and the agent would be judging a different renderer from the one you play on.

Getting a real GPU in a headless browser took some care. Playwright's default headless shell has no WebGPU adapter at all, and `--enable-unsafe-webgpu` on its own gets SwiftShader, which is a software fallback. So the asset pages launch full Chromium in new headless mode (`channel: 'chromium'`), which gets the Mac's Metal adapter. The map pages stay on the headless shell so their reference images don't move.

The asset viewer is `packages/game/asset.html`. `yarn shot asset <name>` renders one seed, a contact sheet (`--sheet 20`), a turntable (`--turntable 8`) or every debug view (`--views`). `yarn golden` keeps a reference for each generator at seed 1: a text summary with a geometry hash, triangle count, size and light count, plus the WebGPU render. The geometry hash is also pinned in a unit test, so a change to a shared component fails `yarn check` before anyone renders anything.

The style bible lives at `docs/art/style.md`: palette, emissive budgets, silhouette rules, what "too clean" and "too noisy" look like. It's the thing the agent critiques against, so it gets written before the first generator.

## The renderer

There are 2 views of the same city. The 2D map comes first: glowing streets, land-use colours, contours, lines and vehicles on a dark ground, drawn with Three.js from straight above. It's the planning view and it stays. The 3D city is the showpiece, and the rest of this section is about that.

The setting does a lot of the work in 3D. Night, fog and glowing signs hide simple geometry, so the budget goes on lighting and post-processing.

- Three.js on its WebGPU renderer, with clustered lighting for hundreds of small neon lights. It ships the PBR, instancing and post-processing we'd otherwise write.
- Debug outputs (normals, depth, albedo, emissive) as switchable views for the agent.
- Instancing for vehicles and props, merged tiles for buildings, culling by tile. One level of detail for city buildings (see below); more waits until the frame timing shows a need.
- Emissive materials and a wide HDR bloom. This is 60% of the look.
- Street lamps baked into a light map (see below). Instanced unshadowed point lights wait for signs and vehicles. Sky glow is an unshadowed ambient term.
- Windows as a facade shader: per-window random on or off, colour by land use, lit share driven by time of day and occupancy.
- Height and distance fog with a colour gradient.
- Wet streets with screen-space reflections.
- SSAO, TAA, filmic tonemap, a colour grade LUT.
- Transit lines as glowing ribbons above the streets, in the line's colour.
- Terrain mesh with streets draped over it, retaining walls and stepped building bases on slopes. Hills give the skyline layers: lit towers on a ridge behind a dark valley.

Left for later: rain, volumetric light shafts, holograms, flying traffic, a full day and night cycle.

Camera: pan, orbit and zoom from whole-city down to a few buildings. Target is 60 fps at 1440p in Chrome on the M3 Pro and the RTX 3060.

### How the 3D city is built

`render-3d` turns city data into one Three.js group, and `packages/game/city.html` shows it with a city builder camera: the wheel zooms toward the cursor, right drag grabs the ground and pans, left or middle drag turns and tilts, WASD pans, Q and E turn, and 1 to 4 jump to the camera presets. In the game page left click belongs to the tools, so there only middle drag turns (see below). Everything is built in city space with z up, then turned into Three's y-up once at the root, the same way the asset viewer does it.

The parts, in the order they're built:

1. **Terrain** is one indexed grid with a vertex per height sample. Water is a big flat plane at sea level that runs well past the city edge, so the overview doesn't end in a cliff.
2. **Streets** are a ribbon per edge, cut every 8 m so they follow the ground, with a disc at each junction. A street attribute carries half width, kind and a bridge flag, and the street shader draws kerbs, gutters, dashed centre lines and wet patches from it. Bridges keep their deck height and get a slab, parapets with a lit strip, and piers every 30 m. Seed 1 happens to have no bridges, so that path has only been checked in tests.
3. **Buildings** come from `fit.ts`. Each lot gets an archetype from its main use, density and plot shape (industry gets a shed, dense office a tower, low density a house, narrow dense plots a tenement, wide ones a midrise). A lot bigger than its archetype builds keeps its street front and the building shrinks back from it, leaving a yard. Each building stands at the highest ground under its corners, on a stone plinth down to the lowest, so slopes step down without the building sinking in.
4. **Tiles.** Buildings are grouped by 300 m tile and merged into one mesh per material per tile, which comes to about 730 draw calls for the whole city.
5. **Lamps** go along every street by kind: lanterns in the old core, single arms elsewhere, doubles down boulevards. Sodium in and around the core, cold LED further out. There's one instanced mesh per style, colour and material.

City buildings are built at low detail (`withLowDetail` in `assets`). Round things get a third of the sides, bevels go, hidden bottoms are skipped and roller shutters become one slab. That took seed 1 from 4.4 to 2.8 million building triangles. Randomness isn't touched, so a seed gives the same building at either detail, and the V1 contact sheets don't change.

Lots are cleaned before anything is built on them. Citygen's outlines carry corners under a metre apart, near-straight corners and the odd needle where the outline doubles back. Each gives an edge normal that points anywhere, and every inset off it (eaves, cornices, ridges, the yard round a shed) shot a roof out past its walls. `polygon.simplify` drops those corners, once on the raw lot and again after it's shrunk, and slivers under 20 m² stay empty. On seed 1 that took roofs and cornices more than 1.5 m outside their walls from about 500 buildings to 44, and those 44 are tenement cornices mitred round a sharp corner (2.5 m at worst) plus 2 odd triangular houses. Shop signs and balconies also cross that mark, and they're meant to.

The sky is never black (see the style bible). `atmosphere.ts` gives the scene a sky that runs from dark grey-blue overhead to a lighter cool grey at the horizon, fog that takes the colour of the sky behind each fragment, and a hemisphere fill in the same grey. The fog is exponential height fog, integrated along the view ray: thick at street level, thin up high, so streets fade into haze a few hundred metres out while the overview stays clear. One strength drives all 3, and `?glow=` or `cityPage.setGlow()` changes it live.

Lamp light is baked. Every lamp's pool, and every building's own lights (shed door lamps, mostly), go into one 2048 square texture over the city: RGB is light, A is the ground height there. The ground and street shaders read it at each fragment, so pools follow the terrain exactly and stop at the water's edge. Building materials read it too and fade it out over the first 7 m of a wall, so ground floors catch the street light and rooflines stay dark. I tried instanced additive discs first; on hills they float in mid-air, and 5000 point lights was never an option.

### Checking the 3D city

`yarn shot city` is the loop for this, the same way `yarn shot asset` is for generators. It refuses anything but WebGPU, prints the scene budget and times frames on the GPU with Three's `GPUTimer`, since the frame interval is capped by vsync and hides the headroom.

```
yarn shot city --seed 1 --view all                 # overview, district, street and river on one sheet
yarn shot city --map town --view overview         # the small town: seconds, not minutes
yarn shot city --seed 1 --view all --size 2880x1800 --scale 2   # Retina cost
```

On this Mac (M3 Pro), seed 1 is about 4.1 million triangles in 730 draws, and takes 1.9 s to build in the page. GPU time is 5 to 8 ms per frame at 1600x1000, and 7 to 10 ms at 2880x1800 with a pixel ratio of 2, so 60 fps holds with room to spare. `yarn golden` keeps 3 presets of seed 1's fixture city (overview, district, street). Like the asset references, they're tied to this Mac's GPU.

**Known gap:** the browser and Node generate different cities from the same seed (seed 1 gives 5301 lots in the page and 5196 in Node). It's in `citygen` and predates V2; saves carry the city, so play and the goldens aren't affected. The 3D goldens load the Node-built fixture for that reason.

Left for V4, as planned: reflections on the wet streets and the water, more variety, and quality settings for weaker devices. The water is flat for now. Walls, roofs and stonework get a 2.2 albedo lift in the shader (`WALL_ALBEDO` and `ROOF_ALBEDO` in `materials.ts`), so roofs read from above while walls stay dark masses. 3 reads even better from the district view, if 2.2 turns out too timid in play.

### The 3D game view

The game page (`packages/game/index.html`) shows the same simulation either as the map or as the 3D city. `V` or the Map and City buttons switch between them, and the page starts in 3D unless `?mode=map` asks for the map. The city is built the first time you switch, which takes about 2 s for seed 1, and both views read the same worker output, so nothing in the sim knows which one you're looking at. The 3D setup (renderer, sky, lights, bloom, camera) lives in `CityView` in `packages/game/src/city/view.ts`, and `city.html` uses it too, so the two pages can't drift apart.

Controls in the game's 3D view:

- Left click is the tools' (see Buses below). A press that moves more than 4 px doesn't count as a click.
- Middle drag turns and tilts, right drag pans, and the wheel zooms toward the cursor.
- WASD pans and Q and E turn, as on `city.html`.

**Picking.** `CityView.pick` turns a screen point into a city-space point on the ground or the water. It marches the cursor's ray down from the highest ground in 3 m steps, then bisects to the crossing (`rayToGround` in `render-3d/src/pick.ts`). Buildings don't stop the ray on purpose: a stop behind a tower goes where the cursor points on the map. `StreetIndex` in `core` then snaps the point to the nearest street within 15 m, using a 50 m grid of edges, and the map uses the same index, so both views snap to the same street. The HUD shows the street under the cursor, and `neonTransit.pick(px, py)` returns it to scripts.

**Moving agents.** `AgentLayer` (`render-3d/src/agents.ts`) draws every car and walker as instanced meshes, about a dozen draws whatever the count. Cars come from a new `car` kit generator (about 160 triangles, a dark body with white headlights and red tail lights), in 6 variants, and each agent keeps its variant by id. Walkers are plain lit boxes for now. The sim posts output a few times a second at most, so the layer glides each agent from where it's drawn to its new position over the time between outputs. An agent that jumps more than 40 m snaps instead. Height comes from the street surface under the agent, and heading from its direction of travel, unless the sim sends its own.

The agents are G2's citizens, read straight from `SimOutput`: `agentX`, `agentY` and `agentKind`, plus `agentId` so the glide follows the same person between outputs, `agentZ` for bridge decks, and `agentHeading`. Heading only counts while someone moves, because the sim sends 0 for anyone waiting at a junction and they'd all snap to face east. Stuck cars are drawn like other cars for now. On `saves/demo.json` at 08:00 that's about 3,100 cars and 3,700 walkers at 60 fps.

The sim decides where on the street everyone is drawn: walkers on a pavement, cars in a lane to the right of travel, queues held back from the junction. The layer only glides between outputs, and bends a car's glide into a curve when its heading changes, so it turns through a junction instead of cutting the corner.

**Overlays.** The Uses, Traffic, Demand and Coverage buttons work in both views, in the style of Cities in Motion. Clicking the active one turns it off. Off, the map shows land use (its normal look) and the 3D city its own lights. In 3D each overlay dims the buildings and adds a colour (`CityOverlay` in `render-3d/src/overlay.ts`):

- Uses tints each building by its lot's main use, in the map's colours. Every building vertex carries its lot (a `lot` attribute), so a building is one colour even where it overhangs its lot or touches a neighbour of another use.
- Traffic draws a ribbon over every street, green to yellow to red by `edgeLoad`, and grey when closed. Each colour is scaled to a set brightness that rises with load and stays under the bloom threshold, so yellow can't outshine red. The buildings dim less so you can still read the city.
- Demand tints buildings by zone cell: amber for trip starts and cyan for destinations, scaled to the busiest cell.
- Coverage tints buildings red to green by how well stops serve the cell. The data is G3's (`coverage` per zone cell), and until it's in the output everything reads as unserved, which is true while there are no stops.

The zone overlays read a texture by world position, so an overlay costs a texture read or 2 per fragment and nothing when it's off. Empty zone cells (no lot centre) stay untinted, so water and parks don't glow. Cars and walkers get their own set of materials so they keep their colours.

For load testing, `city.html?traffic=N` adds N agents of made-up traffic (`FakeTraffic`). It's seeded: cars drive on the right, walkers keep to the pavements, and both turn at random at junctions.

```
yarn shot city --seed 1 --view district --traffic 20000   # frame cost with 20,000 agents
yarn shot city --seed 1 --view street --traffic 20000 --frames 0
```

### Buses (G3, as built)

**Tools.** The dock has two menus, Bus (Stop, Line, Depot) and Tram (Stop, Line, Depot, Track); a menu's button opens it over the dock and puts the tool down, and Esc with no tool in hand puts the menu away. The keys are still 1 Look, 2 Stop, 3 Line, 5 Depot, 6 Track (4 was Close, which went: the sim's `closeStreet` stays, for tests and recipes); a key opens the menu its tool is in, Track the Tram one. Look has no button: Esc drops any other tool back to it. With Look, Esc closes the panel opened last (clicking one to bring it forward doesn't change that), then the one before it, and Backspace closes them all. Stop places a stop on the street under the cursor (§300), on the kerb you click, and shift-click removes one. Line clicks stops in order, and clicking a bare street places a stop there first. Clicking the last or first stop again, or Enter, finishes the line. Backspace drops the last stop and Esc drops the whole draft. The tool logic is a pure class (`Tools` in `packages/game/src/tools.ts`), tested without a browser. It turns clicks into sim commands, and the worker applies them at once even while paused.

**Stops and routes.** A stop stands on one kerb (`side` 1 is right of the street's from → to, -1 left; `stopSide` in core works it out from a click). Buses drive on the right, so a stop is served only by buses driving its directed edge: `StopView.dir` is 2·edge on the right kerb and 2·edge+1 on the left. The other kerb at the same spot is free for a stop the other way. `x, y` stay on the centre line and `kerbX, kerbY` say where the pole stands.

Every line is a loop: it calls at its stops in order, then drives from the last back to the first by the quickest way. There's no there-and-back: to serve the way back, put stops on the other kerb and add them to the line in order. Buses never turn back up the street they're on except at a dead end, so they go round the block to reach a stop on the far kerb or to turn round. The planner (`planLinePath`) searches over directed edges so it can forbid those U-turns. Save version 5 added the side. A version 4 save loads with every stop on the right kerb and its lines planned again as round trips.

**Lanes.** Buses keep to the kerb lane, where the stops are. On a street with 2 lanes each way (`LANES`) they move to the inner lane over the last 30 m before a left turn (or a dead-end turn), unless they call at a stop in that stretch, and are back at the kerb on the next street. `LineView.lanes` gives 2 numbers per path edge, metres right of the centre line entering and leaving it, and core's `laneAt` says where in between; the sim draws buses with it and the 3D band follows the same offsets, so the two line up.

**Planning a line being drawn.** The draft uses the same planner as real lines: `planLinePath` is built from `routeLeg` (one stop to the next), and the page's `DraftPlanner` (`game/src/draft-route.ts`) calls it on the main thread with legs cached by stop, so a pointer move replans only the 2 legs touching the stop under the cursor (about 2.5 ms at worst on the demo city). `draftRoute` splits the loop into the route so far, the pending leg to the hovered stop and the closing leg back to the first.

**Line panel.** Clicking a line or a new line selects it. The panel shows its stops, buses (−/+ buys at §6,000 and sells for half), fare (±§0.50, up to §10), and the headway and round trip. Headway = round trip / buses.

**The sim.** Buses drive in traffic as two cars' worth of road and slow on climbs. At a stop riders get off, people waiting for the line get on (60 seats), and the doors take time per passenger. A bus that's closer than 0.8 of an even spacing to the one ahead holds at the stop for up to about 27 s. Without that, buses bunched into pairs within a day and stranding tripled. People who wait too long give up and walk (stranded). Money starts at §40,000. There's no credit limit yet, so building goes on however negative money gets.

**Coverage.** `SimOutput.coverage` holds one value per zone cell, from 0 to 1: the best stop within walking reach of the cell's centre (630 m, the same reach the route table uses). Each stop counts by how near it is, times how often a bus calls, with full marks at every 10 minutes or better. A stop that no line with buses calls at counts as 0. Both views' Coverage overlays read it.

**What the map draws.** Routes glow in their line's colour, and the others dim when one is selected. Stop rings grow with the queue. Bus sprites fill white from the back as they load. The line being drawn is dashed. People waiting stand on the pavement by their stop.

**What the 3D city draws.** The same network, in `TransitLayer` (`render-3d/src/transit.ts`), which reads the worker's output like the map does and only rebuilds meshes when `transit.version` changes:

- Each line is a band in its colour along the route the buses drive (`LineView.edges`), in their lane, with dark arrows sliding the way they go (Cities in Motion style). It rounds each junction with a short curve and runs from the last stop back to the first. Lines sharing a lane split it, and the others dim when one is selected. The band stays under the bloom threshold so the arrows read. It follows `LineView.lanes` through core's `laneAt`, the same offsets the buses drive, so the band moves to the inner lane before a left turn when the bus does.
- Every stop gets a shelter on its own kerb (`StopView.side`) and a ring on the road that grows with the queue. The selected stop's ring is pink.
- With the Stop or Line tool over a street, a shelter follows the cursor on the kerb `stopSide` picks, the same rule a click uses, so you see where the stop will go before placing it.
- Buses are the `bus` asset in their line's livery, one instanced set per line, gliding between outputs like the cars do. A bus standing at a stop keeps the way it faced.
- The line being drawn is the same arrowed band along the route the buses will drive (`TransitDraft.route`, from the page's `DraftPlanner`), with the `pending` leg to the stop under the cursor fainter and the `closing` leg back to the first stop fainter still. Before the planner can route it, it's dashed and straight between its stops.
- People waiting are standing walkers (agent kind 4) in the agent layer.

`neonTransit.buses` lists where the buses are, so a script can point the camera at one.

**Scripts.**

- `yarn replay one-line --days 5` plays `saves/fixtures/one-line.recipe.json` (7 stops down the demo city, 5 more coming back on the other kerb, 6 buses) and prints a row a day: trips by mode, boardings, stranded, fares, running costs and money. Use `--every 2` for 2-hour rows. On 2026-12-28, with sided stops, the line carried about 860 boardings a day, about 2% of trips, with an 11.6-minute round trip. It earned about §1,700 in fares against §1,440 running costs, and stranded 80 to 115 a day (about 30 before stops had sides).
- `yarn new-save saves/demo.json` (seed 42; saves aren't in git, so make it fresh), then `yarn shot play saves/demo.json saves/plays/first-line.play` builds the same line through the line tool and the panel buttons, then screenshots named moments into `shots/play/`. The step list is at the top of `packages/shot/src/play.ts`.
- Recipes accept every sim command: closeStreet, placeStop, removeStop, createLine, editLine, removeLine, setLineHeadway, setLineFare, setLineDepot, placeDepot, removeDepot, buyBuses, sellBuses, setServiceProfile, sendBusToDepot, sellBus, layTrack, linkTrack and removeTrack.

On the M3 Pro, 20,000 agents (14,021 cars and 5,979 walkers) add about 0.2 ms of CPU and 0.3 ms of GPU to a district-view frame, and it stays at 60 fps. `yarn golden` adds `asset-car` and `city3d-traffic`, which is the street preset with the same 20,000 agents, captured without the glide so it's stable.

## Code layout

Everything is TypeScript, with Three.js for drawing. No Rust. The parts are separate packages with narrow interfaces, so the simulation or the renderer can be rewritten in something faster later without touching the rest.

| Package | Job | May depend on |
| --- | --- | --- |
| `core` | Maths, seeded RNG, ids, shared data types | Nothing |
| `citygen` | Land, streets, lots, land use. Seed in, city data out | `core` |
| `sim` | Citizens, journeys, traffic, buses, economy. Fixed tick, deterministic | `core` |
| `assets` | Geometry kit, materials, components and generators | `core`, Three.js |
| `render-map` | The 2D neon map view | `core`, Three.js |
| `render-3d` | The 3D city view | `core`, `assets`, Three.js |
| `game` | Input, tools, UI in HTML and CSS, audio | Everything above |
| `cli` | Node tools: run a simulation, replay commands, hash state | `core`, `citygen`, `sim` |
| `shot` | Browser tools: screenshots through Playwright | Drives the built game page |

3 rules keep the boundaries real. The package manager and the TypeScript settings enforce the first without any lint of our own: `sim` and `citygen` don't list Three.js as a dependency, and they compile without browser types.

- **`citygen` and `sim` never import Three.js or touch the browser.** They run the same in a worker, in Node and in a test.
- **The simulation talks through 2 channels.** Commands go in (place stop, add bus), each stamped with the tick it applies on and applied only between ticks. State comes out as flat typed arrays: positions, headings, loads, one array per field. A Rust or WebAssembly simulation later would fill the same arrays.
- **The 2 views read the city data and the simulation's state arrays, and nothing else.** Neither holds game logic, so the map and the 3D view can coexist, and either can be replaced.

The simulation keeps its own data in typed arrays too (one array per field, indexed by citizen), which is what keeps 25,000 citizens affordable in JavaScript and makes a later port mechanical.

### Height is in the data from day one

The 2D map draws a flat picture, but the city underneath has full elevation. Every street node has a height, every street segment a gradient, and bridges sit on their own level above what they cross. Walking cost and bus speed use the gradient from the first playable build. The map shows hills with contour lines and shading. When the 3D view arrives it reads data that was always there.

### Rebuild and test times

| Change | What happens | Wait |
| --- | --- | --- |
| Anything in the game | Hot reload in the page | About 1 second |
| Simulation or city logic under test | `vitest`, in Node, no browser | Seconds |
| A recorded session replays 5 days | `cli` runs the simulation in Node and prints metrics | Seconds to a minute, unmeasured |
| Visual regression | `shot` re-renders the reference sheets and diffs them | Under a minute |

## Save, load and test tooling

Save and load exist from G0, because every test and every screenshot starts from one. Tooling that saves the agent repeating itself is part of each milestone's scope, on the same footing as the feature.

### Saves

A save holds the generated city, the player's network and a snapshot of simulation state. Saves are versioned JSON plus binary arrays, and they load the same in the browser and in Node. Storing the city (a few MB) means a save survives changes to the generator.

Test fixtures are recipes, so they survive too. A fixture is a seed, a list of commands that place things by map position, and a number of hours to run: `empty-city`, `one-line`, `rush-hour-jam`, `bunched-buses`, `late-game-network`. One command rebuilds them all after a generator change. A bug report is a save file; the regression test for it is a recipe.

### Scripts

Each of these is one command with short, fixed-format output, so a check costs a few lines of reading instead of a session of clicking around.

| Command | What it does | Arrives |
| --- | --- | --- |
| `yarn check` | Types, lint, unit tests. The thing to run before every commit | G0 |
| `yarn sim <save> --hours 6` | Runs the simulation in Node from a save and prints a metrics table: ridership, mode share, average journey time, income, stranded passengers | G0 |
| `yarn shot map <save>` | PNG of the 2D map, with optional overlays and a time of day | G0 |
| `yarn fixtures` | Rebuilds the fixture saves from their recipes | G1 |
| `yarn golden` | Re-runs the reference saves and sheets, reports only what changed | G1 |
| `yarn replay <recipe> --days 5` | Replays a recorded command script on its seed. Used for balance and for catching crashes in long runs | G3 |
| `yarn shot play <save> <script>` | Drives the real game page: loads a save, replays scripted clicks and keys, screenshots named moments. For UI and tool testing | G3 |
| `yarn shot asset <name> --sheet 20` | Contact sheet, turntable or debug views of a generator, on WebGPU | V1 |
| `yarn shot city <save> --view overview` | PNG of the 3D city from a named camera | V2 |

There's no bot that designs networks. Planning a sensible network for an arbitrary city is a project of its own, and replaying recorded sessions covers balance and soak testing.

The game page takes the same inputs through its URL (`?save=one-line&time=08:00&speed=4&overlay=demand`), so a person and a script reach the same state the same way.

2 habits go with these. When the agent does something by hand twice, the third time it becomes a script. And determinism is tested from G0: the same save and the same tick-stamped commands must give the same state hash, in the browser and in Node, or none of the above can be trusted. This is about the simulation being repeatable, so that a failing test fails every time.

## Milestones

The game track gets to something playable as fast as possible, drawn on a 2D neon map. The 3D track starts once the city generator is producing good cities, and runs in parallel from there. Each milestone ends with something you can look at or play.

### Game track

| # | Milestone | Done when |
| --- | --- | --- |
| G0 | **Foundations.** Workspace and packages, simulation in a worker with tick-stamped commands, a map page, save and load, the 3 G0 scripts, the determinism test | The agent can load a save, render a PNG and read it back with one command |
| G1 | **City on the map.** Terrain with hills and water, streets and a joined-up main road network, bridges that lead somewhere, blocks, lots, land use, industrial estates, parks, an airport, districts, the 200-seed checks, fixtures | A contact sheet of 20 seeds looks like 20 different European cities |
| G2 | **People.** Citizens, trips, zones and the route table, walking, shared cars and kerb parking, the traffic model, daily rhythm, demand overlays, a benchmark at full population and 4x speed | You can watch the commute build and the roads clog with no buses at all |
| G3 | **Buses.** Stops, line tool, the standard bus, boarding, fares and costs | The loop is playable: build a line, watch it fill, make money |
| G3.5 | **Depots and service.** Depots on eligible lots, a home depot per line, service frequency and the city's service profile, fleets owned by depots, wear and servicing, the 2 ways a bus goes in | A lean fleet visibly wears down by evening, and a spare or 2 in the right depot keeps the line on its headway |
| G3.6 | **Trams.** Track laid and linked by hand as in Road Lab, tram lines and depots, a 4-car articulated tram that bends at its joints, faster than a bus, rails in 3D | A tram line runs a loop on track you laid, turning only where you linked it |
| G4 | **Arcade layer, part 1.** Nightly report, upgrades (including the other bus models), licences, Flow, patience, Hold and Express, breakdowns, sound | An hour of play keeps handing you new problems and new toys |
| G5 | **Arcade layer, part 2.** Surges, Green Wave, signal priority | The quiet stretches have something in them |
| G6 | **Finish.** Onboarding, save slots and autosave in the UI, balance from replayed sessions | Someone who isn't you can play 30 minutes unaided |

The 2D map stays in the finished game as the planning view, so none of it is throwaway.

### 3D track

Starts after G1, when there are real cities to build on.

| # | Milestone | Done when |
| --- | --- | --- |
| V1 | **Pipeline v0.** The starting geometry kit, first materials, turntable and contact sheet in `shot`, style bible. First assets: 3 building archetypes, a bus, a stop, a street lamp | You approve the first contact sheets |
| V2 | **3D city.** Terrain mesh, draped streets, fitted buildings merged by tile, bridges, night lighting, bloom, fog | A generated city flies at 60 fps and looks like the place |
| V3 | **3D game view.** Buses, cars and people moving, line ribbons, stop and line tools working in 3D, switch between map and city | You can play the whole game in either view |
| V4 | **Look.** Wet streets, more building and prop variety, district signage, weaker-device settings | Screenshots you'd want to show someone |

## Risks

- **JavaScript speed.** 25,000 citizens in typed arrays should be fine, and I haven't measured it. G2 includes a benchmark at full population and 4x speed. If it falls short, the first lever is fewer simulated citizens each standing for several people, and the second is porting `sim` behind its existing interface.
- **Three.js on weaker devices.** The 3D view gets quality settings (resolution scale, light count, post-processing off) in V4, and the 2D map is always available as the cheap view. Three.js falls back to WebGL where WebGPU is missing, with fewer effects.
- **Organic streets are the hard part of generation.** Growth-based street generation gives good results but messy graphs (slivers, near-duplicate junctions, acute corners). Budget real time for cleanup in G1.
- **Hills touch everything.** Street gradients, building bases, bridges, bus speed, walking cost and the camera all have to handle slope. Generation stays 2.5D (no tunnels, no overpasses besides bridges) to keep this contained.
- **Route table cost.** A few hundred zones means tens of thousands of zone pairs per rebuild, with 5 journey shapes each. I expect a few seconds in a background worker and haven't measured it. G2's benchmark covers it; the levers are bigger zones and fewer refreshes.
- **Real-time buses on a 10 minute day.** A cross-city ride takes half a game day. If that feels wrong in play, the day length is one number to change.
- **Agent taste.** A model judging its own screenshots drifts toward "fine". The style bible and your approval on contact sheets are the check.

## Decisions

Settled: open-ended campaign with arcade mechanics and no fail state, permanent night, real elevation, TypeScript and Three.js, 2D first, shared cars, journeys that mix walking, driving and buses, European street patterns.

**Stack.** TypeScript throughout, Three.js for rendering, running in the browser. Simulation, city generation and each view are separate packages behind narrow interfaces, so any one of them can be ported to something faster later.

Considered and dropped: a Rust core compiled to WebAssembly (a second language before we know we need it), Rust with our own renderer on wgpu, Godot with C# or a Rust core, Bevy.

**Tooling.** Save and load from the first milestone, and scripts for anything tested more than twice.

**Review.** A design review on 2026-12-28 raised 23 points. All are folded in above, with 2 changes to its advice: surges stay (moved to their own milestone), and the day stays at 10 minutes with vehicles at real-time speed. G2's measurements later changed that to a 45-minute day with everything moving at 1.5x (see Time and speed).

**Order.** Playable game on a 2D map first, 3D city built in parallel after the city generator works.

# Ridership: getting people onto transit

This is the plan for making people use the transit you build. It covers what each person weighs when they pick a way to travel, why they currently skip buses and trams, and the work to fix that. `docs/plan.md` sets out the game; this doc is about the one thing the game rests on: a good network wins trips, and a bad one doesn't.

The principle: driving stays as attractive as it really is, and the jams stay. Nobody gets pushed out of their car by a rule. Transit has to earn its riders by being quicker, cheaper or less hassle than the car for the trips it serves, and the player sees why when it isn't.

## Where we are

I measured this on seed 42 with 20,000 people (scripts were throwaway, numbers below are from those runs).

- **The city locks up without any transit.** At 06:00, 89% of trips set off by car. At 08:00 there are 8,144 cars on the road; at 10:00 there are still 7,336, and only about 400 finish per game hour. A car's time on the road grows by about 110 s every game hour, which is a game hour (112.5 s): they basically aren't moving. 8,000 cars fill only about a fifth of the street space, so this looks like cars blocking each other at junctions more than too much traffic. Not proven yet.
- **People can't see the jam.** `carSpeedOn` and `captureRouteInputs` in `packages/sim/src/simulation.ts` make a jammed street look at most about 3x slower than free flow, plus 2 s per car standing in its queue. Drives that finished took 2.4x the router's estimate at 08:00 and 3.4x at 10:00, and those are the short ones that got through.
- **So the router promises buses that never come.** A line on the busiest 2.6 km commute, 20 buses every 18 game minutes: the router put the bus at 62% for those commuters. From 06:30 to 10:00, 16 people boarded and 34 gave up waiting. 17 of the 20 buses never reached the line.
- **On empty streets, the best bus only ties the car.** That same direct line costs about 580 weighted seconds against the car's 610, so about 60/40. One change, or a longer headway, and the car wins.
- **There's no changing between stops.** `buildTransitTable` in `packages/sim/src/transit.ts` only lets someone change line at the very stop they got off at. A bus stop round the corner from a tram stop doesn't connect, so mixed bus and tram journeys can't happen.
- **The test that checks a line carries people can't show any of this.** "A line in a city" in `packages/sim/src/transit.test.ts` runs on the 450 by 300 m grid map, where walking honestly beats the bus. Its boardings come from the logit's spread, and 57% of the people who choose the bus get to the stop and walk on from there (correctly, since that's cheaper). That's why it needed 9 hours, then 12, for a couple of boardings.

How far people walk now, for reference: almost everyone walks under 300 m, it's even at about 500 m in a straight line, and almost nobody walks past 1 km. In a real city people walk 800 m to 1 km without much thought, but this split falls out of the costs and I don't plan to change it.

## What we're aiming for

Everything below gets tuned against these cases, on the corridor map (see step 1) and on generated cities.

| Network | Rush hour                                                                                                    | Who takes transit                                                                                                                                  |
| ------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| None    | Clearly jams (trips 2 to 3x their free-flow time, some streets at a standstill), then drains by late morning | Nobody                                                                                                                                             |
| Decent  | Slow but moving                                                                                              | A line takes a fair share of the trips it serves                                                                                                   |
| Good    | Flows                                                                                                        | A direct line every 10 game minutes takes about 75 to 80% of the trips it serves against a car on empty streets, and still wins with 1 good change |

And always: walking still wins short trips, and a poor line (long headway, stops far apart) loses to the car.

## The work

In this order. Steps 1 and 2 come first because they're how we see whether everything after them works.

### 1. A corridor test map and a ridership report

The grid map is right for traffic and wrong for transit. I'll add `corridor` to `TEST_MAPS` in `packages/sim/src/test-maps.ts`: about 2.5 km by 600 m, homes at the west end, offices at the east end, 2 or 3 parallel streets, an avenue and a boulevard, with some cross streets missing so that 2 nearby parallel streets aren't joined.

Tests on it, replacing "a line in a city":

- A bus line along the corridor takes a clear share of the commuters it serves by 09:00, with a boarding count nowhere near the edge.
- 2 lines that cross, with stops on different corners of the junction, carry people who change between them.
- Short trips still walk.
- With no line, the rush jams and then drains.

A tuning tool to go with it: `yarn ridership [--seed N | --map NAME]`. It runs the morning, optionally with a line on the busiest commute corridor (what my diagnostic scripts did), and prints the share for each way of travelling by distance band, cars on the road and stuck by hour, boardings, and people who gave up at a stop. Each later step gets checked with it.

Small fix while here: `stats.busTrips` counts people who chose the bus and then walked on from the stop. It should count trips that actually boarded.

### 2. A panel for a person

Click someone (walking, driving, waiting at a stop, or on a bus from the bus panel's Riders tab) to open their panel. It has the same shape as the line, depot and bus panels: a header with a one-line status, actions (follow, centre), then tabs.

- **Person:** where they live and work (district and what the lot is), what they're doing now ("driving to work", "waiting at Stop 12 for line 3", "on line 3 to Stop 20"), and their day (when they leave for work and come home, any errand or night out planned).
- **Journey:** the trip they're on or about to make. For each way they could go, the cost and how it's made up, plus the chance of each:

  |                      | Walk      | Car     | Transit |
  | -------------------- | --------- | ------- | ------- |
  | Walking              | 1,120     | 40      | 210     |
  | Waiting              |           |         | 25      |
  | Moving               |           | 250     | 260     |
  | Fixed, fare, parking |           | 360 + 0 | 30 + 40 |
  | **Total**            | **1,160** | **650** | **565** |
  | Chance               | 0%        | 21%     | 79%     |

  The transit column also lists the plan: walk to Stop 4, line 2 to Stop 9, walk to Stop 31, line 5 to Stop 40, walk on.

The breakdown means `journeyCosts` in `packages/sim/src/choice.ts` returns the parts and not only the totals, and the route table keeps enough to rebuild the stop-by-stop plan (it mostly does already, through `boardStop`, `rideLine` and `rideAlight`). The page gets it through a worker call like `riders`, named `citizen`, so it costs nothing when no panel is open.

It's a debugging view at heart, but it's also the clearest way for a player to see why someone drove, so I'd keep it in the game.

### 3. Make sure the jam clears

Before touching costs, check that the jam gets better when cars leave. A real rush-hour jam drains through the late morning; ours still has 7,000 cars on the road at noon. If cars lock each other at junctions for good, transit could take 30% of them off the road and the city would stay stuck, and nothing the player built would show.

Using `yarn probe` and its held-car reasons, find what the longest-held cars are waiting for, and fix whatever keeps junctions locked. The target is the "None" row above: it jams at the rush and then drains. This might turn out to be several small fixes, or it might be real demand, in which case it's fine as it is and the next steps handle it.

### 4. Let the router see the jam

Record how long cars actually take on each street: when a car leaves a directed edge, add its time on it to a running average for that edge. The route table then uses the larger of that average and today's formula, and for a street where cars are standing, also the time the longest-waiting one has been there. That way a street where nobody's leaving still shows up as slow.

Driving gets honest: in a jam, a 600 m to 1.5 km drive costs 2 to 5x more, so more people walk, and transit wins where it's really quicker. Bus and tram ride times already come from the same drive times (`BusNetwork.inputs`), so they get honest too, and trams on a boulevard's own track win outright. Nobody gets sent to a stop for a bus that's stuck in the jam.

The averages become part of the route inputs, which are saved and hashed already, so replays stay exact.

### 5. Changes between stops

Let someone get off one line and walk to another stop to board a different line, up to 300 m in a straight line. That's what makes bus and tram journeys mix.

Cheap enough to do on every route table build:

- Keep the pairs of stops within 300 m of each other in a straight line.
- For each pair, read the walking time from the walk tree the table already builds for each stop. That's one array read, and it gets parallel streets with no join right (they come out as a long walk).
- Add a walking edge between them to the stop-to-stop search in `buildTransitTable`, priced like any walk (`WALK_WEIGHT`), with the next boarding costing what boarding always costs.

On the passenger side, getting off at a stop where the table says to change means walking to the other stop and waiting there, the same as walking to a first stop.

### 6. Make driving cost what it costs, and give some people no car

This is the tuning step, done last because it depends on steps 3 to 5. Three levers, all in `packages/sim/src/tuning.ts` or next to it:

- **Parking.** It's the thing that keeps people's cars at home when they go into town, and it has the right shape: cheap for a suburb-to-suburb trip, where transit is weak, and dear into the centre, where your lines go. The penalty starts sooner than 60% full and gets steeper, and dense districts get paid parking, charged in credits and turned into seconds at the same rate as fares (`SECONDS_PER_CREDIT`). A driver who finds no space should pay for the search too, since today their car just vanishes on arrival.
- **Running costs.** Fuel by distance, in credits. A bus trip pays a fare; a car trip pays nothing but its flat 360 s. Long car trips get dearer, and those are the trips transit does well.
- **Who can drive.** Each person can drive or can't, set when the city is made, by how dense their home area is. Starting points are about 35% who can drive in the old core, 55% in inner districts and 75 to 80% further out, about 60% across the city. People who can't choose between walking and transit.

This is also the dial for how bad the jams get. If 60% calms them too much, it goes up to 70 or 75%. The rates above come from European cities, where 30 to 60% of households have no car, but the target table decides the final numbers.

It gives the first line something to do from day 1: people without a car are walking 1 to 2 km, a line beats that easily, and the player can see where they walk and put a line there. They aren't forced to ride, though. A poor line still loses to walking for anything under about 1 km.

Cars still don't belong to anyone, as `docs/plan.md` has it: nobody has to go and find their own car before setting off, and a driver takes whichever car is nearby as today. The flag only says whether someone drives at all. Saves from before it get the flag from the city seed when they load, so a loaded game is the same every time.

## Possible future plans

- **Bus lanes and signal priority.** Later. Buses can win without them, and the router seeing the jam (step 4) is enough for now.
- **Planning trips from measured bus times.** With step 4, ride times come from the same honest drive times, and a line that runs badly because of the player's choices should strand people. That's the game telling them.
- **Experience and habit.** People who had a good trip coming back, people who got stranded going back to the car for a while, and Flow making the whole city keener on transit (as `docs/plan.md` describes). It fits the game well, but it's another step after this one.
- **Park-and-ride, and transit then drive.** `docs/plan.md` promises these journey shapes and only walk, transit, walk exists. They're worth doing, after changes between stops.

## Open questions

- Is the noon jam a lock-up or real demand? Step 3 answers it, and the answer changes how much steps 4 and 6 have to do.
- Paid parking needs a price someone can see. Probably per district, shown on the district or in the person panel's Journey tab, but nobody can change it in v1.
- Whether 300 m is the right cap for changes. It's about 2 blocks here (a typical block is 145 m on its long side), which feels right, but the corridor tests will tell.

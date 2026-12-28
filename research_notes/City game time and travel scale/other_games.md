# Other city-builders and transport games: clocks vs travel speed

Scope note: the strongest primary sources I could fetch were OpenTTD (source code and dev blog), Citybound (Anselm Eickhoff's dev blog) and NIMBY Rails (Steam page, community wiki). I could not reach the Workers & Resources, Transport Fever 2, A-Train or Mini Metro wikis or Steam/Reddit threads: web search returned nothing, Reddit's JSON API refused, Steam store pages for A-Train needed sign-in, and the fandom and wiki.gg pages returned empty bodies or 404s. Claims about those games are listed under Gaps as unverified recollection, not as findings.

## How long is a game day, and is the calendar decoupled from the day/night cycle?

### Takeaway

Shipped transport games mostly avoid a short day that has to hold real travel times. OpenTTD makes a day ~2 real seconds and has no time of day; in 14.0 it split "calendar" time from "economy" time so it could slow the date without touching vehicles. Citybound settled on 1 real second = 1 game minute (24-minute day) as an explicit compromise. NIMBY Rails runs at 1:1 real time with a weekly timetable.

### Cited Findings

- **OpenTTD:** 1 day = 74 ticks; 1 tick ≈ 27 ms (`DAY_TICKS = 74`, `MILLISECONDS_PER_TICK = 27`) — [timer_game_tick.h](https://github.com/OpenTTD/OpenTTD/blob/master/src/timer/timer_game_tick.h), [gfx_type.h](https://github.com/OpenTTD/OpenTTD/blob/master/src/gfx_type.h)
- OpenTTD dev blog: "in TTD, one tick is 27 milliseconds, making a day 1.998 seconds", so a 30-day month is about one real minute — [OpenTTD devblog "Timekeeping", 2024-03-23](https://www.openttd.org/news/2024/03/23/timekeeping)
- OpenTTD 14.0 splits time into animation time, economy time (running costs, graphs, production, timetables) and calendar time (vehicle introduction and expiry, house styles, snowline). In the "Wallclock" mode, economy time shows in real minutes (an economy month is always 30 days = 1 minute, and a 12-minute period stands in for a year), and the calendar can be slowed down or frozen — [OpenTTD devblog](https://www.openttd.org/news/2024/03/23/timekeeping)
- OpenTTD 14.0 release notes: slowing calendar time "doesn't influence vehicle movement at all, nor the amount of goods transported, town growth"; it only changes vehicle introduction dates, inflation and aging — [OpenTTD 14.0 release](https://www.openttd.org/news/2024/04/13/openttd-14-0)
- Before 14.0, a community "Daylength" patch (later in JGR's Patchpack) slowed calendar and economy time together "at the expense of many side effects". Players liked one side effect, lower cargo production, so 14.0 added separate settings to scale production — [OpenTTD devblog](https://www.openttd.org/news/2024/03/23/timekeeping)
- **Citybound:** "Implemented a Time System … Compromise between pace of progression, believability of car movement speed, travel duration and more. 1 real second = 1 in-game minute; 1 real minute = 1 in-game hour; 24 real minutes = 1 in-game day; 1 season consists of 2 days; 1 year = 4 seasons = 8 days = 3.2 real hours." Speeds are 1x, 4x and 16x; at 16x a day takes 1.5 real minutes — [Citybound devblog, Road to Alpha Week 9](https://aeplay.org/citybound-devblog/the-road-to-alpha-week-9-a-day-in-the-life-of-a-citizen)
- **NIMBY Rails:** "Demand flow based on time of day and time of week, with time zone support. Find it boring when night time comes and the stations are deserted? No problem, start a new line ten time zones away." — [NIMBY Rails Steam page](https://store.steampowered.com/app/1134710/NIMBY_Rails/)
- NIMBY Rails timetable: "The timetable repeats itself every week." Line timetables follow patterns such as "half-hourly or hourly" and can have "peak and off-peak schedules" — [NIMBY Rails wiki: Timetable](https://wiki.nimbyrails.com/Timetable)

### Inferences

- There are two ways to make real-looking travel work. (a) Throw out time of day (OpenTTD, a day ≈ 2 s, so a trip lasting days is fine because no daily rhythm exists). (b) Slow the clock so that a day is long enough to hold trips (Citybound's 24 min/day, NIMBY's 1:1). Neither keeps a short day together with real travel speeds and daily schedules, which is our plan's combination.
- Citybound's 24-minute day is 2.4x our 10-minute day. Applied to our numbers, a 170-second trip becomes ~2.8 game hours instead of ~7. That is still long, but it fits two trips a day.
- OpenTTD's split (vehicles and economy on one clock, a cosmetic calendar on another) is the closest precedent for separating "simulation time" from "displayed date".

### Gaps

- I could not verify the Workers & Resources, Transport Fever 2, A-Train, Mini Metro, Tropico or Frostpunk day lengths (sources unreachable; see the scope note). Unverified recollection, to check before use: TF2 has a game-speed/date setting under which a year lasts several real minutes, and it has no time-of-day simulation; A-Train 9 shows a 24-hour clock with minute-level train timetables and very fast clock speed options.

## How fast do vehicles move relative to the game clock? How long does a commute take in game hours?

### Takeaway

In OpenTTD a vehicle crossing a map takes many game days, which nobody minds because there is no time of day. Citybound chose its clock specifically so that "believable car movement speed" and "travel duration" fit together. NIMBY Rails runs trains at real speed against a real clock, so travel times are literal.

### Cited Findings

- OpenTTD's economy units are tied to real seconds: "a vehicle service interval of 100 in-game days is about the same as … 200 real-time seconds" — [OpenTTD devblog](https://www.openttd.org/news/2024/03/23/timekeeping)
- Citybound names "believability of car movement speed" and "travel duration" as the constraints its 1 s = 1 min clock trades off — [Citybound Week 9](https://aeplay.org/citybound-devblog/the-road-to-alpha-week-9-a-day-in-the-life-of-a-citizen)
- NIMBY Rails passengers "continuously rate their experience based on the trip time and the fares", and the timetable uses real arrival and departure times — [Steam](https://store.steampowered.com/app/1134710/NIMBY_Rails/), [wiki: Timetable](https://wiki.nimbyrails.com/Timetable)

### Inferences

- At Citybound's scale, a car at 30 km/h moves 500 m per game minute. If that is also real-time speed on screen (1 real s = 1 game min), the car would move 500 m per real second. In other words, Citybound's cars could not have moved at real speed on screen while making trips take believable game time. The phrase "compromise between … believability of car movement speed, travel duration" points to that trade-off. Every game with a compressed clock has to choose between screen speed and clock speed.
- For us, the same arithmetic gives: a 10-minute day = 144 game seconds per real second. A bus at 30 km/h real-time speed covers 8.3 m per real second, which is only 8.3 m per 144 game seconds. That is why trips come out at ~7 game hours.

### Gaps

- I found no published number for how many game hours a typical commute takes in Citybound, TF2, A-Train or W&R.

## Do citizens follow schedules tied to the clock, or is trip generation continuous?

### Takeaway

Citybound tied behaviour to the clock (work in the morning, home in the evening; a table of needs weighted by time of day). NIMBY Rails varies passenger generation by time of day and week, but passengers spawn at stations rather than living daily lives. OpenTTD generates cargo and passengers continuously, with no clock to tie them to.

### Cited Findings

- Citybound: "If a citizen has found a work place, they will go there in the morning and return in the evening" — [Week 9](https://aeplay.org/citybound-devblog/the-road-to-alpha-week-9-a-day-in-the-life-of-a-citizen)
- Citybound's later model: when a person finishes an activity, they pick their 3 biggest problems by weighting resource deficits with an importance table that varies by time of day, then choose the place that gives the biggest improvement "in proportion to the time required (transport & doing an activity)" — [A Day in a Table](https://aeplay.org/citybound-devblog/a-day-in-a-table)
- Eickhoff spent two months on a detailed "Activity Network" scheduling model, then dropped it over "the huge computational complexity". He replaced it with a Prison Architect-style needs model: rough "how well are we doing on X" values that are "re-evaluated and applied many times per day", plus fast point-to-point pathfinding "to estimate travel costs" — [Towards Simplicity & Actual Realism](https://aeplay.org/citybound-devblog/towards-simplicity-actual-realism)
- NIMBY Rails: new pax "spawn in stations according to the spawn rate of a station", get a distance category (local, regional, long distance) and pick a destination. Demand flow varies with time of day and week — [wiki: Pax](https://wiki.nimbyrails.com/Pax), [Steam](https://store.steampowered.com/app/1134710/NIMBY_Rails/)
- OpenTTD industries produce cargo every 256 ticks (`INDUSTRY_PRODUCE_TICKS = 256`) and towns try to grow every 70 ticks. Both are fixed cycles with no time of day — [timer_game_tick.h](https://github.com/OpenTTD/OpenTTD/blob/master/src/timer/timer_game_tick.h), [devblog](https://www.openttd.org/news/2024/03/23/timekeeping)

### Inferences

- Citybound's "choose the next activity when the current one ends, weighting by travel time" approach handles long trips by itself: a citizen with a long commute simply does fewer activities. Nobody is forced to make a fixed 2-3 trips. This is a useful pattern for us, because it replaces a fixed trip count with what fits in the day.
- NIMBY's approach (time-of-day spawn rates at stops, no persistent daily agenda) is the cheapest way to get visible peaks without needing trips to fit inside a day.

### Gaps

- Citybound never shipped a finished release, so I found no evidence of how well its schedules worked at scale or whether long commutes broke them.
- W&R worker shifts and commuting: not verified.

## Are rush hours visible, and how are they produced?

### Takeaway

Among verified sources, peaks come from time-of-day weights: NIMBY's demand curve by time of day and week, and Citybound's importance-per-time table. OpenTTD has no peaks.

### Cited Findings

- NIMBY: demand by time of day and week; stations empty at night; timetables can have peak and off-peak patterns — [Steam](https://store.steampowered.com/app/1134710/NIMBY_Rails/), [wiki: Timetable](https://wiki.nimbyrails.com/Timetable)
- Citybound: the importance table is meant to give "a pretty direct and straightforward influence on producing realistic activity patterns throughout the day", with planned per-person random distortion "to create more variance" — [A Day in a Table](https://aeplay.org/citybound-devblog/a-day-in-a-table)

### Inferences

- Spreading departures with per-person variance (Citybound) or a smooth spawn-rate curve (NIMBY) is how these games avoid every agent leaving at the same tick. Our peak squashed into 75 seconds suggests our departure spread is too narrow relative to the clock.

### Gaps

- I found no measurements of peak width or shape in any of these games.

## How many agents are simulated vs the displayed population?

### Takeaway

Simulating fewer agents than the displayed population is common. Citybound simulates only the commuting part of neighbouring cities. NIMBY groups passengers with the same destination.

### Cited Findings

- Citybound: commuters and shoppers from neighbouring cities are "fake" citizens living at the connection point. "Only the actually commuting or shopping neighboring citizens have to be simulated, the rest of the neighboring city can be simulated more abstractly" — [Week 26](https://aeplay.org/citybound-devblog/the-road-to-alpha-week-26-commute-competition)
- Citybound linked a "statistical city simulation with the agent-based traffic simulation" — [Week 9](https://aeplay.org/citybound-devblog/the-road-to-alpha-week-9-a-day-in-the-life-of-a-citizen)
- NIMBY Rails: "For pax pathfinding and boarding, the game represents pax using groups of pax with the same destination" — [wiki: Pax](https://wiki.nimbyrails.com/Pax). The Steam page still advertises "simulating individual passengers" — [Steam](https://store.steampowered.com/app/1134710/NIMBY_Rails/)

### Inferences

- Grouping same-destination agents (NIMBY) is a direct option for our 15k-25k citizens. Trips could move as cohorts, which shrinks both the per-tick cost and the peak's vehicle count.

### Gaps

- I found no hard caps on citizens or vehicles for W&R, TF2, A-Train or Cities: Skylines-style games in reachable sources.

## Traffic model and gridlock behaviour

### Takeaway

I found no primary sources on gridlock handling for these games. Citybound's traffic was agent-based. OpenTTD vehicles are individual sprites with no despawn on congestion (not verified from a source here).

### Cited Findings

- Citybound: "agent-based traffic simulation", plus "very fast point-to-point pathfinding (already part of the traffic simulation)" reused to estimate travel costs — [Week 9](https://aeplay.org/citybound-devblog/the-road-to-alpha-week-9-a-day-in-the-life-of-a-citizen), [Towards Simplicity](https://aeplay.org/citybound-devblog/towards-simplicity-actual-realism)

### Gaps

- Gridlock behaviour (despawning, giving up, teleporting) for W&R, TF2, A-Train and NIMBY: not verified. Community lore says TF2 and Cities: Skylines despawn or teleport stuck vehicles; this is unconfirmed here.

## What players and developers said

### Takeaway

The clearest developer statements are OpenTTD's (players wanted a slower calendar, and the fix was to separate the calendar from vehicle movement rather than slow everything) and Citybound's (the clock is an explicit compromise; detailed scheduling was too expensive to compute).

### Cited Findings

- OpenTTD: "When players wanted to run steam engines for longer, they turned on 'Vehicle never expire' or used the date cheat"; the Daylength patch slowed everything "at the expense of many side effects"; 14.0's split keeps economy time at the normal rate "so it has none of the side effects" — [OpenTTD devblog](https://www.openttd.org/news/2024/03/23/timekeeping)
- OpenTTD: timekeeping mode "can only be changed before starting a game", because the 20-year-old code assumes things about time that break when switching mid-game — [devblog](https://www.openttd.org/news/2024/03/23/timekeeping)
- Citybound: "I slipped into the mindset that I have to make this approach work, no matter what … Such thinking patterns are very dangerous!" (about the over-detailed scheduling model) — [Towards Simplicity](https://aeplay.org/citybound-devblog/towards-simplicity-actual-realism)
- NIMBY Rails' roadmap lists "Real time based, fixed timelines for trains" as a planned feature — [Steam](https://store.steampowered.com/app/1134710/NIMBY_Rails/)

### Inferences

- For our problem, the relevant precedent is decoupling: run trips and traffic on a consistent sim clock, and treat the displayed date and day/night as a separate, possibly slower or cosmetic layer. Alternatively, lengthen the day (Citybound: 24 min) or scale screen speed down.

### Gaps

- I found no Reddit or Steam complaints that "commutes take days" (no access). The W&R, TF2 and A-Train community discussions remain unchecked.

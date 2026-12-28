# Cities: Skylines (2015) and Cities: Skylines II (2023): game time, travel scale, schedules and traffic

Scope: CS1 (with After Dark's day/night cycle, the Real Time mod by dymanoid, TM:PE despawning, the engine's buffer caps) and CS2 (the 24h cycle where one day is one month, citizen behaviour, pathfinding cost, despawning, and the Realistic Trips / Time2Work mod).

Source note: the Paradox wikis (skylines.paradoxwikis.com, cs2.paradoxwikis.com) and the Paradox forum returned a JavaScript "Client Challenge" page to scripted fetches, so I could not read them. CS2 facts come from the official developer diaries, read through Steam's news API for app 949230 (the URLs below are the ones that API returns). CS1 facts come mostly from mod source code on GitHub, which shows engine constants and behaviour directly. Where only a third-party summary of the decompiled game was available, I say so.

## 1. How long is a game day, and is the calendar decoupled from the day/night cycle?

### Takeaway

CS2 says it outright: a day/night cycle is a month on the calendar, a year is 12 in-game days, and a day lasts "a bit over an hour" of real time at normal speed. That is about 7x longer than our planned 10-minute day. CS1's vanilla clock runs the calendar date separately from the day/night frame counter. The most popular realism mod (Real Time) slows the day by 4x to 64x and pins the date to the sun.

### Cited Findings

**CS2**

- "One cycle through day and night equals one month and each season lasts about three months, with one year in the game taking twelve in-game days. The length of the day-night cycle is based on the map's climate and current season with nights being longer during the winter." — [CS2 dev diary "Climate & Seasons" (Aug 2023)](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/5124585319863893869)
- "When the game is playing at normal speed the in-game day is a bit over an hour in real life. At the highest speed, the in-game day is one-third of the normal speed in real-life." There are three speed settings plus pause. — [same diary](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/5124585319863893869)
- Colossal Order repeated it after launch: "Note that one day cycle in the game equals one month!" The monthly budget, loan interest and so on all tick on that day = month. — [CO Word of the Week #12 (Feb 2024)](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/5589599109279948073)
- Some systems run several times per day: "Passive Expansion Points are awarded 16 times throughout an in-game day" — [CS2 dev diary "Game Progression"](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/5127964289187608871). A patch changed death checks to "16 times per citizen per day instead of 4" and fixed time of day being ignored, which had caused "most citizens to die between 0 and 6 o'clock". — [Patch 1.5.4f1 "First Frost"](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/1825093633181729)
- Engine constant: CS2's `TimeSystem.kTicksPerDay = 262144`. This comes from a test stub in the Time2Work mod repo, and its tests also use `nativeDay=262144`. — [Time2Work tests/TimeUiRegression/Stubs.cs](https://github.com/ruzbeh0/Time2Work/blob/HEAD/tests/TimeUiRegression/Stubs.cs) (modder's mirror of the constant, not official docs)
- Time2Work's "Slower Time Factor" stretches the day without slowing the simulation: "This factor will slow down time and increase the length of the day... A factor of 2... will make the day last twice as long. Note that the simulation speed does not change". Its README says the option exists "to better align trip times with in-game travel times". Most of its country presets default to 3.5x, and one preset uses 1x. — [Time2Work Setting.cs](https://github.com/ruzbeh0/Time2Work/blob/HEAD/NightShift/Setting.cs); [Time2Work README](https://github.com/ruzbeh0/Time2Work/blob/HEAD/README.md)
- Time2Work also adds a "Days per Month" option that changes the aging scale, which separates the calendar from the day further. — [Time2Work README](https://github.com/ruzbeh0/Time2Work/blob/HEAD/README.md)

**CS1**

- Vanilla CS1 has `DAYTIME_FRAMES = 65536` simulation frames per in-game day (2^16), `SIMULATION_DAY_FRAMES = 585` and `SIMULATION_WEEK_FRAMES = 4096`. — [third-party summary of the decompiled CS1 code, Laszlo19/city-builder-game docs/cs1-inspiration.md](https://github.com/Laszlo19/city-builder-game/blob/HEAD/docs/cs1-inspiration.md) (secondary). Another mod's source confirms "The vanilla game's day in simulation frames (SimulationManager's cctor: DAYTIME_FRAMES = 65536)" — [RealGlassCS1 WaterWeather.cs, via GitHub code search](https://github.com/atianthony12/RealGlassCS1)
- Real Time sets frames per day to `1 << (23 - speed)`, with a speed of 1..7, defaulting to 4 by day and 5 at night (night is 22:00 to 06:00 by default). It also rewrites `m_timePerFrame = 24h / framesPerDay` so the calendar date follows the sun. — [RealTime TimeAdjustment.cs](https://github.com/dymanoid/RealTime/blob/master/src/RealTime/Simulation/TimeAdjustment.cs); [RealTimeConfig.cs defaults](https://github.com/dymanoid/RealTime/blob/master/src/RealTime/Config/RealTimeConfig.cs)
  - Arithmetic from that code: daytime at speed 4 is 2^19 = 524,288 frames per day, 8x vanilla. Night at speed 5 is 2^18, 4x vanilla. Speed 1 gives 64x and speed 7 gives the vanilla 2^16.
- Real Time says it plainly: "The game time flows slowly. The time speed can be configured for the daytime and for the night time separately." Because days are now long, it also says "1 in-game day equals to 1 citizen's year. Citizens live up to 85 years, so with Real Time - up to 85 in-game days", and the Campus DLC academic year lasts 7 in-game days. — [Real Time README](https://github.com/dymanoid/RealTime/blob/master/README.md); [Real Time Steam Workshop page](https://steamcommunity.com/sharedfiles/filedetails/?id=1420955187)
- Real Time adds weekends, vacations of up to 3 days (`MaxVacationLength = 3`) and sunrise/sunset that depend on map latitude and day of year. — [RealTimeConfig.cs](https://github.com/dymanoid/RealTime/blob/master/src/RealTime/Config/RealTimeConfig.cs); [README](https://github.com/dymanoid/RealTime/blob/master/README.md)

### Inferences

- If CS2 runs about 60 simulation ticks per real second at 1x (I did not verify this), 262,144 ticks is 72.8 real minutes. That matches "a bit over an hour". At 3x it is about 24 minutes.
- If vanilla CS1 also runs about 60 frames per second at 1x (also unverified), its 65,536-frame day is about 18 real minutes. Real Time's default daytime speed would then make a day about 2.4 real hours.
- Real Time had to override `m_timePerFrame` to keep the date in step with the sun. So in vanilla CS1 the calendar date and the day/night frame counter advance at different rates. Vanilla's calendar runs fast compared with the visible day, which is why the mod needed slow aging.
- The pattern in both games: the shipped game keeps a short day and makes the calendar a separate, faster abstraction (CS2: a day is a month). The realism mods then lengthen the day by 3.5x to 8x so that trips fit, and slow aging to match.

### Gaps

- I could not open the official CS1 wiki pages ("Time", "Day and night cycle") because they are behind a bot challenge. The real-time length of a vanilla CS1 day at 1x and the vanilla date rate per frame are unverified. The 18-minute figure above depends on an assumed frame rate.
- I did not find a post-launch official statement confirming the "bit over an hour" CS2 day. The figure comes from a pre-release diary, and launch performance problems may have made the real duration longer in large cities.

## 2. How fast do vehicles and pedestrians move compared with the clock? How long is a commute in game hours?

### Takeaway

Neither game ties vehicle speed to the clock. Vehicles move at a visually believable speed in world units per simulation frame while the clock runs much faster. A cross-town trip therefore takes several game hours, the same mismatch we measured. Real Time models a trip as 0.5–4 game hours. Time2Work's main fix is to slow the clock, not to speed up the vehicles.

### Cited Findings

- Real Time estimates travel time as building distance ÷ (`AverageTravelDistancePerCycle = 450` units ÷ cycle period in game hours), clamped to `MinTravelTime = 0.5` h and `MaxTravelTime = 4` h. The figure is cut to ×0.583 when the Realistic Walking Speed mod is active. — [RealTime Constants.cs](https://github.com/dymanoid/RealTime/blob/master/src/RealTime/CustomAI/Constants.cs); [TravelBehavior.cs](https://github.com/dymanoid/RealTime/blob/master/src/RealTime/CustomAI/TravelBehavior.cs); [RealTimeCore.cs](https://github.com/dymanoid/RealTime/blob/master/src/RealTime/Core/RealTimeCore.cs)
- Real Time builds the commute into the schedule: "Citizens remember how long they need to get to work and use this in their schedules - they try to be on-time." It reserves `PrepareToWorkHours = 1` h, and the earliest wake-up is 05:30. — [README](https://github.com/dymanoid/RealTime/blob/master/README.md); [Constants.cs](https://github.com/dymanoid/RealTime/blob/master/src/RealTime/CustomAI/Constants.cs)
- Time2Work's slower-time option exists explicitly "to better align trip times with in-game travel times". The option text adds that "the simulation speed does not change". Vehicles keep their speed and the clock slows. — [Time2Work README](https://github.com/ruzbeh0/Time2Work/blob/HEAD/README.md); [Setting.cs](https://github.com/ruzbeh0/Time2Work/blob/HEAD/NightShift/Setting.cs)
- Time2Work offers "Peak spreading: Long-commute workers can leave earlier to avoid peak congestion." — [Time2Work README](https://github.com/ruzbeh0/Time2Work/blob/HEAD/README.md)
- In CS2, time is the dominant pathfinding cost ("time is usually the most important as all agents tend to seek the quickest route"), and vehicles drive at road speed limits. — [CS2 dev diary "Traffic AI"](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/5124581515269430438)

### Inferences

- Real Time's 4-hour cap on estimated trips, the abandonment thresholds of 3.2–4 h (section 6), and its 8x slower daytime clock together show that even an 8x-longer day still yields multi-hour trips in big CS1 cities. The mod caps and gives up on trips rather than letting them run on.
- The fact that both mods' main lever is "slow the clock relative to vehicle movement" is strong evidence that the vanilla day is too short for real-speed vehicles. This is the same finding as our ~7-game-hour trip at a 10-minute day.

### Gaps

- I found no official number for vehicle speed in km/h against the clock in either game, and no official game-hour duration for a typical vanilla commute.
- I found no developer statement explaining why vehicle speed is not scaled to the clock.

## 3. Do citizens follow schedules tied to the clock, or is trip generation continuous?

### Takeaway

Vanilla CS1 is effectively continuous. Its citizens "never sleep and keep working and studying all night long", in the Real Time author's words, and the mod exists to add clock-tied schedules. Vanilla CS2 does tie activities to time of day and shows rush hours, but its timing profile is coarse ("static vanilla profile"). Time2Work replaces it with distribution-based departure times, three shifts and lunch breaks.

### Cited Findings

- On vanilla CS1, the Real Time Workshop page says: "Are you wondering why your Cims never sleep and keep working and studying all night long? Do you also think that the 'days' flying by on the time bar are not so real? A fully-crowded bouncy castle park in the middle of the night is not that nice, right?" — [Real Time Steam Workshop page](https://steamcommunity.com/sharedfiles/filedetails/?id=1420955187)
- Real Time's default schedule: wake 06:00, sleep 22:00, work 09:00–18:00, lunch 12–13, school 08:00–14:00, up to 2 h overtime, 80% on time. 13% (`SecondShiftQuota`) work a second shift and 6% (`NightShiftQuota`) a night shift. 80% go out for lunch and 30% shop "for fun". Events start 16–20 on weekdays and 8–22 at weekends. — [RealTimeConfig.cs ResetToDefaults](https://github.com/dymanoid/RealTime/blob/master/src/RealTime/Config/RealTimeConfig.cs)
- Real Time keeps a per-citizen schedule with a state machine (`CitizenSchedule.cs`, `ResidentState.cs`, `WorkShift.cs`). — [RealTime source tree](https://github.com/dymanoid/RealTime/tree/master/src/RealTime/CustomAI)
- CS2 citizens choose among activities such as "going to work or school, shopping, sleeping, or studying", and leisure destinations are chosen by "the amount of and how quickly they can gain Leisure while staying there as well as comparing the pathfinding costs". — [CS2 dev diary "Citizen Simulation & Lifepath"](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/5141475722341804099)
- The CS2 diary on Climate & Seasons promises: "Experience rush hours as the day comes to an end and settles into a calm night". — [Climate & Seasons](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/5124585319863893869)
- Time2Work describes vanilla CS2 as a "static vanilla profile" with "average behavior". The mod uses "Work arrival/departure... normal distributions to spread commutes", a "Three-shift model", lunch breaks, part-time and remote-work shares, weekday/Saturday/Sunday modes, and country presets "data-informed" from 18 countries. — [Time2Work README](https://github.com/ruzbeh0/Time2Work/blob/HEAD/README.md)
- Time2Work's README warns that "Existing cities may take a day or two in-universe to settle into new trip patterns after enabling." — [Time2Work README](https://github.com/ruzbeh0/Time2Work/blob/HEAD/README.md)

### Inferences

- Real Time handles trips longer than the time available in three ways: departing earlier based on the remembered commute, capping estimates at 4 h, and abandoning trips past a threshold (section 6). It does not teleport.
- Time2Work handles them by slowing the clock and by sending long commuters off earlier.

### Gaps

- I found no official CS2 document giving vanilla work hours or shift percentages. The cs2 wiki was unreadable.

## 4. Are rush hours visible, and how are they produced?

### Takeaway

Yes in CS2, by design. The traffic infoview's "traffic volume" chart by time of day exists to show rush hours. In vanilla CS1, rush hours mostly come from Real Time ("A lot of traffic, especially at rush hour times"). Both mods produce peaks with clock-based departure windows: fixed start times in Real Time, normal distributions in Time2Work.

### Cited Findings

- CS2: "traffic volume shows how many vehicles travel on the road network at different times of the day. High volumes of traffic indicate rush hours." — [CS2 "Traffic AI" diary](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/5124581515269430438)
- A CS2 patch note: "City production statistics are now sampled over a longer time period, reducing fluctuations caused by time of day" — [Patch 1.5.7f1 "Spring Cleaning"](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/1831432155564333)
- Real Time: "Expect a lot of traffic! Prepare your roads and plan wisely." — [Real Time Workshop page](https://steamcommunity.com/sharedfiles/filedetails/?id=1420955187)
- Time2Work: "rush hour peaks, quieter nights, lunch breaks, weekly rhythms", produced by normal-distributed arrival and departure plus peak spreading. — [Time2Work README](https://github.com/ruzbeh0/Time2Work/blob/HEAD/README.md)

### Inferences

- Both mods spread departures (Real Time with 80% on time and up to 2 h overtime; Time2Work with normal distributions and shifts) rather than using one start time. That is the standard way to keep a peak from collapsing into a single spike, which is our ~75-second morning peak problem.

### Gaps

- I found no measured shape (peak width in game hours) for vanilla CS2 rush hour.

## 5. How many agents are simulated against the displayed population? What are the hard caps?

### Takeaway

CS1 is hard-capped by fixed buffers: about 1,048,576 citizens, 524,288 citizen units and 65,536 moving citizen instances. The often-quoted vehicle cap is 16,384, which I could not verify in a primary source. Every citizen is an agent, but only travellers have positions. CS2 dropped hard caps but quietly lowers trip probability as cities grow ("citizens become a bit more passive"). A mod exposes this as "Traffic Reduction", with a vanilla value of 5.

### Cited Findings

- CS1 per-frame bucketing: 256 citizens per frame over 4096 buckets, giving a 2^20 = 1,048,576 citizen cap. CitizenUnits (≤5 citizens each) are 524,288. Moving instances are updated every 16 frames, with a cap of 16 × 4096 = 65,536 concurrent movers. Idle citizens "have no position at all"; an instance is spawned when a trip starts and released when it ends. — [third-party summary of the decompiled CS1 code](https://github.com/Laszlo19/city-builder-game/blob/HEAD/docs/cs1-inspiration.md) (secondary)
- Real Time "works best with medium-sized cities (population up to 65.500). With large cities, there are some game limitations that make it difficult for Real Time to keep the citizens behavior realistic... because every citizen needs to be precisely simulated." — [Real Time README](https://github.com/dymanoid/RealTime/blob/master/README.md)
- Real Time has a "Virtual citizens" setting (Vanilla / Few / Many; constants `FewVirtualCitizensChance = 20`, `ManyVirtualCitizensChance = 50`). This is a mechanism where some trips are not physically spawned. — [RealTimeConfig.cs](https://github.com/dymanoid/RealTime/blob/master/src/RealTime/Config/RealTimeConfig.cs); [Constants.cs](https://github.com/dymanoid/RealTime/blob/master/src/RealTime/CustomAI/Constants.cs)
- CS2: "Cities: Skylines II doesn't feature hard limits for agents moving about in the city... The only real limits to the simulation are the hardware limitations." — [CS2 "Traffic AI" diary](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/5124581515269430438)
- CS2 trip suppression: "when the city grows bigger there is a probability for whether or not an agent will travel to work or school. This is intended, and citizens become a bit more passive to reduce traffic, but there is no limit to the number of moving agents. This choice was made to keep traffic manageable because reducing private car ownership didn't help as city centers were filled with pedestrians. Performance gain from the reduced pathfind load was just an extra benefit." — [CO Word of the Week #13 (Feb 2024)](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/8033928544508006683)
- Time2Work's "Traffic Reduction" setting: "Lower values increase traffic in the city. Vanilla value is 5. Zero will have the maximun amout of traffic." The README calls it "simulation sampling intensity". — [Time2Work Setting.cs](https://github.com/ruzbeh0/Time2Work/blob/HEAD/NightShift/Setting.cs); [README](https://github.com/ruzbeh0/Time2Work/blob/HEAD/README.md)

### Inferences

- Both games end up with fewer physical trips than "every citizen does every trip": CS2 through a population-scaled trip probability, CS1 through Real Time's virtual citizens and its abandonment rules. Our planned 15k–25k agents making 2–3 trips each is below CS1's 65,536-mover buffer, but CS2's developers found that full trip generation swamps the roads even without caps.

### Gaps

- The CS1 vehicle cap of 16,384 (`VehicleManager.MAX_VEHICLE_COUNT`) is community knowledge. I saw mods reference the constant ([csl-traffic CustomCarAI.cs](https://github.com/joaofarias/csl-traffic/blob/HEAD/CSL-Traffic/AI/Vehicles/CustomCarAI.cs)) but not its value in a primary source. Treat it as unverified.
- I could not verify the exact CS2 trip-suppression formula or how the "5" maps to a probability.
- I found no official statement that one CS1/CS2 agent represents several people. Both appear to simulate citizens 1:1 and thin out trips instead.

## 6. Traffic model, and what happens in gridlock

### Takeaway

Both games are agent-based: every vehicle and pedestrian is a lane-following agent. CS1 vanilla despawns stuck vehicles; TM:PE lets players turn this off and calls despawning "easy mode". CS2 despawns on deadlock or when no path exists, but sends the citizen back to their previous location so jams can't be skipped. Real Time makes CS1 citizens give up stuck car trips after 3.2–4 game hours, and give up on waiting for public transport after too long.

### Cited Findings

- CS1 pathfinding (as the CS2 diary describes its predecessor) was proximity-based for service dispatch, and agents "would take the fastest route to their destination and stick to it, patiently sitting in a traffic jam... only changing their route if the road network was modified". — [CS2 "Traffic AI" diary](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/5124581515269430438)
- A third-party reading of CS1 code: lane cost is `segmentLength / laneSpeed` from the lane's static speed limit, so it does not respond to congestion, and "CS1 has no explicit capacity field: capacity is emergent from simulating individual vehicles". — [cs1-inspiration.md](https://github.com/Laszlo19/city-builder-game/blob/HEAD/docs/cs1-inspiration.md) (secondary)
- TM:PE has a "Disable despawning" toggle. Its tooltip translations describe despawning-enabled as the easy mode with less traffic congestion (the Chinese string reads "当前: 启用 (简单, 较小交通压力)", "currently enabled (easy, lower traffic pressure)"). A filter lets players pick which vehicle types may still despawn (`AllowedDespawnVehicleTypes`). — [TM:PE Menu.csv translations](https://github.com/CitiesSkylinesMods/TMPE/blob/master/TLM/TLM/Resources/Translations/Menu.csv); [TM:PE Gameplay.cs](https://github.com/CitiesSkylinesMods/TMPE/blob/master/TLM/TLM/State/ConfigData/Gameplay.cs)
- TM:PE's README points players to Broken Node Detector "to find and fix traffic despawning issues". — [TM:PE README](https://github.com/CitiesSkylinesMods/TMPE/blob/master/README.md)
- Real Time: "When waiting for public transport for too long or stuck in a traffic jam, citizens get angry and cancel their journeys." In code, a car trip is abandoned when time since departure exceeds `MaxTravelTime × 0.8 = 3.2` game hours (4 h if heading to work). The target building is flagged with `RegisterReachingTrouble`, and the citizen switches to "relax nearby" instead. Trips home are never abandoned. — [README](https://github.com/dymanoid/RealTime/blob/master/README.md); [RealTimeResidentAI.Moving.cs](https://github.com/dymanoid/RealTime/blob/master/src/RealTime/CustomAI/RealTimeResidentAI.Moving.cs); [RealTimeResidentAI.cs](https://github.com/dymanoid/RealTime/blob/master/src/RealTime/CustomAI/RealTimeResidentAI.cs)
- CS2 is agent-based with per-agent car following: "all vehicles and pedestrians take into account all nearby agents at all times". Agents use multiple lanes, overtake, reroute around accidents, and pathfinding cost combines Time, Comfort, Money and Behavior, weighted by age group (teens favour money, adults time, seniors comfort). Parking availability is part of the path cost. — [CS2 "Traffic AI" diary](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/5124581515269430438)
- CS2 despawning: "A citizen can despawn in some circumstances: for example, when there is a dead-lock with other agents, such as an overly long queue of cars, or there is no reasonable path to their destination. There is still the rule that a citizen cannot teleport to their destination. If they despawn, they teleport to their previous destination so they can't just skip bad traffic by teleporting." — [CO Word of the Week #13](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/8033928544508006683)
- CS2 cargo: "if the vehicle carrying the resource is stuck then it will despawn and those resources are sent back to the owner's building where it will try to send a new vehicle" — [CO Word of the Week #11](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/5582843074955629420)
- CS2 despawn bugs from patch notes:
  - "Fixed cars unnecessarily despawning in roundabouts" — [Patch 1.2.5f1](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/1794102528230870)
  - "Fixed an issue where buses and trams could get stuck in a permanent boarding state at busy stops, preventing departure and causing vehicle queues and despawning" — [Patch 1.5.7f1](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/1831432155564333)
  - "Fixed cars sometimes being moved to outside connections after being despawned due to unavailable parking" — [Patch 1.6.2f1](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/1843481262705048)
  - Coal power plants' trucks "would always despawn immediately" — [City Corner #7](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/1833334318579440)
  - "Fixed service vehicles sometimes despawn after completing tasks" — [Patch 1.1.0f1](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/5686430301733123169)

### Inferences

- The shipped answer to gridlock in both games is to delete agents. CS1 deletes the vehicle; CS2 deletes the trip and returns the citizen to their origin. That keeps the network from locking up permanently, at the cost of realism, and players who want realism turn it off (TM:PE). Real Time's "give up after N game hours and do something nearby" is a softer version that only works because its clock is slow.

### Gaps

- I could not read the vanilla CS1 despawn timer or the conditions in primary source.
- I found no statistical or aggregate traffic layer in either game. Both are fully agent-based, so neither is a precedent for our load model.

## 7. What players and developers said

### Takeaway

The main documented reactions are mods. Real Time (CS1) and Time2Work (CS2) both exist because the vanilla clock is too fast for trips and schedules to make sense. CO's own post-launch Q&A admits trip suppression and despawning were used to keep traffic manageable.

### Cited Findings

- Real Time's pitch about vanilla: "the 'days' flying by on the time bar are not so real". — [Real Time Workshop page](https://steamcommunity.com/sharedfiles/filedetails/?id=1420955187)
- Real Time is described as making the game "way more challenging", with a large CPU and GPU cost because "every citizen needs to be precisely simulated". — [README](https://github.com/dymanoid/RealTime/blob/master/README.md)
- CO explained that trip suppression was chosen "to keep traffic manageable because reducing private car ownership didn't help as city centers were filled with pedestrians". — [CO Word of the Week #13](https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/8033928544508006683)
- Time2Work says its longer day exists "to better align trip times with in-game travel times", and warns that changing it on existing saves shifts citizens' ages. — [Time2Work README](https://github.com/ruzbeh0/Time2Work/blob/HEAD/README.md); [Setting.cs](https://github.com/ruzbeh0/Time2Work/blob/HEAD/NightShift/Setting.cs)

### Inferences

- For our game: the shipped franchise's answer is a CS2-length day (~73 real minutes, about 7x ours), a calendar decoupled from the day (day = month), agent trips throttled as the city grows, and despawn-to-origin on deadlock. The community's answer for realism is an even longer day (×3.5 to ×8), departure times spread by distributions, and trips that give up after a few game hours. None of them shrink trips to fit a short day by speeding vehicles up.

### Gaps

- Reddit and Steam forum threads with player complaints ("commutes take days", "cims never arrive") could not be fetched with reliable search: DuckDuckGo and Bing returned nothing usable from this machine, and the Paradox forum was behind a bot challenge. Player sentiment beyond the mods' own descriptions is unverified.
- I found no GDC talk or developer interview on the time-scale choice for either game.

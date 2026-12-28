# Cities in Motion (2011) and Cities in Motion 2 (2013): time, travel, passengers and traffic

Source note: the official Paradox wiki (cim2.paradoxwikis.com) did not resolve, the Fandom wiki and the Paradox forum returned 403/bot pages, and archive.org lookups returned no snapshots or timed out. Search engines blocked curl. Most evidence below therefore comes from the official Steam Community discussion board for CiM2 (app 225420) and CiM1 (app 73010), plus the Steam store page and Wikipedia. Steam posts are **player reports, not developer statements**, unless marked otherwise. Several players measured the same thing independently, and their numbers agree, which is why I treat the clock/speed numbers as reasonably solid.

## 1. Day length and the calendar

### Takeaway

CiM1 had no day/night cycle. Time advanced as a calendar across 1920-2020. CiM2 added a 24-hour day/night cycle with weekdays. At 1x speed, CiM2's clock runs at about 2 real seconds per game minute: one game day lasts about 48 real minutes. One player reported 1 s per game minute (24 min/day). From version 1.2.1 (May 2013), a ruleset editor let players scale the clock as a percentage.

### Cited Findings

- CiM1 "completely lacks the day-night cycle, as well as any weather conditions" (GameSpot review by Brett Todd, as summarised on Wikipedia) — [Wikipedia: Cities in Motion](https://en.wikipedia.org/wiki/Cities_in_Motion)
- CiM1 sandbox lets the player pick a start year from 1920 to 2020, and loans are repaid monthly: time is a calendar of months and years — [Wikipedia: Cities in Motion](https://en.wikipedia.org/wiki/Cities_in_Motion)
- A CiM2-era player explains the difference: "CIM you progress through the years whereas CIM2 you progress through days with a day/night cycle" — [Steam: Increase game speed even faster?](https://steamcommunity.com/app/225420/discussions/0/864979883896870542/)
- CiM2 added "day/night cycles, rush hours and the ability to create timetables" in response to community feedback on CiM1 — [Wikipedia: Cities in Motion 2](https://en.wikipedia.org/wiki/Cities_in_Motion_2)
- Steam store key features: "Day and night cycle", "Manage the timetables", "Tackle rush hour by managing transportation timetables and meeting the needs of the citizens" — [Steam store: Cities in Motion 2](https://store.steampowered.com/app/225420/)
- Player measurement (Asakvs, Apr 2013): "Real time 2s = 1 minute in gameplay CIM2 … full day-night cycle takes about 48m (2m/h)". The same post proposes selectable rates from 1 s/min (24 min/day) to 10 s/min (240 min/day) — [Steam: Constructive feedback welcome! p.10](https://steamcommunity.com/app/225420/discussions/0/828935361029835435/?ctp=10)
- Conflicting player claim (Apr 2013): "Each minute in the game is a second in real life … a day in the game lasts 24 minutes in real life (there are speed options)" — [Steam: Constructive feedback welcome! p.4](https://steamcommunity.com/app/225420/discussions/0/828935361029835435/?ctp=4)
- Indirect check: a player setting the ruleset time speed to "3% or 4%" found "It is ALMOST 1 game minute ~= 1 real minute". That implies 100% ≈ 25-33 game minutes per real minute, i.e. roughly 45-58 real minutes per game day, which fits the 2 s/min figure — [Steam: Real life in-game-rules project](https://steamcommunity.com/app/225420/discussions/0/828938354930988186/)
- Patch 1.2.1 (May 2013) added a "Scenario editor" and a "Ruleset editor". Players immediately used it to change "the time ratio real game-gameplay" — [Steam: patch notes thread](https://steamcommunity.com/app/225420/discussions/0/828937979096980146/)
- CiM2 has weekdays. Players report Friday and Saturday evening rushes running longer, and a timetable has separate periods (Day, Morning Rush, Evening Rush, Night, Weekend) — [Steam: Day-night cycles, timetables, and vehicle speed](https://steamcommunity.com/app/225420/discussions/0/648814844170495367/); [Steam: timetable advice thread](https://steamcommunity.com/app/225420/discussions/0/864971287535565499/)
- Game speed has three levels (normal plus two faster); players say they mostly use "normal" and "very fast" — [Steam: Faster game](https://steamcommunity.com/app/225420/discussions/0/458607518209576714/)
- Economy is tied to the fast clock. Players complain that ticket prices must be adjusted "more than 10 times per game day". One player suggests "make an ingame day equal an ingame week's income and slow the speed down to where the rush hour mechanics work" — [Steam feedback p.24](https://steamcommunity.com/app/225420/discussions/0/828935361029835435/?ctp=24); [p.30](https://steamcommunity.com/app/225420/discussions/0/828935361029835435/?ctp=30)

### Inferences

- The calendar is not decoupled from the day/night cycle in CiM2. Days advance one at a time and the economy (fares, wages, income) runs per game day. CiM1 avoided the problem entirely by having no time of day.
- CiM2's day (~48 real min at 1x) is about 5x longer than our planned 10-minute day, and players still found it far too fast for the vehicle speeds.

### Gaps

- No developer statement on the exact clock rate was found (the Paradox forum and wiki were unreachable). The 24 vs 48 minute discrepancy is unresolved. It may be a 1x vs 2x speed confusion, or a patch change.
- The ruleset editor's default time value and allowed range were not verified (a cimexchange.com ruleset tutorial is referenced but was unreachable).

## 2. Vehicle and pedestrian speed relative to the clock

### Takeaway

CiM2 moves vehicles at roughly real-world speed on screen in real seconds, but the clock runs about 25-30x real time. In game-clock terms, buses average about 1-1.7 km/h: a 4 km route takes ~4 game hours and an 18 km round trip ~21 game hours. Changing the clock percentage in the ruleset does not change on-screen speed; it only changes how many game minutes a trip appears to take. This is the same mismatch our game measured.

### Cited Findings

- Player test, normal time: 4.1 km route with 9 stops, round time "3.50" (3 h 50 game min), "Average vehicle speed = 1.069kph". With ruleset time speed 5%: same route 15 game min, 16.4 km/h; with stops removed: 10 min, 24.6 km/h — [Steam: Real life in-game-rules project](https://steamcommunity.com/app/225420/discussions/0/828938354930988186/)
- Player test at 4% time: an 8 km tram line took 25-30 game minutes, matching a real 7.9 km tram (24 min scheduled, 28-30 actual): "Conclusion: it works well." Drawbacks: fares must be adjusted several times a day, and the minimum interval between vehicles is 5 minutes — [same thread](https://steamcommunity.com/app/225420/discussions/0/828938354930988186/)
- 17.9 km bus line: route info estimates 21 h 15 game min per round, so "if the bus leaves the depot at 10am it will be back next day at around 7:45am". Bus condition drops ~3% per game hour, so lines over ~25-28 km break down before returning to the depot — [Steam feedback p.10](https://steamcommunity.com/app/225420/discussions/0/828935361029835435/?ctp=10)
- "it take 8h for a bus to do a 10km without traffic; that 1,25km/h … It take more than a day to cross a city." A quoted review: "The average speed of a bus is 1.7km/h (in game hours) … some 9km lines will take 15 hours to finish" — [Steam: Will they ever fix time?](https://steamcommunity.com/app/225420/discussions/0/618458030669411360/)
- "vehicle speeds are very slow (according to the game time), often less than 1 km/h … a 12 km long [line] usually takes more than 12 hours to traverse." Buses dispatched at 6 AM for the morning rush reach the end of the line after 6 PM — [Steam: Day-night cycles, timetables, and vehicle speed](https://steamcommunity.com/app/225420/discussions/0/648814844170495367/)
- Walking is also slowed in game-time terms: "walking speed in the game has been adjusted so it is slower then the buses" — [Steam: Will they ever fix time?](https://steamcommunity.com/app/225420/discussions/0/618458030669411360/). People "walk for 2/3 hours around the block to your stops" — [Steam: Customer Activity in CM2](https://steamcommunity.com/app/225420/discussions/0/618453594756938547/)
- Players' route-length rules of thumb: "busses are meant for short trips - usually 2 or 3 blocks"; "I usually try to maintain the route within 3-5 hour long"; "if a route is 12 hours long then you may need to off set any day/night changes" — [Steam: Day-night cycles…](https://steamcommunity.com/app/225420/discussions/0/648814844170495367/); [Steam: Best timetable?](https://steamcommunity.com/app/225420/discussions/0/357287935540395342/)
- A defender's view: "Its scalled in order to work well. Youd be annoyed at this game is 12 in game hours equaled 12 real world hours" — [Steam: Will they ever fix time?](https://steamcommunity.com/app/225420/discussions/0/618458030669411360/)
- Another: "A-train (all versions) was much worse in that regard. Unless you want the game to run in real time there might be no real fix. Even a day taking 120 minutes won't really fix it." — [Steam: First Impression Review](https://steamcommunity.com/app/225420/discussions/0/828935319001088887/)
- CiM1 had the same complaint without a clock: "the silly notion that it somehow should take a rider seven hours to cross a city" — [Steam CiM1: GAME REVIEW thread](https://steamcommunity.com/app/73010/discussions/0/810920513872625059/)

### Inferences

- Converting the player measurements to real seconds: 3 h 50 game min at 2 s/game-min ≈ 460 real s for 4.1 km with 9 stops ≈ 32 km/h on screen. The 17.9 km round trip in 21 h 15 game min ≈ 2,550 real s ≈ 25 km/h on screen. The 5% ruleset run (15 game min ≈ 600 real s at 40 s/game-min) gives ≈ 25 km/h on screen too. So CiM2 vehicles move at believable real-time speed, and only the clock is compressed. **This is the same design as our plan, and it produced the same symptom: trips take game hours.**
- Map size (one player guesses ~3×3 km, unverified) is about the same as our 3 km city. A city crossing in CiM2 therefore took several game hours at default settings, matching our ~7 game-hour average trip.

### Gaps

- No developer explanation of why the clock and vehicle speed were scaled this way was found.
- Exact pedestrian speed in m/s was not found.

## 3. Schedules: do citizens follow the clock?

### Takeaway

Yes. CiM2 citizens ("Cims") are individual agents with a fixed home and workplace and a daily and weekly routine (work, shopping, leisure). They _leave_ at clock-appropriate times, but trips take game hours, so they _arrive_ hours late. The result: the morning rush is weak and smeared out, and the evening peak runs to midnight or later. No mechanism shortens or skips trips that do not fit the time available; trips simply run late.

### Cited Findings

- Cims "will do everyday tasks based on a schedule … they have a STABLE work place, and a STABLE house". Most Cims have cars, park near their destination and walk the rest. Weekdays Monday-Sunday affect behaviour: "a huge rush hour Monday morning and Friday evening", more leisure on weekends (enthusiastic launch-week player post, not verified by the developer) — [Steam feedback p.4](https://steamcommunity.com/app/225420/discussions/0/828935361029835435/?ctp=4)
- "people leave their homes at correct times (~8am) but as th game warps times they dont get to the stops until 10/11am" — reply to "My Morning Rush hour start at 11 am and the Evening one at 20:30!" — [Steam: Rush Hours!](https://steamcommunity.com/app/225420/discussions/0/412448158158522214/)
- "people aim to be at their place of work for 9am and leave there place of work at 5pm. As such because of the speed of walking in the game it can mean that they walk for 2/3 hours around the block to your stops" — [Steam: Customer Activity in CM2](https://steamcommunity.com/app/225420/discussions/0/618453594756938547/)
- Same thread, after monitoring a hub for a full game day: "The Morning Rush never happens … the Evening Rush starts at around 6pm and continues unabated until about 1am the next morning". The station still had 38 waiting at 1:30 am — [Steam: Customer Activity in CM2](https://steamcommunity.com/app/225420/discussions/0/618453594756938547/)
- "There will be a mini-morning rush, but the morning commute is much more spread out over time than in real life … I think part of the issue is that the clock runs faster than in real life so that people don't have quite enough time to get home, then go to a leisure place, then make it back by 11PM." Streets "remain pretty much deserted until around 10am"; passenger levels are higher towards midnight than during rush hour — [Steam: Capacity v Frequency](https://steamcommunity.com/app/225420/discussions/0/618453594749720726/)
- "there are no morning rush hours to speak of, but the evening ones start roughly at 5 PM and end at 11 PM - 12 AM … It starts making at least some sense if you slow it in the ruleset editor by a factor of 4 or so" — [Steam: Day-night cycles…](https://steamcommunity.com/app/225420/discussions/0/648814844170495367/)
- "Only bug I can see is the morning rush which isn't much of a rush at all … this game simulates a friday night very well … people filling up your lines up til 6am on Saturday" — [Steam: refund thread](https://steamcommunity.com/app/225420/discussions/0/828935673037331854/)
- "more people go to shopping center or use leasure facilities on midnight than they do in afternoon" — [Steam: 3 non senses from this game](https://steamcommunity.com/app/225420/discussions/0/558752450586665560/)
- Timetable periods are per depot departure, so players must shift them by route length: "if you have a 4 hour long route then you need to make the rush hour eairlier as the times placed on the timetable are the times buses leave the depot" — [Steam: Customer Activity in CM2](https://steamcommunity.com/app/225420/discussions/0/618453594756938547/)
- Route choice ignores timetables: passengers wait at 12:00 for a night bus departing at 23:00, because "pathfinding dosn't take into acount to what times lines go" — [Steam: night buses](https://steamcommunity.com/app/225420/discussions/0/364040166672733630/)

### Inferences

- CiM2 is the cautionary case for our design. Clock-driven departure times combined with real-time travel speeds produced late, smeared peaks and night-time crowds. Players widely read this as broken, and the developer never fixed it. Slowing the clock by ~4-10x was the community workaround.
- Departure-time-based schedules without accounting for travel time are the failure mode. A design that schedules arrival times (leave = target arrival − expected trip time), or that compresses travel in game-time, would avoid it.

### Gaps

- Number of trips per Cim per day and the exact activity schedule (work hours, leisure probabilities) were not found in any primary source.

## 4. Rush hours: visible, and how produced

### Takeaway

Rush hours exist as an emergent product of agent schedules (not a scripted demand curve). The timetable UI has default "Morning Rush" and "Evening Rush" periods (default evening start 17:00/17:30, service ending 22:00). In practice the morning peak is weak and late, and the evening peak is broad and runs into the night.

### Cited Findings

- Default timetable: evening rush "Defaulted to 17:00/17:30"; "CM2 schedules stop running by default at 10pm" — [Steam: Customer Activity in CM2](https://steamcommunity.com/app/225420/discussions/0/618453594756938547/); [Steam: Capacity v Frequency](https://steamcommunity.com/app/225420/discussions/0/618453594749720726/)
- Rush-hour buses default to large vehicles and night buses to small: "by default rush hour buss (morning and evening) are large pref by default and the night buss is small pref by defaut … at 8am you want your large bus to be near homes and at 6pm to be near bussiness" — [Steam: timetable advice](https://steamcommunity.com/app/225420/discussions/0/864971287535565499/)
- With a 250% City Population modifier, "you will only experience severe traffic during morning/evening rush hours" — [Steam: How Do i Get More Cars](https://steamcommunity.com/app/225420/discussions/0/626329820887480203/)
- See section 3 for the observed timing of peaks.

### Inferences

- Peaks come from many agents sharing similar departure times. That works only if trip duration is short relative to the peak window; in CiM2 it was not.

### Gaps

- No developer description of how demand is generated over the day.

## 5. Agents vs displayed population; caps

### Takeaway

CiM2 simulates individual agents with homes and jobs, but far fewer agents walk the streets than the displayed population. A player reports that a 200,000-population city does not show 200,000 agents. A ruleset "City Population modifier" multiplies residents/employees per building, at CPU/RAM cost.

### Cited Findings

- "you will not see 200,000 agents on the streets with a population of 200,000. If they did that, even the highest end computers would melt"; the asker said the city looked "popuated by about 80 people" — [Steam: Game is a lot of fun, but…](https://steamcommunity.com/app/225420/discussions/0/558749824872458627/)
- Ruleset knobs: "Private Car Ownership" (relative %, 100% = normal) and "City Population modifier", "a multiplier for number of residents/employees in all buildings. This will create extra load on your CPU/RAM" — [Steam: How Do i Get More Cars](https://steamcommunity.com/app/225420/discussions/0/626329820887480203/)
- Large maps at a 500% parameter "still crashes after 10-15min", while maps at ≤100% with population "roughly under 200,000" run — [Steam search snippet, thread 3815166629933384280](https://steamcommunity.com/app/225420/discussions/0/3815166629933384280/) (snippet only, not read in full)
- Developers (as relayed by a player) said per-stop re-pathfinding was chosen because "there are a lot of agents in the game" and pathfinding cost grows quickly with complexity — [Steam: overlapping lines bug](https://steamcommunity.com/app/225420/discussions/0/558747287557623821/) (second-hand; original developer post not found)

### Inferences

- Displayed population appears to be a statistic, with a smaller simulated or visible agent set. The ratio is unknown.

### Gaps

- No verified agent-to-population ratio or hard cap on citizens or vehicles was found. The Paradox forum and wiki, the likely sources, were unreachable.

## 6. Passenger patience and giving up

### Takeaway

Passengers become unhappy whenever they wait, and leave the stop if the next vehicle takes too long. Patience is measured in game time, so slowing the clock (ruleset time 5-10%) makes waits look longer to Cims and empties stations. A passenger who cannot board a full vehicle walks the rest of the way.

### Cited Findings

- "people will be unhappy anytime they wait, even if you are on time, but that won't prevent them from using your services … Only pay attention if people start leaving the stops, which they will do if the next bus/tram takes too long to arrive" — [Steam: Capacity v Frequency](https://steamcommunity.com/app/225420/discussions/0/618453594749720726/)
- With the time scale at 10% and a bus every 30 minutes, "passengers won't be willing to wait … after a couple of days all the bus stations are nearly empty". At a 10-minute frequency, too, "nearly no passengers waiting". Another player: realism at 5-10% requires "5-10 minutes intervals to satisfy all passengers, even at night" — [Steam feedback p.17](https://steamcommunity.com/app/225420/discussions/0/828935361029835435/?ctp=17)
- "When a passenger misses a ride when the transport is full, he stomps off and walks all the way to his destination, passing all other transport possibilities" — [Steam feedback p.24](https://steamcommunity.com/app/225420/discussions/0/828935361029835435/?ctp=24)
- "Cims check the scheduled arrival before getting into the tram and get unhappy even if the actual waiting time is less then 5 ingame minutes"; "you will never have satisfied customers in trams if you have 4.5+ km line. Because the trams are always late … due to time compression not scaling properly to the vehicles in game" — [Steam: refund thread](https://steamcommunity.com/app/225420/discussions/0/828935673037331854/)
- If a timetable period is left blank, "people still stand in the stop waiting long hours" — [Steam feedback p.14](https://steamcommunity.com/app/225420/discussions/0/828935361029835435/?ctp=14)
- Players asked to "decrease the citizens' willingness to walk over a long distance … walking for several kilometers" — [Steam feedback p.29](https://steamcommunity.com/app/225420/discussions/0/828935361029835435/?ctp=29)
- Passengers re-path at every stop using average waiting time and keep switching between overlapping lines — [Steam: overlapping lines bug](https://steamcommunity.com/app/225420/discussions/0/558747287557623821/)

### Inferences

- Because patience is in game minutes while vehicles move in real seconds, CiM2's tuning only balances at the default clock rate. The single "time %" knob breaks either realism or patience. Any game that lets clock rate vary needs patience thresholds expressed in the same units as travel time.

### Gaps

- No numeric patience threshold (minutes before leaving a stop) was found.

## 7. Traffic model and gridlock

### Takeaway

Private cars in CiM2 are agent vehicles on the road network: Cims drive, park on the street and walk. Congestion is physical. In heavy traffic, vehicles stop mid-road and jams spread, and players report system-wide collapse. Cars whose route was cut get deleted quickly, but there is no general despawn for jammed traffic (not verified). Early game has a "grace period" with little private car traffic.

### Cited Findings

- "The cars will actually park on the street … you can see the Cim GOING IN AND OUT … Most Cims have cars" — [Steam feedback p.4](https://steamcommunity.com/app/225420/discussions/0/828935361029835435/?ctp=4)
- "Sometimes cars stop if their route was interrupted because of the player deleting/rebuilding roads. These get deleted pretty quickly." The fix for congestion is fewer cars via ruleset, or segregated transit (metro, trams in medians, bus lanes) so that "more people will chose public transport and the congestion will slowly clear up" — [Steam: Traffic Jam](https://steamcommunity.com/app/225420/discussions/0/3118160027742215334/)
- "In the beginning of the game there is something like a grace period when private car traffic isn't there"; a poor tram terminus "can lead to a spectacular tram/trolley gridlock, with most of your fleet getting sucked into it, and that leads to the system-wide collapse" — [Steam: is it even possible to lose?](https://steamcommunity.com/app/225420/discussions/0/558751812706754365/)
- "Traffic will all the time stop in the middle of the road for seeming no reason and create a massive blockage … It only happens when traffic becomes super heavy"; replies blame intersections and pedestrians crowding buses — [Steam: Why is traffic so BROKEN?](https://steamcommunity.com/app/225420/discussions/0/35219681575894287/)
- Vehicles freezing in place, traffic piling up, depots running dry, "passengers get unhappy with waiting half a day" — still reported in 2023 — [Steam: That very bug](https://steamcommunity.com/app/225420/discussions/0/5330625727566288942/)
- "Cars tend to appear when your buses/trams etc cause jams, I guess cars are always around but not visable on low density roads" (player speculation) — [Steam: How Do i Get More Cars](https://steamcommunity.com/app/225420/discussions/0/626329820887480203/)
- Emergency vehicles "with their horn on … disrupt traffic", and a player-linked GameStar review notes people going to work "by firetruck or police car" — [Steam feedback search snippet](https://steamcommunity.com/app/225420/discussions/search/?q=private+cars+traffic); [Steam feedback p.12](https://steamcommunity.com/app/225420/discussions/0/828935361029835435/?ctp=12)
- CiM1: players edited game files "to increase the speed at which cars restarted their march to try and decrease the traffic mess", and a "Realism Mod 5.5" existed — [Steam CiM1 snippet, thread 351660338683365563](https://steamcommunity.com/app/73010/discussions/0/351660338683365563/)

### Inferences

- CiM2 is fully agent-based for traffic, with no statistical load model. Its well-known failure mode is local deadlock that cascades, which our load-model approach avoids by design.

### Gaps

- Whether jammed private cars are ever despawned or teleported (beyond route-interrupted cars) is unverified.
- No developer documentation of the traffic model was found.

## 8. What players and developers said

### Takeaway

The time-scale mismatch was the most persistent CiM2 complaint from launch (April 2013) through at least 2016. Colossal Order's only response found was the ruleset editor in patch 1.2.1 (May 2013), which let players slow the clock. Players found that this fixed realism and rush-hour timing but broke patience, fares and the economy. No developer post explaining the design was reachable.

### Cited Findings

- Launch-week: "still haven't figured out the time-space continuum - it's really messed up, vehicles are so slow" — [Steam: First Impression Review](https://steamcommunity.com/app/225420/discussions/0/828935319001088887/)
- 2015: "Will they ever fix time?" — [Steam](https://steamcommunity.com/app/225420/discussions/0/618458030669411360/); 2013: "The day cycle is screwed, to be frank" — [Steam](https://steamcommunity.com/app/225420/discussions/0/648814844170495367/)
- Ruleset editor welcomed: "Finally they hear us … Now you can tweak the time ratio" — [Steam: patch 1.2.1 thread](https://steamcommunity.com/app/225420/discussions/0/828937979096980146/)
- Workshop campaign maps ship rulesets that "slow down time to balance game play" — [Steam: Will they ever fix time?](https://steamcommunity.com/app/225420/discussions/0/618458030669411360/)
- Players also changed vehicle capacity: "I set the time to 10%, and the capacity of the vehicles to 200-300%" — [Steam search snippet of thread 648814844170495367](https://steamcommunity.com/app/225420/discussions/0/648814844170495367/)
- Store reviews: "Mixed", 61% positive of 1,185 — [Steam store](https://store.steampowered.com/app/225420/)

### Inferences

- CiM2 shows that real-time vehicle speeds combined with a fast clock and clock-tied schedules produce exactly the problem our game measured. Shipping it as-is drew years of complaints. Slowing the clock 4-10x is what players converged on, at the cost of everything else tuned per game day.

### Gaps

- Developer diaries and Paradox forum developer posts (the main primary sources) could not be fetched: Cloudflare and bot blocks, and no archive.org snapshots were returned. A follow-up with a real browser should check the CiM2 dev diaries on forum.paradoxplaza.com for the intended clock rate and demand model.

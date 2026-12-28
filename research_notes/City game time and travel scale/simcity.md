# SimCity series (SimCity 4, SimCity Societies, SimCity 2013/GlassBox): game time, travel scale, agents and traffic

Research method note: web search engines (DuckDuckGo, Bing) refused automated queries, and simcity.fandom.com, Eurogamer, RPS and wiki.sc4devotion.com sit behind Cloudflare/Varnish blocks. I read primary sources directly or through the Wayback Machine (`web.archive.org/.../id_/` raw snapshots): Andrew Willmott's GDC 2012 "Inside GlassBox" slides (PDF), the official simcity.com dev blog (2012-2013), Rock Paper Shotgun and Eurogamer articles from March 2013, and Wikipedia. **I could not reach any primary source on SimCity 4's commute model internals (commute-time limits, traffic simulator exemplar values).** The SC4 sections are thin for that reason. Treat SC4 numbers that circulate in the community as unverified.

Abbreviations: SC4 = SimCity 4 (2003) + Rush Hour expansion; SC13 = SimCity (2013).

## 1. How long is a game day, and is the calendar separate from the day/night cycle?

### Takeaway

SC4 introduced a day/night cycle that is purely cosmetic and has no effect on the simulation. SC13 runs a real daily clock (morning commute, evening return), and its scripts schedule things in fractions of a "Day". I could not find an official figure for how many real minutes an SC13 day lasts at each speed.

### Cited Findings

- SC4 "introduces night and day cycles ... for the first time in the SimCity series"; "a simulated city can now be seen at nighttime as well as during daytime. **The time of the day does not affect the gameplay.**" — [Wikipedia: SimCity 4](https://en.wikipedia.org/wiki/SimCity_4)
- SimCity Societies (Tilted Mill, 2007) also had a day and night cycle (an image caption shows "the day and night cycle in the game"). I found nothing on whether it changes gameplay. — [Wikipedia: SimCity Societies](https://en.wikipedia.org/wiki/SimCity_Societies)
- In GlassBox, rules can fire on a per-tick rate (`rate 10` = "Run every 10 ticks") or on the game clock: the example zone rule uses `timeTrigger Day 0.5` with the comment "Try to create three houses a day". The engine therefore has a first-class "Day" unit that runs alongside its simulation ticks. — [Willmott, "Inside GlassBox", GDC 2012 slides (PDF)](https://drive.google.com/a/andrewwillmott.com/open?id=1ZFDjvndYZCJsRujC2tmjCOG12JUrxAY3) (linked from [andrewwillmott.com/talks/inside-glassbox](http://www.andrewwillmott.com/talks/inside-glassbox))
- SC13 Sims follow a daily clock: "In the morning they head to the nearest available job ... In the evening they head to the nearest available home." (Lead designer Stone Librande, Maxis blog, quoted) — [Eurogamer, 15 Mar 2013](https://web.archive.org/web/20160303225346/http://www.eurogamer.net/articles/2013-03-15-maxis-promises-it-will-fix-simcitys-silly-sims-and-traffic)
- The SC13 transit panel reports daily statistics, e.g. "How many have been dropped off that day". So the day is also the reporting period. — [Guillaume Pierre, "Owning the Streets of SimCity", simcity.com blog, 18 Sep 2012](https://web.archive.org/web/2013/http://www.simcity.com/en_US/blog/article/Owning-the-Streets-of-SimCity)
- SC13 has speed settings including "Cheetah mode" (named in passing by RPS). — [RPS, 11 Mar 2013](https://web.archive.org/web/2013/http://www.rockpapershotgun.com/2013/03/11/simcity-is-inherently-broken-lets-not-let-this-go/)

### Inferences

- In SC4 the clock is decoration over a statistical model. In SC13 the clock drives agent behaviour. Both shipped, which shows the clock does not have to drive behaviour for the game to work.
- SC13's daily-stat reporting ("dropped off that day") suggests the day is the unit Maxis balanced around. Combined with commuting agents (section 3), a commute must fit well inside a day, or the morning-to-evening wave would not close.

### Gaps

- Real-time length of an SC13 day at turtle/llama/cheetah speed: no official or verifiable figure found. Community estimates exist but I could not reach them (fandom and Reddit were blocked).
- Whether the SC13 calendar (date/year counter) advances in step with the day/night cycle: not verified.
- SC4's real-time day length (cosmetic cycle) and how calendar months relate to it: not verified.

## 2. How fast do vehicles and pedestrians move relative to the clock? How long does a commute take?

### Takeaway

I found no published speed or commute-duration figures for either game. What is documented: SC13 vehicles are real agents driving on spline paths, and their sound and animation scale with game speed. SC4's traffic is statistical, and the cars on screen are a visualisation that fades in and out.

### Cited Findings

- SC4: Maxis's own GDC retrospective names "Cars fading in and out in SimCity" as an example of "gaps between visualisation and behaviour" in statistical sims. It also names "SimCity 4 traffic system" as an example of a model that "makes it hard for player to understand what's going on". — [Willmott GDC 2012 slides](https://drive.google.com/a/andrewwillmott.com/open?id=1ZFDjvndYZCJsRujC2tmjCOG12JUrxAY3)
- SC13: "When a car leaves an intersection, the simulator plays a sound of a car pulling away. The sound also changes based on the speed of the game. As cars go faster, the audio is matched to what the player sees" — i.e. raising game speed makes the cars on screen move faster. — [Wikipedia: SimCity (2013)](<https://en.wikipedia.org/wiki/SimCity_(2013_video_game)>)
- SC13 walking is short-range by design: "people will only walk so far to take public transportation", and a green bar on the sidewalk shows the walking radius of each stop. — [Pierre, "Owning the Streets"](https://web.archive.org/web/2013/http://www.simcity.com/en_US/blog/article/Owning-the-Streets-of-SimCity)
- SC13 cities are small: RPS calls them "stupidly tiny cities", and city plot size was a common complaint. — [RPS, 11 Mar 2013](https://web.archive.org/web/2013/http://www.rockpapershotgun.com/2013/03/11/simcity-is-inherently-broken-lets-not-let-this-go/)
- Trips between SC13 cities in a region are not driven across a shared map. Workers "will commute to the neighboring city" by car, bus, train or ferry, and services are shared "asynchronous[ly], so one fire engine can service both cities". — [Kip Katsarelis, "Massive Multi-City Scale", simcity.com blog, 8 Jan 2013](https://web.archive.org/web/2014/http://www.simcity.com/en_US/blog/article/massive-multi-city-scale)

### Inferences

- Small city plots keep SC13 trips short relative to its day. Inter-city commutes are handed off as abstract "packages" between boxes rather than driven end to end (see the GlassBox slide "Boxes communicate by sending packages ... Online form of agents"). This is one way to stop long trips from blowing the daily schedule: cap the distance an agent physically drives, and abstract anything longer.
- In SC13, faster game speed means faster cars (audio matches visuals). Vehicle speed is therefore tied to the game clock, not to real time. Travel time in game hours stays constant across speed settings, which is the opposite of "real-time speeds".

### Gaps

- Vehicle speeds in SC13 (in game units per game hour) and typical commute duration in game hours: not found.
- SC4 commute-time limit: the community commonly says SC4 Sims give up on trips beyond a maximum commute time, and that the NAM / traffic-simulator mods change it. I could not reach any primary source (sc4devotion wiki, Simtropolis, NAM docs), so this is **unverified**.

## 3. Do citizens follow clock-tied schedules? What about trips longer than the time available?

### Takeaway

SC13 Sims leave home in the morning and leave work in the evening. But they are not persistent people. Each trip goes to the _nearest available_ job (morning) or home (evening), found by flowing down a shared distance field. They lose their identity when they enter a building. SC4's trip generation is statistical. Its clock is cosmetic.

### Cited Findings

- "In SimCity, Sims do not live realistic persistent lives. In the morning they head to the nearest available job, whatever it may be. In the evening they head to the nearest available home. In this way, a Sim may start the day working in a building different to the one he worked in the day before, and end the day in a new home with a new family." (Stone Librande, lead designer) — [Eurogamer, 15 Mar 2013](https://web.archive.org/web/20160303225346/http://www.eurogamer.net/articles/2013-03-15-maxis-promises-it-will-fix-simcitys-silly-sims-and-traffic)
- Librande's description of GlassBox: "'Agents' are created to carry data to various 'Sinks' around the city. In SimCity, you can think of the 'Agents' as Sims and vehicles. The 'Sinks' are the buildings that receive money, happiness and other resources from these Agents." — [Eurogamer, 15 Mar 2013](https://web.archive.org/web/20160303225346/http://www.eurogamer.net/articles/2013-03-15-maxis-promises-it-will-fix-simcitys-silly-sims-and-traffic)
- GlassBox mechanics (GDC 2012): agents "carry resources from one unit to another", "do not run rules (10,000s of agents)", are "created by unit rules", and each is "given a destination: Home, Work, Fire, Sickness". Buildings have "sinks advertising the corresponding destinations". Example rule: `unitRule goToWork  options -sendTo Work -via Car -using Road  local People in 2  agent People out 2`, with options such as `-switchTo Home 10` and `-repeatAfter 10`. — [Willmott GDC 2012 slides](https://drive.google.com/a/andrewwillmott.com/open?id=1ZFDjvndYZCJsRujC2tmjCOG12JUrxAY3)
- Routing is a shared field, not per-agent paths: "Virtual Distance Field — D*-Lite based algorithm — wavefront updates — Calculates cost-to-nearest-sink at vertices — Steer towards vertex with least cost — **No per-agent routing info**", with distance "modified by sink strength (advertises a capacity)" and "congestion and speed limit". — [Willmott GDC 2012 slides](https://drive.google.com/a/andrewwillmott.com/open?id=1ZFDjvndYZCJsRujC2tmjCOG12JUrxAY3)
- Players' description of the result: Sims behave "like a collection of marbles rolling down a board covered in holes. As they reach a job, whichever job, ignoring their previous day's job, they take it, until all the jobs are taken"; after work "they, just as with work, move into the nearest available house". Once inside a building "the game stops following them". — [RPS, 13 Mar 2013](https://web.archive.org/web/2013/http://www.rockpapershotgun.com/2013/03/13/simcitys-sims-dont-seem-that-smart-after-all/)
- RPS edit on the same article: "it was previously known that Sims would lose their identity when they went into buildings. The nuance here ... is that they go to the first empty building they encounter, in a way that leads to businesses arbitrary distances from housing suffering". — [RPS, 13 Mar 2013](https://web.archive.org/web/2013/http://www.rockpapershotgun.com/2013/03/13/simcitys-sims-dont-seem-that-smart-after-all/)
- Before Update 7, a vehicle heading to a job that another car filled first would "u-turn and travel back along the street ... to get to the other job". From Update 7, vehicles "claim a spot in a unit far in advance of arriving", so the routing map excludes fully claimed units. — [Alexander Harkness, "SimCity Traffic Tuning", simcity.com blog, 6 Aug 2013](https://web.archive.org/web/2014/http://www.simcity.com/en_US/blog/article/simcity-traffic-tuning)
- Transit trips chain through stops: "Each stop is responsible for figuring out what kind of destination exists near it, be it a work place, a home, or even another stop", so a Sim may go shuttle → streetcar → train. — [Pierre, "Owning the Streets"](https://web.archive.org/web/2013/http://www.simcity.com/en_US/blog/article/Owning-the-Streets-of-SimCity)
- SC4 Sims as tracked individuals exist only in "MySim mode" (a handful of player-chosen characters). — [Wikipedia: SimCity 4](https://en.wikipedia.org/wiki/SimCity_4)

### Inferences

- SC13 solves the "trip longer than time available" problem by never tying a trip to a particular origin or destination. Each departure picks the _nearest_ free sink, so trips are as short as the city allows. Nobody is ever "late" because nobody has an appointment. The cost was believability, and it caused the biggest single controversy about the engine.
- The `-repeatAfter` / `-switchTo Home` rule options suggest that agents which fail to find a destination are retried or redirected after a timeout. That is a soft give-up mechanism. (Inferred from slide syntax; the slides do not explain the exact meaning.)
- Lesson for a transit game: if trips must have fixed endpoints (to make transit routing meaningful), then the day must be long enough relative to travel time, or trips must be generated continuously and not by a strict clock. SC13 picked "short nearest-sink trips" over persistence.

### Gaps

- No source found giving SC13 departure-time distribution (e.g. "Sims leave between 6 and 9 am"). I also found no source on what happens to an SC13 commuter who has not arrived when evening comes.

## 4. Are rush hours / peaks visible, and how are they produced?

### Takeaway

In SC13, rush hour emerges from many agents leaving home at the same morning trigger and leaving work at the same evening trigger. Traffic jams are produced by the agents themselves, not drawn from statistics. Maxis marketed this ("What You See Is What You Sim"). In SC4, the expansion that improved traffic was named _Rush Hour_, but the clock does not affect gameplay, so SC4 has no simulated time-of-day peak.

### Cited Findings

- "Rather than visualise game statistics, show actual game state — Show cars instead of traffic density — Actual people in house rather than expected ... What You See Is What You Sim." — [Willmott GDC 2012 slides](https://drive.google.com/a/andrewwillmott.com/open?id=1ZFDjvndYZCJsRujC2tmjCOG12JUrxAY3)
- "Rather than simply displaying a traffic jam animation to represent a simulated traffic flow problem, traffic jams are instead produced dynamically by masses of Sim agents that simulate travel to and from work." — [Wikipedia: SimCity (2013)](<https://en.wikipedia.org/wiki/SimCity_(2013_video_game)>)
- Maxis on what traffic costs in SC13: "When left unchecked, cars will quickly take over city streets, resulting in massive traffic jams and the economic loop coming to a stop. Your Sims won't be able to get to work on time, robbers will get away as police cars get stuck, and trash will mount". — [Pierre, "Owning the Streets"](https://web.archive.org/web/2013/http://www.simcity.com/en_US/blog/article/Owning-the-Streets-of-SimCity)
- SC4: day/night "does not affect the gameplay". — [Wikipedia: SimCity 4](https://en.wikipedia.org/wiki/SimCity_4). _Rush Hour_ expansion added avenues, elevated rail, "the ability to ... trace traffic flow" (route query), and U-Drive-It missions. — [Wikipedia: SimCity 4](https://en.wikipedia.org/wiki/SimCity_4); [Wikipedia: SimCity 4: Rush Hour](https://en.wikipedia.org/wiki/SimCity_4:_Rush_Hour)

### Inferences

- An SC13-style synchronised morning trigger with all agents moving at once is exactly the setup that produces the "compressed morning peak → gridlock" the neon-transit plan measured. SC13 lived with it because its trips are short (nearest sink, small maps), so the wave clears quickly.

### Gaps

- I found no numbers on SC13 peak size or duration (e.g. % of commuters in peak hour), and no developer discussion of spreading departure times.

## 5. How many agents are simulated vs the displayed population?

### Takeaway

SC13's displayed population is far larger than its agent count. Agents were described as "10,000s" in the GDC talk, while the marketing claimed tracking of "up to 100,000 individual Sims". The client code had a function named `GetFudgedPopulation`. Players found that residential-only cities could show very large populations. Maxis never published the exact multiplier, as far as I could find.

### Cited Findings

- GlassBox agents "do not run rules (**10,000s of agents**)". — [Willmott GDC 2012 slides](https://drive.google.com/a/andrewwillmott.com/open?id=1ZFDjvndYZCJsRujC2tmjCOG12JUrxAY3)
- Lucy Bradshaw (Maxis GM), SimCity blog, 20 Dec 2012: GlassBox runs "the overall simulation that can track data for **up to 100,000 individual Sims inside each city**." (quoted) — [RPS, 16 Mar 2013](https://web.archive.org/web/2013/http://www.rockpapershotgun.com/2013/03/16/simcity-bosss-straight-answers-seem-pretty-wiggly/)
- "It's since been revealed that population numbers are nonsense, even down to leaked Javascript code featuring '**simcity.GetFudgedPopulation**' as a function. We've learned that city size limits are arbitrary". — [RPS, 16 Mar 2013](https://web.archive.org/web/2013/http://www.rockpapershotgun.com/2013/03/16/simcity-bosss-straight-answers-seem-pretty-wiggly/)
- Community claim (RPS reader comment, citing EA forum threads and a YouTube video): you can "just make residential ... insta 200k city. No jobs needed, no places to shop needed", labelled "Shadow/fake Population". — [RPS comments, 13 Mar 2013](https://web.archive.org/web/2013/http://www.rockpapershotgun.com/2013/03/13/simcitys-sims-dont-seem-that-smart-after-all/) (the linked forum.ea.com threads are dead; **community lore, not verified**)
- Community claim (RPS reader with "~50 hrs"): "Only 10% of your workforce will actually WORK. 90% are retirees supposably." — [RPS comments, 11 Mar 2013](https://web.archive.org/web/2013/http://www.rockpapershotgun.com/2013/03/11/simcity-is-inherently-broken-lets-not-let-this-go/) (**unverified player claim**)
- The engine also uses agents for non-people flows: "the game uses roads as the means of transport for everything, from cars to water to power to sewage", so agent budgets are shared with utilities. — [RPS, 13 Mar 2013](https://web.archive.org/web/2013/http://www.rockpapershotgun.com/2013/03/13/simcitys-sims-dont-seem-that-smart-after-all/); consistent with the slides: "Agents ... represent objects like water, power, and workers" — [Wikipedia: SimCity (2013)](<https://en.wikipedia.org/wiki/SimCity_(2013_video_game)>)
- SC4 tracks no individual citizens apart from the MySim characters. Population is statistical. — [Wikipedia: SimCity 4](https://en.wikipedia.org/wiki/SimCity_4)

### Inferences

- If agents number in the "10,000s" and cities displayed populations in the hundreds of thousands, each moving agent stood for several displayed residents. The exact ratio is unverified. Only a fraction of the displayed population ever appears as moving agents, and the display was "fudged" upward.
- The hard lesson from SC13 is not that scaling is wrong (every city game does it). It is that Maxis _marketed_ per-individual simulation ("100,000 individual Sims", "What You See Is What You Sim") while scaling quietly. The mismatch, once dug out of the code, became a scandal.

### Gaps

- The exact SC13 population-to-agent ratio (per building density/wealth) and the formula inside `GetFudgedPopulation`: not verified. Modder threads (EA forums, Simtropolis, Reddit) were unreachable or dead.
- Hard caps on SC13 agents or vehicles: not found.
- Whether Maxis ever officially explained the population display: not found.

## 6. Traffic model: agent-based or statistical? What happens in gridlock?

### Takeaway

SC4 used a statistical traffic model (praised by an urban planner, but Maxis later called it opaque, with cars only visualised). SC13 is agent-based: every car is an agent following a shared distance field to the nearest sink. At launch, vehicles took the shortest route regardless of congestion, which caused jams. Patches added congestion weighting at 25/50/75% capacity, priority for service vehicles, per-segment and per-side routing costs (Update 3), and destination claiming (Update 7). I found no evidence of SC13 despawning stuck cars.

### Cited Findings

- SC4: "Urban planner Jeff Speck said that SimCity 4's traffic model is 'more advanced than what most traffic engineers use in real life'." — [Wikipedia: SimCity 4](https://en.wikipedia.org/wiki/SimCity_4)
- Maxis on its own earlier games: "primarily statistical — Heavily random-number based — Players good at rationalising random or even buggy behaviour as smart AI — Good approach with limited CPU resources — But, makes it hard for player to understand what's going on with their sim (SimCity 4 traffic system) — Leads to gaps between visualisation and behaviour (Cars fading in and out in SimCity)". — [Willmott GDC 2012 slides](https://drive.google.com/a/andrewwillmott.com/open?id=1ZFDjvndYZCJsRujC2tmjCOG12JUrxAY3)
- SC13 at launch: "Vehicles will always attempt to take the shortest route to a destination, irrespective of better alternatives that would result in a quicker journey. This results in heavy traffic jams." Also "multiple fire trucks will attempt to make their way to [a fire], ignoring other fires". — [Eurogamer, 15 Mar 2013](https://web.archive.org/web/20160303225346/http://www.eurogamer.net/articles/2013-03-15-maxis-promises-it-will-fix-simcitys-silly-sims-and-traffic)
- Librande's fix: "our roads will have a weighting system based on 25 per cent, 50 per cent and 75 per cent capacity. As a road hits those marks it will become less and less appealing for other cars". — [Eurogamer, 15 Mar 2013](https://web.archive.org/web/20160303225346/http://www.eurogamer.net/articles/2013-03-15-maxis-promises-it-will-fix-simcitys-silly-sims-and-traffic)
- Guillaume Pierre (lead gameplay scripter), 16 Mar 2013: the 25/50/75% congestion avoidance "was in the game at release, it was tuned a little too low". Emergency and service vehicles "will now have priority when they leave their garages, so traffic in front of their building will stop to let them on the street". — [simcity.com blog, "SimCity Traffic Update"](https://web.archive.org/web/2014/http://www.simcity.com/en_US/blog/article/simcity-traffic-update)
- Harkness (Aug 2013): the old routing could not "take into account correctly the congestion on the roads without some influence in how the roads were created". Update 3 moved routing values from segment endpoints to "values associated with the segment itself and have a value for each side of the path", so a congested segment can be made "more expensive". Update 7 added advance claiming of destination spots to stop vehicles flocking to one destination and then "chang[ing] their minds". — [simcity.com blog, "SimCity Traffic Tuning"](https://web.archive.org/web/2014/http://www.simcity.com/en_US/blog/article/simcity-traffic-tuning)
- Players showed traffic "opts for poorer, smaller roads that are more direct, no matter the congestion, despite major large roads being immediately adjacent", and a single dead-end house nearer to commercial attracted diverted cars. — [RPS, 13 Mar 2013](https://web.archive.org/web/2013/http://www.rockpapershotgun.com/2013/03/13/simcitys-sims-dont-seem-that-smart-after-all/)
- Patch 7.0 (22 Aug 2013) "improved traffic, making it smarter" and added bridges/tunnels. Patches "addressed, though not entirely fixed" traffic intelligence and emergency routing. — [Wikipedia: SimCity (2013)](<https://en.wikipedia.org/wiki/SimCity_(2013_video_game)>)
- GlassBox design: "Assumed that units can move at will ... Avoid sim chugging to a halt during disasters". — [Willmott GDC 2012 slides](https://drive.google.com/a/andrewwillmott.com/open?id=1ZFDjvndYZCJsRujC2tmjCOG12JUrxAY3)

### Inferences

- The GlassBox shared-field router is cheap (no per-agent paths) but tends to send everyone down the same "cheapest" street. Congestion has to be fed back into the field explicitly, and SC13 needed several patches to tune that feedback. A load-model approach like neon-transit's avoids per-car pathing costs but needs the same congestion→cost feedback.
- Destination claiming (Update 7) is a cheap, general fix for "herding" when many agents target the nearest free slot. It is relevant to any nearest-free-job assignment.

### Gaps

- Whether SC13 despawns, teleports or times out stuck vehicles: not found in primary sources.
- SC4's behaviour in gridlock (e.g. trips failing because they exceed the commute-time limit, Sims becoming "unemployed due to commute"): widely repeated in the community, but **not verified** here.

## 7. What did players and developers say?

### Takeaway

The SC13 controversy (March 2013) combined always-online DRM and server failures with revelations about simulation shortcuts: nearest-house/nearest-job Sims, shortest-path traffic, fudged population and small city size. Maxis acknowledged the Sim and traffic behaviour publicly and shipped traffic patches, but kept the non-persistent Sim design.

### Cited Findings

- Librande, March 2013: "Game design is filled with tradeoffs and compromises like this and we are constantly evaluating these (and many other) decisions"; "when cars always take the shortest route between point A and point B there will be unavoidable (and illogical) traffic jams, so we are retuning these values". — [Eurogamer, 15 Mar 2013](https://web.archive.org/web/20160303225346/http://www.eurogamer.net/articles/2013-03-15-maxis-promises-it-will-fix-simcitys-silly-sims-and-traffic)
- RPS: "the Glassbox Engine doesn't appear to offer quite the independent nature of individual Sims as many had believed ... That sounds like a half-decent solution for a management game like SimCity, I suppose. But it's not the one they boasted." — [RPS, 13 Mar 2013](https://web.archive.org/web/2013/http://www.rockpapershotgun.com/2013/03/13/simcitys-sims-dont-seem-that-smart-after-all/)
- RPS reported that "the 'simulation' being run on the EA servers is about 1% of the simulation being run on your own PC". This contradicted Bradshaw's claims that server computation made offline play impossible. — [RPS, 16 Mar 2013](https://web.archive.org/web/2013/http://www.rockpapershotgun.com/2013/03/16/simcity-bosss-straight-answers-seem-pretty-wiggly/)
- Wikipedia summary: issues found included "traffic taking the shortest route instead of the route with the most available capacity, and sims not living persistent lives but rather going to the nearest available workplace for work and nearest available house after work". An offline mode later shipped in Update 10. — [Wikipedia: SimCity (2013)](<https://en.wikipedia.org/wiki/SimCity_(2013_video_game)>)
- A blog commenter on the Aug 2013 traffic post asked: "Did you also link each sim family to a specific job site or is that for another update?" This shows persistence remained a player demand after the patches. — [simcity.com blog comments, "SimCity Traffic Tuning"](https://web.archive.org/web/2014/http://www.simcity.com/en_US/blog/article/simcity-traffic-tuning)
- Maxis Emeryville closed in 2015. SimCity (2013) was its last game. — [Wikipedia: SimCity (2013)](<https://en.wikipedia.org/wiki/SimCity_(2013_video_game)>)

### Inferences

- Players tolerated simplifications they could not see (SC4's statistical commute, SC4's cosmetic day). They revolted when SC13's simplifications became visible after "What You See Is What You Sim" marketing. For a game that shows individual passengers, the safe approach is either to keep simplifications invisible or to own them openly.

### Gaps

- A 2013 Maxis blog post titled "how-we-sim-our-sims" and one titled "Circulatory-System-of-SimCity" exist (URLs found in the Wayback index), but neither snapshot loaded. They probably describe Sim scheduling and agent flow and are worth retrieving: `http://www.simcity.com/en_US/blog/article/how-we-sim-our-sims`, `http://www.simcity.com/en_US/blog/article/Circulatory-System-of-SimCity`.
- Dan Moskowitz's four-part GlassBox video series (cited by Wikipedia) and Guillaume Pierre's YouTube congestion-tuning video: not reviewed (video).
- SimCity Societies: no information found on commute or traffic simulation. It appears to have little relevance (no zoning, focus on "social engineering" — [Wikipedia](https://en.wikipedia.org/wiki/SimCity_Societies)).

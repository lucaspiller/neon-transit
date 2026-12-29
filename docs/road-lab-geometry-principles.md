# How Road Lab thinks about roads

Road Lab is a flat sketchbook for the road system we want in Neon Transit. The idea comes from Cities: Skylines: you place individual sections, then the game works out what the whole street should look like. The useful split is between **what’s connected**, **what shape it takes**, and **where traffic can go**. Those three questions often have different answers at the same spot.

## Draw a line, then give it width

The pieces you place stay separate in the road network. A node is a shared point; a segment connects 2 nodes. That gives you somewhere to attach another road, move an approach or split a long stretch without redrawing the whole street by hand. The visible road is worked out from those relationships.

A road starts as a centreline. For a curve, the ends say where it starts and finishes; the handles shape how it leaves one end and arrives at the other. At any point along it, you can find forward and sideways. Sweep a cross-section along that line and the lane edges, kerbs, pavements and reservation all follow the same bend.

Picture a strip of road sliced across its width. Carry that slice along the centreline and rotate it to face forward at each point. A lane edge 3.5 m from the centre stays 3.5 m sideways from the curve as the slice turns. If you measured sideways in a fixed direction on the map, the road would look narrower as it swung around.

Position along the curve and distance travelled are also separate. Halfway between the two ends of the curve’s parameter doesn’t necessarily mean halfway in metres. The distance matters for things that repeat at physical intervals, like dashes and sleepers. Even at the same point on the centreline, the outside divider has more ground to cover than the inside one.

A road type is a choice about how to use that width. A six-lane road and a boulevard both have a 21 m carriageway before pavements. The first gives all 6 slots to cars; the second uses the middle 7 m as a reservation with room for a tram track each way.

## A bend, a transition, and a junction are different things

**Two pieces of the same road** can read as one continuous street. Where they meet at an angle, trim both back and fit a rounded section that meets each approach in its own direction. That matching direction is what keeps the kerb from kinking. A wide road needs a broader curve because its inside edge turns on a much smaller radius than the centreline.

For a simple circular bend, a 90° turn needs about one bend radius of setback on each straight approach. Give the bend a 20 m centreline radius and you’ve used about 20 m before the corner and 20 m after it. Pull the endpoints closer and you have to shrink the radius, which is exactly what squeezes the inside kerb. That’s why a roomy 90° bend can fit where a tight one can’t.

**Two different road types** need a stretch where the layout can change. Keep the same cross-section through a sharp bend and change it on the exit. In Road Lab, a type change can turn up to 30° at the join. Where a boulevard becomes a six-lane road, the reservation rounds off into the centre paint and the lane dividers show where lanes open up or merge.

**A third approach makes a junction.** If you join halfway along A–B, the original road becomes A–C and C–B, with the new road attached at C. From there, go around C in angle order, round the corner between each neighbouring pair of approaches, and trim the roads back to those corners. The result is one asphalt surface with kerbs along its perimeter.

Think of a T-junction where the side road meets the main road at a slant. Extend the two road edges that face into the tight corner until they meet. A rounded corner needs to touch both edges in their own direction, so the tighter side of the T needs more setback than the open side. Each neighbouring pair gets its own corner, and each approach gives up enough length for both corners beside it. The asphalt joins the cut ends, so there’s no separate road surface poking through the middle.

The tighter the gap between approaches, the farther back those corners need to start. Two nearby junctions can run out of road between them. A tap inside an existing junction therefore snaps to its node. Just outside, if a new split won’t fit, Road Lab tries the nearby node before rejecting the placement.

## Paint tells you where you can go

Ordinary white lines follow the cross-section, with dash spacing measured along each painted line. At a two-road transition, the dividers follow the lane connections: when 2 lanes widen to 3, the outer lane keeps the outer exit and the inner lane can take the inner or middle exit. In reverse, 2 incoming lanes share an exit. The **Lane links** overlay shows that as a merge, without claiming to decide which driver yields.

A lane connection answers a more precise question than a road connection: from this lane, which lane can I enter on the other side? At the boulevard transition, the inner source lane’s 2 possible exits form one group. The painted divider between that group and the outer lane carries through; the new divider starts inside the group. In reverse, the divider between the 2 merging lanes ends, while the divider separating them from the lane that carries through stays.

At a multi-way junction, the same overlay shows which turns are available from each incoming lane. Those coloured paths are there to inspect the connections. The normal road view leaves crossing turn paths unpainted, and stop lines are left out until there’s a rule about who has to stop.

## Tracks follow geometry, but connect by choice

Tram lanes follow the road lane or reservation they sit in. Links are explicit and directional. A standalone railway gets its travel direction from a compatible tram connection, so you can draw or extend it from either end. A level crossing is just two routes sharing the same ground; it creates no connection between them.

Until a railway is linked to directional track, it has no assigned travel direction. Once linked, the direction carries through the connected railway, including sections you happened to draw in the opposite order. The connection must still make sense at both ends: a tram has to leave a track that brings it to the join and enter one that takes it away.

A tram link can start its turn earlier and finish farther along the receiving track. Imagine shifting sideways by one lane. Doing that in the gap between two road pieces makes a kink; doing it over a longer S-curve lets the rails meet both lanes in the direction the tram is already travelling. The same principle applies where a tram leaves a lane and curves onto its own railway. If the approaches can’t fit a smooth curve, the link is rejected. Sweeping the rails and ballast from that curve keeps an end-to-end join looking like one track, while a turnout keeps both routes.

## What the flat prototype leaves open

The top-down view is enough to check whether the corners fit, the paint makes sense and the routes connect as intended. Elevation, terrain and hand-built bridges come later. The same questions carry over: where does the road go, what does its cross-section look like there, and which routes actually connect? A bridge adds height and slope to the first two questions; the road under it stays a separate route.

There are two separate next steps here. For bridges, the road needs a vertical shape as well as a horizontal one: enough room to climb, enough clearance where paths cross, and a cross-section that stays coherent along the slope. For traffic, the lane connections are the starting point for working out who yields and which movements can run at the same time. You can reason about either without changing what a bend or a junction means.

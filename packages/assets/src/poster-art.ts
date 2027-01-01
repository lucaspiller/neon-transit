import type { Node } from 'three/webgpu';
import {
  abs,
  atan,
  attribute,
  float,
  floor,
  fract,
  hash,
  length,
  max,
  min,
  mix,
  select,
  smoothstep,
  step,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import { hash3 } from './material-nodes.ts';

type Float = Node<'float'>;
type Vec2Node = Node<'vec2'>;
type Vec3Node = Node<'vec3'>;

/** 1 inside a disc of radius r round c, softened over `soft`. */
function disc(q: Vec2Node, c: Vec2Node, r: number, soft = 0.006): Float {
  return float(1).sub(smoothstep(float(r - soft), float(r + soft), length(q.sub(c))));
}

/** 1 inside the box of half sizes (hx, hy) about (cx, cy). */
function box(q: Vec2Node, cx: number | Float, cy: number | Float, hx: number, hy: number): Float {
  return step(abs(q.x.sub(cx)), hx).mul(step(abs(q.y.sub(cy)), hy));
}

/**
 * Floodlit poster artwork, original and flat-coloured so it reads from a
 * distance: uv runs 0 to 1 across and up the poster. facade.y is the design
 * (the numbers of `AD_ARTS` in ads.ts), facade.z the poster's width over its
 * height, facade.w a seed; the vertex colour is its accent, as light. Each
 * design averages about a third of its accent's brightness, as faceLight
 * assumes (POSTER_LIT_SHARE in components.ts).
 *
 * Designs: 1 koi, 2 eye, 3 peak, 4 owl, 5 ticket, 6 bottle, 7 wave, 8 sale.
 * Every design fills a tall poster and a wide board alike: whatever is
 * centred stays near the middle and the ground reaches the edges.
 */
export function posterArt(f: Node<'vec4'>): Vec3Node {
  const accent = attribute('color', 'vec3');
  const aspect = max(f.z, float(0.2));
  const seed = f.w;
  // Centred, in poster heights: x from -aspect/2 to aspect/2, y from -0.5 to 0.5.
  const q = vec2(uv().x.sub(0.5).mul(aspect), uv().y.sub(0.5));
  const flip = select(hash(seed.add(7)).greaterThan(0.5), float(1), float(-1));
  const qf = vec2(q.x.mul(flip), q.y);
  const white = vec3(0.75, 0.72, 0.68).mul(accent.x.max(accent.y).max(accent.z));
  const lum = accent.x.max(accent.y).max(accent.z);
  const dark = vec3(0.01, 0.01, 0.015);

  // 1. Koi: a red and white fish curling over blue waves.
  const navy = vec3(0.02, 0.05, 0.16).mul(lum);
  const scales = fract(qf.mul(9).add(vec2(0, 0.5).mul(floor(qf.y.mul(9))))).sub(vec2(0.5, 0));
  const wave = smoothstep(0.32, 0.36, length(scales)).mul(
    float(1).sub(smoothstep(0.4, 0.44, length(scales))),
  );
  const sea = mix(navy, vec3(0.1, 0.25, 0.6).mul(lum), wave.mul(0.6));
  const head = disc(qf, vec2(0.02, 0.2), 0.24);
  const cheek = disc(qf, vec2(0.12, 0.28), 0.13);
  const body = disc(qf, vec2(-0.06, -0.08), 0.17).max(disc(qf, vec2(0.02, -0.3), 0.1));
  const tailX = qf.x.sub(0.1);
  const tail = step(abs(qf.y.add(0.36)), tailX.mul(0.9)).mul(step(tailX, 0.18));
  const spot = disc(qf, vec2(-0.1, 0.05), 0.07).add(disc(qf, vec2(0.05, -0.18), 0.05));
  const fish = head.max(body).max(tail);
  const koi = mix(
    mix(sea, accent, fish),
    white,
    cheek.max(spot.mul(fish)).max(body.mul(step(qf.x, -0.12))),
  );

  // 2. Eye: an almond eye with a cyan iris on violet, cut by an accent slash.
  const violet = mix(vec3(0.08, 0.03, 0.18), vec3(0.32, 0.12, 0.34), uv().y).mul(lum);
  const almond = disc(qf, vec2(0, -0.32), 0.48).mul(disc(qf, vec2(0, 0.32), 0.48));
  const iris = disc(qf, vec2(0, 0), 0.13);
  const pupil = disc(qf, vec2(0, 0), 0.055);
  const glint = disc(qf, vec2(0.04, 0.05), 0.02);
  const slash = step(0.18, qf.x.sub(qf.y.mul(0.7)));
  const eyeBg = mix(violet, accent, slash.mul(0.85));
  const eye = mix(
    mix(mix(mix(eyeBg, white.mul(0.85), almond), vec3(0.1, 0.8, 1).mul(lum), iris), vec3(0), pupil),
    white,
    glint,
  );

  // 3. Peak: a white mountain mark on the accent, a line of glyphs under it.
  const peakY = qf.y.sub(0.08);
  const peakShape = step(abs(qf.x).mul(1.1), float(0.22).sub(peakY)).mul(step(-0.2, peakY));
  const notch = step(abs(qf.x.sub(0.05)).mul(1.1), float(0.04).sub(peakY)).mul(step(-0.2, peakY));
  const row = step(abs(q.y.add(0.3)), 0.05).mul(step(abs(q.x), aspect.mul(0.35)));
  const letters = step(hash3(floor(q.x.mul(16).add(40)), float(3), seed), 0.6);
  const peak = mix(
    mix(accent.mul(0.75), white, peakShape.mul(float(1).sub(notch))),
    white.mul(0.8),
    row.mul(letters),
  );

  // 4. Owl: a round owl with big pale eyes on a crescent moon night, on a branch.
  const sky = mix(vec3(0.03, 0.04, 0.14), vec3(0.12, 0.1, 0.3), uv().y).mul(lum);
  const crescent = disc(qf, vec2(0.2, 0.3), 0.13).mul(
    float(1).sub(disc(qf, vec2(0.26, 0.33), 0.11)),
  );
  const bird = vec2(qf.x, qf.y.add(0.1).mul(0.8));
  const torso = disc(bird, vec2(0, 0), 0.3);
  const tuft = (cx: number): Float =>
    step(abs(qf.x.sub(cx)), float(0.3).sub(qf.y).mul(0.6))
      .mul(step(0.14, qf.y))
      .mul(step(qf.y, 0.3));
  const ears = tuft(-0.16).max(tuft(0.16));
  const feathers = fract(qf.mul(9).add(vec2(0, 0.5).mul(floor(qf.y.mul(9))))).sub(vec2(0.5, 0));
  const vee = smoothstep(0.36, 0.4, length(feathers)).mul(float(1).sub(step(-0.02, qf.y)));
  const eyeL = disc(qf, vec2(-0.115, 0.08), 0.1);
  const eyeR = disc(qf, vec2(0.115, 0.08), 0.1);
  const irisO = disc(qf, vec2(-0.115, 0.08), 0.055).max(disc(qf, vec2(0.115, 0.08), 0.055));
  const pupilO = disc(qf, vec2(-0.115, 0.08), 0.028).max(disc(qf, vec2(0.115, 0.08), 0.028));
  const beak = step(abs(qf.x), qf.y.add(0.03).mul(0.55))
    .mul(step(qf.y, 0.05))
    .mul(step(-0.03, qf.y));
  const branch = step(abs(q.y.add(0.44)), 0.025);
  const owlBody = torso.max(ears);
  const owl = mix(
    mix(
      mix(
        mix(
          mix(mix(sky, white, crescent.mul(0.9)), accent.mul(0.55), branch),
          accent.mul(0.62),
          owlBody,
        ),
        accent.mul(0.35),
        vee.mul(torso),
      ),
      white.mul(0.9),
      eyeL.max(eyeR),
    ),
    mix(vec3(1, 0.75, 0.15).mul(lum), dark, pupilO),
    irisO,
  );
  const owlFinal = mix(owl, vec3(1, 0.7, 0.2).mul(lum), beak);

  // 5. Ticket: a tilted paper ticket with punched notches and an arrow, its stub in the accent.
  const longRange = select(aspect.lessThan(1), float(0.5), aspect.mul(0.5));
  const shortRange = select(aspect.lessThan(1), aspect.mul(0.5), float(0.5));
  const tu0 = select(aspect.lessThan(1), q.y, q.x);
  const tv0 = select(aspect.lessThan(1), q.x.negate(), q.y);
  // Tilted 10 degrees.
  const tu = tu0.mul(0.985).add(tv0.mul(0.174));
  const tv = tv0.mul(0.985).sub(tu0.mul(0.174));
  const half = shortRange.mul(0.62);
  const reach = min(longRange.mul(0.86), half.mul(2.4));
  const stubAt = reach.mul(0.38);
  const paper = step(abs(tu), reach).mul(step(abs(tv), half));
  const punches = max(
    max(
      disc(vec2(tu, tv), vec2(stubAt, half), 0.16, 0.01),
      disc(vec2(tu, tv), vec2(stubAt, half.negate()), 0.16, 0.01),
    ),
    max(
      disc(vec2(tu, tv), vec2(reach, 0), 0.1, 0.01),
      disc(vec2(tu, tv), vec2(reach.negate(), 0), 0.1, 0.01),
    ),
  );
  const stub = step(stubAt, tu);
  const perforation = step(abs(tu.sub(stubAt)), 0.008).mul(step(fract(tv.mul(14)), 0.55));
  // An arrow on the paper: a shaft and a head, pointing along the ticket.
  const shaft = step(abs(tv), half.mul(0.14)).mul(
    step(abs(tu.add(reach.mul(0.4))), reach.mul(0.32)),
  );
  const arrowX = tu.add(reach.mul(0.05));
  const headA = step(abs(tv), float(0.3).mul(half).sub(arrowX.mul(0.5)))
    .mul(step(arrowX, 0.0))
    .mul(step(half.mul(-0.32), arrowX));
  const lines = step(fract(tv.mul(8).add(0.5)), 0.3)
    .mul(step(abs(tv), half.mul(0.75)))
    .mul(step(0.0, tv.negate().sub(half.mul(0.3))));
  const stripes = step(fract(q.x.add(q.y).mul(7)), 0.5);
  const ticketGround = mix(accent.mul(0.06), accent.mul(0.2), stripes);
  const ticketPaper = mix(
    mix(white.mul(0.9), dark, shaft.max(headA).max(lines.mul(0.7)).max(perforation)),
    accent,
    stub,
  );
  const ticket = mix(ticketGround, ticketPaper, paper.mul(float(1).sub(punches)));

  // 6. Bottle: a bottle with a label, in a row where the board is wide.
  const pitch = 0.62;
  const bx = select(
    aspect.greaterThan(1.2),
    q.x.sub(float(pitch).mul(floor(q.x.div(pitch).add(0.5)))),
    qf.x,
  );
  const bp = vec2(bx, q.y);
  const shoulder = step(abs(bx), float(0.13).sub(q.y.sub(0.1).mul(0.53)))
    .mul(step(0.1, q.y))
    .mul(step(q.y, 0.25));
  const glass = box(bp, 0, -0.14, 0.13, 0.24)
    .max(shoulder)
    .max(box(bp, 0, 0.3, 0.05, 0.06));
  const cap = box(bp, 0, 0.39, 0.065, 0.035);
  const label = box(bp, 0, -0.14, 0.13, 0.11);
  const labelStripe = box(bp, 0, -0.14, 0.13, 0.03);
  const shine = box(bp, -0.085, 0.0, 0.012, 0.18);
  const fizz = disc(bp, vec2(0.2, 0.15), 0.025)
    .max(disc(bp, vec2(-0.21, 0.32), 0.02))
    .max(disc(bp, vec2(0.16, 0.36), 0.015))
    .max(disc(bp, vec2(-0.18, 0.05), 0.03));
  const fizzy = fizz.mul(step(aspect, 1.2));
  const bottleGround = mix(accent.mul(0.05), accent.mul(0.3), step(0.5, fract(q.y.mul(4))));
  const bottle = mix(
    mix(
      mix(
        mix(mix(bottleGround, accent.mul(0.85), glass), white.mul(0.9), label),
        accent,
        labelStripe,
      ),
      white,
      shine.mul(glass),
    ),
    white.mul(0.85),
    cap.max(fizzy),
  );

  // 7. Wave: signal arcs spreading from the bottom left corner, alternate rings accent and pale.
  const sigAt = vec2(aspect.mul(-0.5).add(0.14), float(-0.5).add(0.14));
  const sigD = length(q.sub(sigAt));
  const inQuad = step(-0.02, q.x.sub(sigAt.x)).mul(step(-0.02, q.y.sub(sigAt.y)));
  const ringId = floor(sigD.mul(5.5));
  const ringOn = step(fract(sigD.mul(5.5)), 0.52)
    .mul(step(0.18, sigD))
    .mul(inQuad);
  const ringTone = mix(accent, white.mul(0.85), step(0.5, fract(ringId.mul(0.5))));
  const sigDot = disc(q, sigAt, 0.1);
  const waveGround = mix(
    vec3(0.05, 0.02, 0.14).mul(lum),
    accent.mul(0.16),
    smoothstep(1.4, 0.2, sigD),
  );
  const waveArt = mix(mix(waveGround, ringTone, ringOn), white, sigDot);

  // 8. Sale: a big number on a sunburst, in 7-segment digits, and a white band under it.
  const digitH = select(aspect.greaterThan(1.2), float(0.62), min(float(0.5), aspect.mul(0.78)));
  const digitW = digitH.mul(0.62);
  const tiltX = qf.x;
  const lead = floor(hash(seed.add(11)).mul(3.999));
  const segmentsOf = (lx: Float, ly: Float, code: Node<'float'>[]): Float => {
    const t = 0.17;
    const across = step(abs(lx), 0.5);
    const a = step(abs(ly.sub(0.5 - t / 2)), t / 2)
      .mul(across)
      .mul(step(abs(lx), 0.5 - t * 0.6));
    const g = step(abs(ly), t / 2).mul(step(abs(lx), 0.5 - t * 0.6));
    const d = step(abs(ly.add(0.5 - t / 2)), t / 2).mul(step(abs(lx), 0.5 - t * 0.6));
    const vert = (x: number, y0: number, y1: number): Float =>
      step(abs(lx.sub(x)), t / 2)
        .mul(step(y0, ly))
        .mul(step(ly, y1));
    const fb = vert(-0.5 + t / 2, 0.0, 0.5);
    const bb = vert(0.5 - t / 2, 0.0, 0.5);
    const eb = vert(-0.5 + t / 2, -0.5, 0.0);
    const cb = vert(0.5 - t / 2, -0.5, 0.0);
    const [ca, cb2, cc, cd, ce, cf, cg] = code;
    return a
      .mul(ca as Float)
      .max(bb.mul(cb2 as Float))
      .max(cb.mul(cc as Float))
      .max(d.mul(cd as Float))
      .max(eb.mul(ce as Float))
      .max(fb.mul(cf as Float))
      .max(g.mul(cg as Float));
  };
  // Leading digit is 2, 3, 5 or 7 (lead 0..3); the second is always 0.
  const is = (n: number): Float => step(abs(lead.sub(n)), 0.5);
  const one = float(1);
  const zero = float(0);
  const first = segmentsOf(tiltX.add(digitW.mul(0.6)).div(digitW), q.y.add(0.02).div(digitH), [
    one,
    float(1).sub(is(2)),
    float(1).sub(is(0)),
    float(1).sub(is(3)),
    is(0),
    is(2),
    float(1).sub(is(3)),
  ]);
  const second = segmentsOf(tiltX.sub(digitW.mul(0.6)).div(digitW), q.y.add(0.02).div(digitH), [
    one,
    one,
    one,
    one,
    one,
    one,
    zero,
  ]);
  const rays = step(0.5, fract(atan(q.y.add(0.02), q.x).mul(1.9099)));
  const burst = mix(accent.mul(0.42), accent.mul(0.68), rays);
  const band = step(abs(q.y.add(0.4)), 0.055).mul(step(abs(q.x), digitW.mul(1.4)));
  const bandText = step(hash3(floor(q.x.mul(22).add(60)), float(5), seed), 0.55);
  const sale = mix(
    mix(mix(burst, dark, first.max(second)), white.mul(0.9), band),
    dark,
    band.mul(bandText),
  );

  const design = f.y;
  const art = select(
    design.lessThan(1.5),
    koi,
    select(
      design.lessThan(2.5),
      eye,
      select(
        design.lessThan(3.5),
        peak,
        select(
          design.lessThan(4.5),
          owlFinal,
          select(
            design.lessThan(5.5),
            ticket,
            select(design.lessThan(6.5), bottle, select(design.lessThan(7.5), waveArt, sale)),
          ),
        ),
      ),
    ),
  );
  // A dark frame round the edge, so the poster's outline holds.
  const edge = min(
    min(uv().x, float(1).sub(uv().x)).mul(aspect),
    min(uv().y, float(1).sub(uv().y)),
  );
  return art.mul(smoothstep(0.012, 0.03, edge));
}

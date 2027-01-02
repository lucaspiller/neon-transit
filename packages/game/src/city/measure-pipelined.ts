/**
 * Frame cost as a player gets it: frames drawn on requestAnimationFrame one after another, the
 * CPU never waiting for the GPU, as the game's loop does (cityPage.measurePipelined). The
 * headline is `throughputMs`: the wall time for all the frames, with the GPU queue drained at the
 * end, divided by their number, so it is whichever of the CPU and the GPU is slower, and a
 * frame the GPU is still drawing is counted. The per-frame `gapMs` (rAF to rAF) and `cpuMs` (the
 * CPU submitting the frame) are the breakdown, and can read lower than the throughput when the
 * GPU is the slower side and the frames queue up behind it.
 *
 * Not the synced loop (cityPage.measureSync), which waits for the GPU after every frame: that
 * adds CPU and GPU time, lets the GPU clock down between frames, and reads several ms above what
 * the game does (for the daytime shadows it read +8 ms where the game paid +1).
 */
export interface PipelinedTiming {
  readonly frames: number;
  /** Milliseconds a frame takes, the queue drained: the number to quote. */
  readonly throughputMs: number;
  /** Per frame, requestAnimationFrame to the next. */
  readonly gapMs: readonly number[];
  /** Per frame, the CPU drawing and submitting it. */
  readonly cpuMs: readonly number[];
}

export async function measurePipelined(
  frames: number,
  warmup: number,
  /** Moves what moves and draws one frame. */
  draw: () => void,
  gpuIdle: () => Promise<void>,
  nextFrame: () => Promise<number>,
): Promise<PipelinedTiming> {
  const gapMs: number[] = [];
  const cpuMs: number[] = [];
  await gpuIdle();
  let last = await nextFrame();
  let began = 0;
  for (let i = -warmup; i < frames; i++) {
    if (i === 0) {
      began = performance.now();
    }
    const before = performance.now();
    draw();
    const after = performance.now();
    const now = await nextFrame();
    if (i >= 0) {
      gapMs.push(now - last);
      cpuMs.push(after - before);
    }
    last = now;
  }
  await gpuIdle();
  return { frames, throughputMs: (performance.now() - began) / frames, gapMs, cpuMs };
}

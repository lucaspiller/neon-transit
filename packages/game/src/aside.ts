/** Milliseconds of work each task gives a job run aside. */
const ASIDE_MS = 6;

/**
 * Runs `job` a piece at a time in tasks of its own, between frames, till it's done: at least a
 * piece a task, more while under ASIDE_MS.
 */
export function runAside(job: Generator<void, void, void>): void {
  const slice = (): void => {
    const until = performance.now() + ASIDE_MS;
    do {
      if (job.next().done === true) {
        return;
      }
    } while (performance.now() < until);
    setTimeout(slice, 0);
  };
  setTimeout(slice, 0);
}

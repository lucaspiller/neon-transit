// node packages/shot/src/car-finish-bench.ts [--map nightAvenue] [--views avenue-street,avenue-close]
//   [--traffic 3000] [--frames 120] [--rounds 8] [--scale 2] [--size 1600x1000] [--day]
// Times the car finish (the asset viewer's clearcoat and mirrored street) on the city's nearest
// car levels against the plain paint, on one page load: each round measures none, ultra, and
// ultra + high, in a rotating order, so a busy machine's drift lands on all three alike.
import { parseArgs } from 'node:util';
import { parseSize } from './args.ts';
import { openCityPage } from './city.ts';
import { startHarness } from './harness.ts';

interface Timing {
  readonly gpuMs: number | null;
}

const { values } = parseArgs({
  options: {
    map: { type: 'string', default: 'nightAvenue' },
    views: { type: 'string', default: 'avenue-street,avenue-close' },
    traffic: { type: 'string', default: '3000' },
    frames: { type: 'string', default: '120' },
    rounds: { type: 'string', default: '8' },
    scale: { type: 'string', default: '2' },
    size: { type: 'string', default: '1600x1000' },
    day: { type: 'boolean', default: false },
  },
});
const frames = Number(values.frames);
const rounds = Number(values.rounds);
const { width, height } = parseSize(values.size);
const SETTINGS = [0, 1, 2] as const;
const NAMES = ['plain', 'ultra', 'ultra+high'];

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
};

const harness = await startHarness({ webgpu: true });
try {
  const page = await harness.browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: Number(values.scale),
  });
  const views = values.views.split(',');
  await openCityPage(
    page,
    harness.base,
    {
      map: values.map,
      traffic: Number(values.traffic),
      night: !values.day,
      extra: { carfinish: '0' },
    },
    views[0] ?? 'avenue-street',
  );
  for (const view of views) {
    await page.evaluate(`cityPage.show(${JSON.stringify(view)})`);
    // Compile every setting's shaders before timing.
    for (const s of SETTINGS) {
      await page.evaluate(`cityPage.setCarFinish(${String(s)})`);
      await page.evaluate(`cityPage.measure(30)`);
    }
    const byDetail = await page.evaluate<number[]>('cityPage.agents.carsByDetail');
    const times: number[][] = SETTINGS.map(() => []);
    for (let r = 0; r < rounds; r++) {
      for (let k = 0; k < SETTINGS.length; k++) {
        const s = SETTINGS[(k + r) % SETTINGS.length] ?? 0;
        await page.evaluate(`cityPage.show(${JSON.stringify(view)})`);
        await page.evaluate(`cityPage.setCarFinish(${String(s)})`);
        const t = await page.evaluate<Timing>(`cityPage.measure(${String(frames)})`);
        times[s]?.push(t.gpuMs ?? Number.NaN);
      }
    }
    const base = median(times[0] ?? []);
    process.stdout.write(
      `${view}: cars by level (ultra, high, standard, low, lowest) ${byDetail.join(', ')}\n`,
    );
    SETTINGS.forEach((s) => {
      const m = median(times[s] ?? []);
      const extra = m - base;
      process.stdout.write(
        `  ${(NAMES[s] ?? '').padEnd(11)} gpu median ${m.toFixed(2)} ms  (${extra >= 0 ? '+' : ''}${extra.toFixed(2)} ms, ${((extra / base) * 100).toFixed(1)}%)  runs ${(times[s] ?? []).map((x) => x.toFixed(1)).join(' ')}\n`,
      );
    });
    await page.screenshot({ path: `/tmp/abr/bench-${view}.png` });
  }
} finally {
  await harness.close();
}

// yarn node packages/shot/src/station.ts [--size 1920x1080] [--dir shots/station] [--day]
//                                        [--time SECONDS] [--extra k=v,k=v]
// Pictures of the elevated station fixture on the nightAvenue map
// (docs/local/neon-night-rendering.md, step 4): the avenue poses and a set of
// closer ones round the station, each a still with the trains at a fixed time.
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parseSize, REPO_ROOT } from './args.ts';
import { openCityPage } from './city.ts';
import { startHarness } from './harness.ts';

type Point = readonly [number, number, number];

/** The ground on nightAvenue is flat at 10 m. */
const G = 10;

/** Named camera poses, city space (z up): eye, then target. */
const POSES: Record<string, { eye: Point; target: Point } | string> = {
  avenue: 'avenue',
  'avenue-high': 'avenue-high',
  'avenue-street': 'avenue-street',
  // The station from the south-east, over the corner, about 40 m up.
  station: { eye: [585, 372, G + 42], target: [515, 448, G + 9] },
  // The train coming round the curve into the station.
  curve: { eye: [392, 352, G + 30], target: [470, 440, G + 10] },
  // The leaving train side on, to check the sill, the windows and the gaps.
  train: { eye: [395, 460, G + 20], target: [445, 425, G + 9] },
  // From the pavement under the span, looking up at the deck and station.
  under: { eye: [468, 420, G + 1.7], target: [520, 452, G + 9] },
  // The vault from above and behind, to count the ribs.
  vault: { eye: [480, 520, G + 48], target: [525, 450, G + 10] },
};

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      size: { type: 'string', default: '1920x1080' },
      dir: { type: 'string', default: 'shots/station' },
      day: { type: 'boolean', default: false },
      time: { type: 'string' },
      extra: { type: 'string' },
      only: { type: 'string' },
      prefix: { type: 'string', default: '' },
    },
  });
  const { width, height } = parseSize(values.size);
  const dir = resolve(REPO_ROOT, values.dir);
  await mkdir(dir, { recursive: true });
  const extra: Record<string, string> = {};
  for (const pair of (values.extra ?? '').split(',').filter(Boolean)) {
    const [k, v] = pair.split('=');
    if (k !== undefined && v !== undefined) {
      extra[k] = v;
    }
  }
  const harness = await startHarness({ webgpu: true });
  const errors: string[] = [];
  try {
    const page = await harness.browser.newPage({ viewport: { width, height } });
    page.on('console', (m) => {
      if (m.type() === 'error') {
        errors.push(m.text());
      }
    });
    page.on('pageerror', (e) => errors.push(e.message));
    await openCityPage(
      page,
      harness.base,
      { map: 'nightAvenue', night: !values.day, solid: true, extra },
      'avenue',
    );
    if (values.time !== undefined) {
      await page.evaluate(`cityPage.setTrainTime?.(${values.time})`);
    }
    const only = values.only?.split(',');
    for (const [name, pose] of Object.entries(POSES)) {
      if (only !== undefined && !only.includes(name)) {
        continue;
      }
      if (typeof pose === 'string') {
        await page.evaluate(`cityPage.show(${JSON.stringify(pose)})`);
      } else {
        await page.evaluate(
          `cityPage.look(${JSON.stringify(pose.eye)}, ${JSON.stringify(pose.target)})`,
        );
      }
      if (values.time !== undefined) {
        await page.evaluate(`cityPage.setTrainTime?.(${values.time})`);
      }
      const out = resolve(dir, `${values.prefix}${name}${values.day ? '-day' : ''}.png`);
      await writeFile(out, await page.screenshot());
      process.stdout.write(`${out}\n`);
    }
    await page.close();
  } finally {
    await harness.close();
  }
  if (errors.length > 0) {
    process.stderr.write(`${errors.slice(0, 10).join('\n')}\n`);
  }
}

await main();

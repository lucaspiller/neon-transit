// yarn fixtures [name...]
// Rebuilds saves/fixtures/<name>.json from <name>.recipe.json, all of them or the named ones.
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { runMain, UserError, withUsage } from './common.ts';
import { buildFixture, fixturePath, listRecipes, readRecipe } from './fixture-recipes.ts';

const USAGE = 'yarn fixtures [name...]';

runMain(async (args) => {
  const { positionals } = withUsage(USAGE, () => parseArgs({ args, allowPositionals: true }));
  const known = await listRecipes();
  const names = positionals.length === 0 ? known : positionals;
  for (const name of names) {
    if (!known.includes(name)) {
      throw new UserError(`no recipe "${name}"; recipes: ${known.join(', ')}`);
    }
  }
  // Parse every recipe before building any, so a typo fails fast.
  const recipes = await Promise.all(names.map(async (name) => readRecipe(name)));
  const width = Math.max(0, ...names.map((name) => name.length));
  for (const [i, name] of names.entries()) {
    const recipe = recipes[i];
    if (recipe === undefined) {
      continue;
    }
    const fixture = buildFixture(recipe);
    const path = fixturePath(name);
    await writeFile(path, fixture.text).catch(() => {
      throw new UserError(`Can't write ${path}`);
    });
    process.stdout.write(
      `${[
        name.padEnd(width),
        `seed ${String(recipe.seed)}`,
        fixture.clock,
        `sim ${fixture.simHash}`,
        `city ${fixture.cityHash}`,
        `bytes ${String(Buffer.byteLength(fixture.text))}`,
        `ms ${fixture.ms.toFixed(0)}`,
      ].join('  ')}\n`,
    );
  }
});

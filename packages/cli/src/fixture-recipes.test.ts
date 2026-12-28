import { describe, expect, test } from 'vitest';
import { UserError } from './common.ts';
import { parseRecipe } from './fixture-recipes.ts';

describe('parseRecipe', () => {
  test('accepts a seed, hours and stamped commands', () => {
    const text = JSON.stringify({
      seed: 7,
      hours: 2,
      commands: [{ tick: 0, command: { type: 'spawnProbes', x: 1500, y: 1500, count: 200 } }],
    });
    expect(parseRecipe(text, 'probes.recipe.json')).toEqual({
      seed: 7,
      hours: 2,
      commands: [{ tick: 0, command: { type: 'spawnProbes', x: 1500, y: 1500, count: 200 } }],
    });
  });

  test('names the file and the field that is wrong', () => {
    const bad = (recipe: unknown): string => {
      try {
        parseRecipe(JSON.stringify(recipe), 'x.recipe.json');
      } catch (error) {
        expect(error).toBeInstanceOf(UserError);
        return (error as Error).message;
      }
      return 'no error';
    };
    expect(bad({ seed: -1, hours: 0, commands: [] })).toBe(
      'x.recipe.json: seed must be a whole number from 0 to 4294967295',
    );
    expect(bad({ seed: 1, hours: 0 })).toBe(
      'x.recipe.json: commands must be an array (empty for none)',
    );
    expect(bad({ seed: 1, hours: 1, commands: [{ tick: 0, command: { type: 'fly' } }] })).toBe(
      'x.recipe.json: commands[0].command.type "fly" isn\'t a command (known: spawnProbes)',
    );
    expect(
      bad({
        seed: 1,
        hours: 0,
        commands: [{ tick: 5, command: { type: 'spawnProbes', x: 0, y: 0, count: 1 } }],
      }),
    ).toBe('x.recipe.json: commands[0].tick 5 is after the recipe ends at tick 0');
  });
});

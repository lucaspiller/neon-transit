// @ts-check
import js from '@eslint/js';
import prettier from 'eslint-config-prettier/flat';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores(['**/dist', 'coverage', '.yarn', '.worktrees', 'docs/local', 'scratch']),
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      ecmaVersion: 'latest',
      globals: { ...globals.browser },
      parserOptions: {
        projectService: { allowDefaultProject: ['*.config.js'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
      reportUnusedInlineConfigs: 'error',
    },
    rules: {
      eqeqeq: ['error', 'always'],
      curly: ['error', 'all'],
      'no-console': ['error', { allow: ['warn', 'error'] }],
      'no-param-reassign': 'error',
      'no-implicit-coercion': 'error',
      'object-shorthand': 'error',
      'prefer-const': 'error',
      'prefer-template': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/consistent-type-exports': 'error',
      '@typescript-eslint/explicit-module-boundary-types': 'error',
      '@typescript-eslint/no-import-type-side-effects': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/strict-boolean-expressions': 'error',
      '@typescript-eslint/prefer-readonly': 'error',
      '@typescript-eslint/promise-function-async': 'error',
      '@typescript-eslint/require-array-sort-compare': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // Keeps files from growing back into grab-bags. Split by responsibility rather than raising it.
    files: ['packages/**/*.ts'],
    rules: { 'max-lines': ['error', { max: 800, skipBlankLines: true, skipComments: true }] },
  },
  {
    // Over the limit today. Delete a line here when its file is split; never add one.
    files: [
      'packages/assets/src/brands.ts',
      'packages/assets/src/generators/ambulance.ts',
      'packages/assets/src/generators/articulatedLorry.ts',
      'packages/assets/src/generators/fireEngine.ts',
      'packages/assets/src/generators/kroner.ts',
      'packages/assets/src/generators/kronerTaxi.ts',
      'packages/assets/src/generators/nordwerk.ts',
      'packages/assets/src/generators/parcelVan.ts',
      'packages/assets/src/generators/recovery.ts',
      'packages/assets/src/generators/reeferTruck.ts',
      'packages/assets/src/generators/refuse.ts',
      'packages/assets/src/generators/sfera.ts',
      'packages/assets/src/generators/truck.ts',
      'packages/assets/src/generators/utilityVan.ts',
      'packages/assets/src/generators/vektor.ts',
      'packages/assets/src/generators/vektorVan.ts',
      'packages/assets/src/generators/frontage.ts',
      'packages/citygen/src/validate.ts',
      'packages/game/src/main.ts',
      'packages/game/src/panels.ts',
      'packages/render-3d/src/transit.ts',
      'packages/render-map/src/map-view.ts',
      'packages/roadlab-editor/src/main.ts',
      'packages/roadlab/src/draw.ts',
      'packages/roadlab/src/elevation.ts',
      'packages/roadlab/src/geometry.ts',
      'packages/sim/src/lanes.ts',
    ],
    rules: { 'max-lines': 'off' },
  },
  {
    // The simulation and the cities it runs on must come out the same in Node and every browser,
    // and Math's trigonometry and exp differ between engines in the last bit.
    files: ['packages/{sim,core,roadlab,citygen}/src/**/*.ts'],
    ignores: [
      '**/*.test.ts',
      '**/*.testing.ts',
      // Drawing only: nothing here feeds back into the simulation.
      'packages/roadlab/src/{draw,roads3d}.ts',
      'packages/sim/src/{boarding,waiting}.ts',
    ],
    rules: {
      'no-restricted-properties': [
        'error',
        ...[
          'sin',
          'cos',
          'tan',
          'asin',
          'acos',
          'atan',
          'atan2',
          'exp',
          'expm1',
          'log',
          'log1p',
          'log2',
          'log10',
          'cbrt',
          'sinh',
          'cosh',
          'tanh',
        ].map((property) => ({
          object: 'Math',
          property,
          message: 'Engines differ here: use PortableMath (or add the function to it).',
        })),
      ],
    },
  },
  {
    files: ['*.config.{js,ts}'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  prettier,
);

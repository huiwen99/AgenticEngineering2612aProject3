import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import globals from 'globals'
import prettier from 'eslint-config-prettier'

// typescript-eslint needs the TypeScript 5.x JS API (`typescript` devDependency). The type checker used by
// `npm run typecheck` is TypeScript 7 (`typescript-7`), which has no JS API for ESLint to load.
export default tseslint.config(
  { ignores: ['node_modules', '.wrangler', 'dist', 'demo', 'public/fonts', '.claude', 'photo-backup-*'] },
  js.configs.recommended,
  {
    files: ['src/**/*.ts', 'shared/**/*.ts'],
    extends: [...tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
    },
  },
  {
    files: ['public/**/*.js'],
    languageOptions: { sourceType: 'script', globals: globals.browser },
    rules: { eqeqeq: ['error', 'always'] },
  },
  {
    files: ['scripts/**/*.mjs', 'eslint.config.js'],
    languageOptions: { globals: globals.node },
  },
  prettier,
)

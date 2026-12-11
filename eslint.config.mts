import type { Linter } from 'eslint'
import pluginJs from '@eslint/js'
import configPrettier from 'eslint-config-prettier'
import globals from 'globals'
import tseslint from 'typescript-eslint'

// https://eslint.org/docs/latest/use/configure
export default [
  { ignores: ['dist/'] },
  { files: ['**/*.{js,cjs,mjs,ts,cts,mts}'] },
  { languageOptions: { globals: { ...globals.browser, ...globals.node } } },
  pluginJs.configs.recommended,
  ...tseslint.configs.recommended,
  configPrettier,
] satisfies Linter.Config[]

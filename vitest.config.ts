import { configDefaults, defineConfig } from 'vitest/config'

// https://vitest.dev/config/
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          include: ['src/**/__tests__/**/*.test.ts'],
          exclude: [...configDefaults.exclude, '**/*.e2e.test.ts'],
        },
      },
      {
        test: {
          name: 'e2e',
          include: ['src/**/__tests__/**/*.e2e.test.ts'],
          environment: 'node',
        },
      },
    ],
  },
})

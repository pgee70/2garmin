import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.ts'],
    environment: 'node',
    restoreMocks: true,
    testTimeout: 15000,
    coverage: {
      provider: 'v8',
      include: ['src/core/**/*.ts', 'src/renderer/**/*.ts', 'src/shared/**/*.ts'],
      exclude: ['src/renderer/main.ts'],
      reporter: ['text', 'html', 'lcov'],
      thresholds: { lines: 80, functions: 80, branches: 70, statements: 80 },
    },
  },
})

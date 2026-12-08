import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/integration/meeting-cloud.live.ts'],
    hookTimeout: 30_000,
    testTimeout: 180_000,
    maxWorkers: 1,
  },
})

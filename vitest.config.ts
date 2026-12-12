import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: [
        "src/index.ts",
        "src/masker/index.ts",
        "src/persistence/index.ts",
        "src/core/index.ts",
        "src/persistence/PersistenceHandler.ts",
        "src/presets.ts",
        "src/browser-test.ts",
      ],
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
      reporter: ["text", "json", "html"],
    },
  },
});

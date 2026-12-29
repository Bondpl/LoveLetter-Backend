/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: "node",
  roots: ["<rootDir>/tests/integration"],
  testMatch: ["**/*.test.ts"],
  transform: {
    "^.+\\.ts$": ["ts-jest", { tsconfig: "tsconfig.jest.json" }],
  },
  globalSetup: "<rootDir>/tests/integration/globalSetup.ts",
  setupFiles: ["<rootDir>/tests/integration/env.ts"],
  // All test files share one database, so they cannot run in parallel
  maxWorkers: 1,
};

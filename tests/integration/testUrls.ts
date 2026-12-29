// Deliberately not DATABASE_URL / REDIS_URL: the tests wipe their database, so
// they must never pick up the address of a real environment.
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ||
  "postgresql://postgres:postgres@127.0.0.1:5432/loveletter_test";

// Database 15 keeps FLUSHDB away from the data of the local backend (database 0)
export const TEST_REDIS_URL =
  process.env.TEST_REDIS_URL || "redis://127.0.0.1:6379/15";

export function assertLocalTestTargets(): void {
  const database = new URL(TEST_DATABASE_URL);
  const redis = new URL(TEST_REDIS_URL);
  const localHosts = ["127.0.0.1", "localhost"];

  if (
    !localHosts.includes(database.hostname) ||
    !localHosts.includes(redis.hostname) ||
    !database.pathname.endsWith("_test")
  ) {
    throw new Error(
      "Integration tests run only on localhost, against a database ending in _test",
    );
  }
}

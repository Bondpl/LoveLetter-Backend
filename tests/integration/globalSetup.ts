import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { assertLocalTestTargets, TEST_DATABASE_URL } from "./testUrls";

// Builds an empty test database from init.sql and the migrations
export default async function globalSetup(): Promise<void> {
  assertLocalTestTargets();

  const url = new URL(TEST_DATABASE_URL);
  const databaseName = url.pathname.slice(1);
  url.pathname = "/postgres";

  const admin = new Client({ connectionString: url.toString() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  await admin.end();

  const databaseDir = join(__dirname, "../../database");
  const migrations = readdirSync(join(databaseDir, "migrations"))
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => join(databaseDir, "migrations", file));

  const client = new Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  // Migrations run twice because they must be idempotent
  for (const file of [
    join(databaseDir, "init.sql"),
    ...migrations,
    ...migrations,
  ]) {
    await client.query(readFileSync(file, "utf8"));
  }
  await client.end();
}

import type { Pool, PoolClient } from "pg";

export interface MockPool {
  query: jest.Mock;
}

export const CreateMockPool = (): MockPool => ({ query: jest.fn() });

export const AsPool = (mockPool: MockPool): Pool =>
  mockPool as unknown as Pool;

export const AsPoolClient = (mockPool: MockPool): PoolClient =>
  mockPool as unknown as PoolClient;

export const CreateQueryResult = (
  rows: unknown[] = [],
  rowCount: number | null = rows.length,
) => ({ rows, rowCount });

import type Redis from "ioredis";

export interface MockRedis {
  get: jest.Mock;
  set: jest.Mock;
  del: jest.Mock;
}

export const CreateMockRedis = (): MockRedis => ({
  get: jest.fn(),
  set: jest.fn(),
  del: jest.fn(),
});

export const AsRedis = (mockRedis: MockRedis): Redis =>
  mockRedis as unknown as Redis;

import type { DrawingCache } from "../../src/util/redisClient";

export const CreateMockDrawingCache = (): jest.Mocked<DrawingCache> =>
  ({
    getLatestDrawing: jest.fn(),
    saveLatestDrawing: jest.fn(),
    clearDrawing: jest.fn(),
  }) as unknown as jest.Mocked<DrawingCache>;

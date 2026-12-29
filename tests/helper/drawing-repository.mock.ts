import type { DrawingRepository } from "../../src/drawing/DrawingRepository";

export const CreateMockDrawingRepository =
  (): jest.Mocked<DrawingRepository> =>
    ({
      sendSignedUrl: jest.fn(),
      confirmDrawing: jest.fn(),
      getLatestDrawing: jest.fn(),
      getPartnerId: jest.fn(),
    }) as unknown as jest.Mocked<DrawingRepository>;

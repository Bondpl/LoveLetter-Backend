import { AuthRepository } from "../../src/auth/AuthRepository";

export const CreateMockAuthRepository = (): jest.Mocked<AuthRepository> =>
  ({
    createUser: jest.fn(),
    createPair: jest.fn(),
    cleanupExpiredPairs: jest.fn(),
    findPairByCode: jest.fn(),
    joinPair: jest.fn(),
    findPairByUserId: jest.fn(),
    leavePair: jest.fn(),
    getTokenVersion: jest.fn(),
    incrementTokenVersion: jest.fn(),
    getUserPublicKey: jest.fn(),
  }) as unknown as jest.Mocked<AuthRepository>;

import type { S3Client } from "@aws-sdk/client-s3";

export interface MockS3Client {
  send: jest.Mock;
}

export const CreateMockS3Client = (): MockS3Client => ({ send: jest.fn() });

export const AsS3Client = (mockS3Client: MockS3Client): S3Client =>
  mockS3Client as unknown as S3Client;

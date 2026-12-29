import { TEST_DATABASE_URL, TEST_REDIS_URL } from "./testUrls";

// Runs before every test file, so the app modules connect to the test services
process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.REDIS_URL = TEST_REDIS_URL;
process.env.REDIS_KEY_PREFIX = "";
process.env.JWT_SECRET = "integration-test-secret";
process.env.FREE_DAILY_DRAWING_LIMIT = "2";
process.env.MAX_DAILY_AD_REWARDS = "3";
process.env.S3_BUCKET_NAME = "integration-test-bucket";
// Skips the call to Google Play, the rest of the purchase flow stays real
process.env.DEV_ALLOW_UNVERIFIED_PURCHASES = "true";

/**
 * Version reported in the `sdk` field of every event. Kept in sync with the `version`
 * of `package.json` by `test/version.test.ts`; there is no runtime read of the manifest,
 * which avoids bundler problems (sdk-events D5).
 */
export const SDK_VERSION = '0.0.0';

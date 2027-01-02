// The package's version as the SDK names itself in every request. test/options.test.ts fails when it differs from
// package.json.

export const VERSION = "0.1.0";
/** The `sdk` field of an ingest body. */
export const SDK = `genclass-node/${VERSION}`;

/**
 * Single source of truth for the version stamped into persisted snapshots.
 *
 * `package.json` remains the release version; this constant must stay in sync
 * with it and is verified by `tests/version.test.ts`. It exists because bundlers
 * (tsup/esbuild) inline JSON imports, and because the previous hard-coded
 * literal in the snapshot writer silently drifted from the published version.
 *
 * @internal
 */
export const VERSION = "1.1.2";

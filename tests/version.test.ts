/**
 * Version consistency.
 *
 * `src/version.ts` stamps snapshots and must never drift from `package.json`
 * (the hard-coded literal it replaced was still "0.1.1" while the package was
 * published as 1.1.1).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { VERSION } from "../src/version.js";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(
  readFileSync(resolve(here, "../package.json"), "utf-8"),
) as { version: string };

describe("version", () => {
  it("should match the package.json version", () => {
    expect(VERSION).toBe(pkg.version);
  });

  it("should be a semver string", () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
  });
});

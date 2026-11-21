/**
 * Expo inlines EXPO_PUBLIC_* only for static `process.env.EXPO_PUBLIC_NAME` access.
 * Runs scripts/check-expo-env.mjs (the same check as `npm run check:env`) against
 * the real app and against a fixture that contains every forbidden pattern.
 */
import { spawnSync } from "child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const MOBILE_ROOT = join(__dirname, "..", "..");
const SCRIPT = join(MOBILE_ROOT, "scripts", "check-expo-env.mjs");

type Violation = { file: string; line: number; rule: string; message: string };
type Result = { violations: Violation[]; declared: string[]; used: string[]; filesScanned: number };

function runCheck(root: string): { status: number | null; result: Result } {
  const proc = spawnSync(process.execPath, [SCRIPT, "--root", root, "--json"], { encoding: "utf8" });
  return { status: proc.status, result: JSON.parse(proc.stdout) as Result };
}

describe("Expo env access (check:env)", () => {
  it("the mobile app has zero env-access violations", () => {
    const { status, result } = runCheck(MOBILE_ROOT);
    expect(result.violations).toEqual([]);
    expect(status).toBe(0);
    expect(result.filesScanned).toBeGreaterThan(0);
    for (const name of [
      "EXPO_PUBLIC_API_URL",
      "EXPO_PUBLIC_APP_ROLE",
      "EXPO_PUBLIC_CUSTOMER_WEB_URL",
      "EXPO_PUBLIC_PARTNER_SUPPORT_PHONE",
      "EXPO_PUBLIC_FIREBASE_API_KEY",
      "EXPO_PUBLIC_FIREBASE_APP_ID",
    ]) {
      expect(result.used).toContain(name);
      expect(result.declared).toContain(name);
    }
  });

  describe("detects forbidden patterns", () => {
    let root: string;

    beforeAll(() => {
      root = mkdtempSync(join(tmpdir(), "expo-env-check-"));
      mkdirSync(join(root, "src", "lib"), { recursive: true });
      mkdirSync(join(root, "src", "__tests__"), { recursive: true });
      mkdirSync(join(root, "app"), { recursive: true });
      writeFileSync(join(root, ".env.example"), "EXPO_PUBLIC_OK=\nEXPO_PUBLIC_SECRET_KEY=\n");
      writeFileSync(
        join(root, "src", "lib", "bad.ts"),
        [
          'export const a = process.env["EXPO_PUBLIC_OK"];', // 1 bracket
          "const { EXPO_PUBLIC_OK } = process.env;", // 2 destructuring
          "export const b = process.env.EXPO_PUBLIC_MISSING;", // 3 undeclared
          "export const c = process.env.RAZORPAY_KEY_SECRET;", // 4 non-public / secret
          "export const d = process.env?.EXPO_PUBLIC_OK;", // 5 optional chaining
          "export const e = process.env.EXPO_PUBLIC_OK;", // 6 fine
          "export const f = process.env.NODE_ENV;", // 7 fine
          "// process.env['IGNORED_IN_COMMENT']", // 8 comment
        ].join("\n"),
      );
      // Excluded locations must not be scanned.
      writeFileSync(join(root, "src", "__tests__", "x.test.ts"), 'process.env["EXPO_PUBLIC_OK"] = "1";\n');
      writeFileSync(join(root, "app", "screen.tsx-bak"), 'process.env["EXPO_PUBLIC_OK"];\n');
    });

    afterAll(() => rmSync(root, { recursive: true, force: true }));

    it("fails with file:line for each violation", () => {
      const { status, result } = runCheck(root);
      expect(status).toBe(1);
      const found = result.violations.map((v) => `${v.file}:${v.line}:${v.rule}`).sort();
      expect(found).toEqual(
        [
          ".env.example:2:secret-in-env-example",
          "src/lib/bad.ts:1:bracket",
          "src/lib/bad.ts:2:dynamic",
          "src/lib/bad.ts:3:undeclared",
          "src/lib/bad.ts:4:non-public",
          "src/lib/bad.ts:5:optional-chain",
        ].sort(),
      );
    });
  });
});

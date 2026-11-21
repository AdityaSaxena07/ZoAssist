#!/usr/bin/env node
/**
 * Guards Expo environment-variable access in the mobile app.
 *
 * Expo inlines EXPO_PUBLIC_* values into the JS bundle at build time, but the
 * documented contract only covers static dot access: `process.env.EXPO_PUBLIC_NAME`.
 * Bracket access, optional chaining, destructuring, aliasing or spreading
 * `process.env` is not a supported pattern and can leave the value undefined
 * on native (Android/iOS) builds. Non-EXPO_PUBLIC_* variables are never
 * shipped to the device, so reading them from app code is either a bug or an
 * attempt to use a server secret on the client.
 *
 * Rules (scans app/ and src/, skipping __tests__, node_modules and *-bak* files):
 *   1. every `process.env` must be followed by `.IDENTIFIER`;
 *   2. the identifier must be EXPO_PUBLIC_* (NODE_ENV is allowed; Metro inlines it);
 *   3. every EXPO_PUBLIC_* read must be declared (uncommented) in .env.example;
 *   4. .env.example must not declare secret-looking names.
 *
 * Usage: node scripts/check-expo-env.mjs [--root <dir>] [--json]
 * Exit code 0 = clean, 1 = violations found.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SCAN_DIRS = ["app", "src"];
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;
const ALLOWED_NON_PUBLIC = new Set(["NODE_ENV"]);
const SECRET_NAME = /(SECRET|PRIVATE_KEY|PASSWORD|ADMIN_KEY|SERVICE_ACCOUNT|JWT)/;

/**
 * Pre-existing violations in files outside the current change's ownership.
 * Each entry must still match its file, or the check fails so it is removed.
 * Keep this list empty whenever possible.
 */
const KNOWN_EXCEPTIONS = [];

function parseArgs(argv) {
  const opts = { root: fileURLToPath(new URL("..", import.meta.url)), json: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--json") opts.json = true;
    else if (argv[i] === "--root" && argv[i + 1]) opts.root = argv[(i += 1)];
  }
  return opts;
}

function walk(dir, out) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "__tests__" || name.includes("-bak")) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (SOURCE_EXT.test(name)) out.push(full);
  }
  return out;
}

export function readDeclaredPublicVars(root) {
  const file = join(root, ".env.example");
  const declared = new Set();
  const violations = [];
  if (!existsSync(file)) {
    violations.push({ file: ".env.example", line: 0, rule: "missing-env-example", message: ".env.example not found" });
    return { declared, violations };
  }
  readFileSync(file, "utf8")
    .split(/\r?\n/)
    .forEach((raw, idx) => {
      const m = /^\s*([A-Z][A-Z0-9_]*)\s*=/.exec(raw);
      if (!m) return;
      const name = m[1];
      if (name.startsWith("EXPO_PUBLIC_")) declared.add(name);
      if (SECRET_NAME.test(name)) {
        violations.push({
          file: ".env.example",
          line: idx + 1,
          rule: "secret-in-env-example",
          message: `${name} looks like a server secret; mobile env files may only hold public EXPO_PUBLIC_* values`,
        });
      }
    });
  return { declared, violations };
}

function isCommentLine(line) {
  const t = line.trimStart();
  return t.startsWith("//") || t.startsWith("*") || t.startsWith("/*");
}

export function scanExpoEnv(root) {
  const { declared, violations } = readDeclaredPublicVars(root);
  const files = SCAN_DIRS.flatMap((d) => walk(join(root, d), []));
  const usedPublic = new Set();
  const usedExceptions = new Set();

  for (const abs of files) {
    const rel = relative(root, abs).split(sep).join("/");
    const lines = readFileSync(abs, "utf8").split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (isCommentLine(line)) return;
      const re = /process\s*\.\s*env\b/g;
      let m;
      while ((m = re.exec(line)) !== null) {
        const rest = line.slice(m.index + m[0].length);
        const at = { file: rel, line: idx + 1, source: line.trim() };
        const exception = KNOWN_EXCEPTIONS.findIndex((e) => e.file === rel && line.includes(e.text));
        const dot = /^\s*\.\s*([A-Za-z_$][\w$]*)/.exec(rest);
        if (dot) {
          const name = dot[1];
          if (name.startsWith("EXPO_PUBLIC_")) {
            usedPublic.add(name);
            if (!declared.has(name)) {
              violations.push({ ...at, rule: "undeclared", message: `${name} is not declared in .env.example` });
            }
          } else if (!ALLOWED_NON_PUBLIC.has(name)) {
            violations.push({
              ...at,
              rule: "non-public",
              message: `${name} is not EXPO_PUBLIC_*; it is never shipped to the device (server secrets must not be read by mobile code)`,
            });
          }
          continue;
        }
        if (exception !== -1) {
          usedExceptions.add(exception);
          continue;
        }
        if (/^\s*(?:\?\.\s*)?\[/.test(rest)) {
          violations.push({ ...at, rule: "bracket", message: "bracket access on process.env is not inlined; use process.env.NAME" });
        } else if (/^\s*\?\./.test(rest)) {
          violations.push({ ...at, rule: "optional-chain", message: "optional chaining on process.env is not inlined; use process.env.NAME" });
        } else {
          violations.push({
            ...at,
            rule: "dynamic",
            message: "process.env must not be destructured, aliased, spread or passed around; use process.env.NAME",
          });
        }
      }
    });
  }

  KNOWN_EXCEPTIONS.forEach((e, i) => {
    const abs = join(root, e.file);
    if (existsSync(abs) && !usedExceptions.has(i)) {
      violations.push({
        file: "scripts/check-expo-env.mjs",
        line: 0,
        rule: "stale-exception",
        message: `KNOWN_EXCEPTIONS entry for ${e.file} no longer matches; remove it`,
      });
    }
  });

  return { violations, declared: [...declared].sort(), used: [...usedPublic].sort(), filesScanned: files.length };
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  const opts = parseArgs(process.argv.slice(2));
  const result = scanExpoEnv(opts.root);
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (result.violations.length === 0) {
    console.log(
      `check:env OK - ${result.filesScanned} files scanned; EXPO_PUBLIC_* read: ${result.used.join(", ") || "(none)"}`,
    );
  } else {
    console.error(`check:env FAILED - ${result.violations.length} violation(s):`);
    for (const v of result.violations) {
      console.error(`  ${v.file}:${v.line}  [${v.rule}] ${v.message}${v.source ? `\n      ${v.source}` : ""}`);
    }
  }
  process.exit(result.violations.length === 0 ? 0 : 1);
}

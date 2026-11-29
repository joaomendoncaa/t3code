#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off - drives git and vp for the fork's rebase.
//
// Replays the patches branch onto upstream and runs the gates that keep it trustworthy:
//
//   node scripts/fork/patches.ts start      fetch, rebase onto origin/main, then check
//   node scripts/fork/patches.ts continue   after resolving one commit's conflicts
//   node scripts/fork/patches.ts check      format, invariants, typecheck, check:changed
//
// Git runs with GIT_EDITOR=true: `git rebase --continue` can amend a commit with `commit -e`, and a
// real editor on a stdin without a TTY blocks forever. The rules live in docs/fork/patches.md.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const BRANCH = process.env.PATCHES_BRANCH ?? "jm/patches";
const UPSTREAM = process.env.PATCHES_UPSTREAM ?? "origin/main";
const MIGRATIONS_FILE = "apps/server/src/persistence/Migrations.ts";
const MAX_LISTED_CONFLICTS = 40;

interface RunResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

function log(message: string): void {
  process.stdout.write(`patches: ${message}\n`);
}

function fail(message: string): never {
  process.stderr.write(`patches: ${message}\n`);
  process.exit(1);
}

function root(): string {
  const result = NodeChildProcess.spawnSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  });
  if (result.status !== 0) fail("not inside a git checkout");
  return result.stdout.trim();
}

const ROOT = root();

function run(command: string, args: string[], capture: boolean): RunResult {
  const result = NodeChildProcess.spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    env: {
      ...process.env,
      GIT_EDITOR: "true",
      GIT_SEQUENCE_EDITOR: "true",
      GIT_MERGE_AUTOEDIT: "no",
    },
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function git(args: string[], capture = true): RunResult {
  return run("git", args, capture);
}

function gitOrFail(args: string[]): string {
  const result = git(args);
  if (result.status !== 0) fail(`git ${args.join(" ")} failed\n${result.stderr.trim()}`);
  return result.stdout.trim();
}

function vp(args: string[], capture = false): RunResult {
  const binary = NodePath.join(ROOT, "node_modules", ".bin", "vp");
  return run(binary, args, capture);
}

function runChecked(label: string, args: string[]): boolean {
  log(label);
  const result = vp(args);
  if (result.status === 0) return true;
  process.stderr.write(`patches: ${label} failed\n`);
  return false;
}

// Failures this machine reproduces on origin/main, so a rebase can neither cause nor fix them.
const KNOWN_FAILURES: ReadonlyArray<{ readonly file: string; readonly why: string }> = [
  {
    file: "src/orchestration-v2/Orchestrator.control-reads.test.ts",
    why: "node:sqlite here has no statement.stat(); fails on origin/main too",
  },
  {
    file: "src/appearanceFonts.browser.test.ts",
    why: "font metrics race under parallel load; passes alone and on origin/main",
  },
];

function checkChanged(): boolean {
  log("check:changed");
  const result = vp(["run", "check:changed"], true);
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  if (result.status === 0) return true;
  const failedFiles = new Set(
    [...result.stdout.matchAll(/^ FAIL\s+\|[^|]*\|\s+(\S+\.\w+)/gm)].map((match) => match[1]!),
  );
  const unknown = [...failedFiles].filter(
    (file) => !KNOWN_FAILURES.some((known) => known.file === file),
  );
  if (failedFiles.size > 0 && unknown.length === 0) {
    log("only failures this machine reproduces on origin/main:");
    for (const known of KNOWN_FAILURES) {
      if (failedFiles.has(known.file)) log(`  ${known.file} — ${known.why}`);
    }
    return true;
  }
  process.stderr.write("patches: check:changed failed\n");
  return false;
}

function gitPath(name: string): string {
  return NodePath.resolve(ROOT, git(["rev-parse", "--git-path", name]).stdout.trim());
}

function rebasing(): boolean {
  return NodeFS.existsSync(gitPath("rebase-merge")) || NodeFS.existsSync(gitPath("rebase-apply"));
}

function conflictedFiles(): string[] {
  return git(["diff", "--name-only", "--diff-filter=U"])
    .stdout.split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function dirty(): boolean {
  return git(["status", "--porcelain"]).stdout.trim().length > 0;
}

function reportStop(): void {
  const files = conflictedFiles();
  if (files.length === 0) {
    process.stderr.write("patches: the rebase stopped without conflicts; git status:\n");
    process.stderr.write(`${git(["status", "--short"]).stdout}`);
    return;
  }
  process.stderr.write(`patches: rebase stopped with ${files.length} conflicted file(s):\n`);
  for (const file of files.slice(0, MAX_LISTED_CONFLICTS)) process.stderr.write(`  ${file}\n`);
  if (files.length > MAX_LISTED_CONFLICTS) {
    process.stderr.write(`  …and ${files.length - MAX_LISTED_CONFLICTS} more\n`);
  }
  process.stderr.write(
    "patches: resolve them, git add -A, then: node scripts/fork/patches.ts continue\n",
  );
  process.stderr.write("patches: rules per hotspot: docs/fork/patches.md\n");
}

/**
 * Manifest ids are what the migrator watermarks on, so a fork migration at or below upstream's head
 * makes the live database skip upstream's schema migrations instead of applying them.
 */
function checkMigrations(): boolean {
  const manifestOf = (ref: string): Array<{ id: number; name: string }> => {
    const source = git(["show", `${ref}:${MIGRATIONS_FILE}`]).stdout;
    const start = source.indexOf("const migrationEntries = [");
    const end = source.indexOf("] as const;", start);
    if (start < 0 || end < 0) {
      fail(`could not read the migration manifest from ${ref}; is ${MIGRATIONS_FILE} still there?`);
    }
    const entries: Array<{ id: number; name: string }> = [];
    for (const match of source.slice(start, end).matchAll(/^\s*\[(\d+), "([^"]+)"/gm)) {
      entries.push({ id: Number(match[1]), name: match[2]! });
    }
    return entries;
  };

  const branch = manifestOf("HEAD");
  const upstream = manifestOf(UPSTREAM);
  const problems: string[] = [];

  const seen = new Map<number, string>();
  for (const entry of branch) {
    const duplicate = seen.get(entry.id);
    if (duplicate !== undefined) {
      problems.push(`two migrations share id ${entry.id}: ${duplicate} and ${entry.name}`);
    }
    seen.set(entry.id, entry.name);
  }

  const upstreamMax = Math.max(0, ...upstream.map((entry) => entry.id));
  const upstreamNames = new Set(upstream.map((entry) => entry.name));
  for (const entry of branch) {
    if (entry.id > upstreamMax || upstreamNames.has(entry.name)) continue;
    problems.push(
      `${entry.name} is ours but sits at ${entry.id}, at or below upstream's head (${upstreamMax}). ` +
        `Move it to ${upstreamMax + 1}, update the import and manifest, and add the name to MOVED_MIGRATION_NAMES.`,
    );
  }

  if (problems.length === 0) return true;
  for (const problem of problems) process.stderr.write(`patches: migration: ${problem}\n`);
  return false;
}

function checkChangedFiles(): boolean {
  const files = git(["diff", "--name-only", "--diff-filter=ACMR", `${UPSTREAM}..HEAD`])
    .stdout.split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && NodeFS.existsSync(NodePath.join(ROOT, line)));
  if (files.length === 0) return true;
  log(`formatting ${files.length} changed file(s)`);
  if (vp(["format", ...files]).status !== 0) return false;
  const rewritten = git(["diff", "--name-only", "--", ...files]).stdout.trim();
  if (rewritten.length > 0) {
    log(`the formatter rewrote ${rewritten.split("\n").length} file(s); commit them as:`);
    log('  git commit -am "fix: format rebase fallout"');
  }
  return true;
}

function check(): void {
  if (!NodeFS.existsSync(NodePath.join(ROOT, "node_modules"))) {
    fail("node_modules is missing; run `vp i` first");
  }
  // Cheapest first: the migration invariant is instant and the only failure that can hurt the live
  // database, so it should stop the run before minutes of tests.
  const checks: Array<[string, () => boolean]> = [
    ["migrations", checkMigrations],
    ["format", checkChangedFiles],
    ["typecheck", () => runChecked("typecheck", ["run", "typecheck"])],
    ["check:changed", checkChanged],
  ];
  for (const [name, runCheck] of checks) {
    if (!runCheck()) fail(`rebase is not done: ${name} still failing`);
  }
  log(
    `clean: ${git(["rev-list", "--count", `${UPSTREAM}..HEAD`]).stdout.trim()} commits on ${UPSTREAM}`,
  );
  log("next: rebuild the app (clankers-rebuild --fast), then push when asked.");
}

function start(): void {
  if (rebasing()) {
    fail(
      "a rebase is already in progress; resolve it, then run `continue` (or `git rebase --abort`)",
    );
  }
  const current = gitOrFail(["rev-parse", "--abbrev-ref", "HEAD"]);
  if (current !== BRANCH && dirty()) {
    fail(`the tree is dirty and ${BRANCH} is not checked out; commit or stash first`);
  }
  log(`fetching origin`);
  const fetched = git(["fetch", "origin", "--prune"]);
  if (fetched.status !== 0) fail(`git fetch failed\n${fetched.stderr.trim()}`);
  if (current !== BRANCH) gitOrFail(["checkout", BRANCH]);
  if (dirty())
    fail("the tree is dirty; commit (or stash) first, or the rebase mixes it into a commit");
  const onto = gitOrFail(["rev-parse", "--short", UPSTREAM]);
  const count = gitOrFail(["rev-list", "--count", `${UPSTREAM}..${BRANCH}`]);
  log(`replaying ${count} commits from ${BRANCH} onto ${UPSTREAM} (${onto})`);
  if (git(["rebase", UPSTREAM], false).status !== 0) {
    reportStop();
    process.exit(1);
  }
  check();
}

function continueRebase(): void {
  if (!rebasing()) fail("no rebase in progress; run `start`");
  if (conflictedFiles().length > 0) {
    reportStop();
    process.exit(1);
  }
  if (git(["rebase", "--continue"], false).status !== 0) {
    reportStop();
    process.exit(1);
  }
  check();
}

const command = process.argv[2];
switch (command) {
  case "start":
    start();
    break;
  case "continue":
    continueRebase();
    break;
  case "check":
    check();
    break;
  default:
    process.stderr.write(
      [
        "usage: node scripts/fork/patches.ts <start|continue|check>",
        "  start     fetch, rebase onto " + UPSTREAM + ", then check",
        "  continue  continue after resolving one commit's conflicts",
        "  check     format, migration invariants, typecheck, check:changed",
        "",
      ].join("\n"),
    );
    process.exit(command === undefined ? 1 : 2);
}

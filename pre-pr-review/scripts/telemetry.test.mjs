import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(__dirname, "telemetry.mjs");

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "pre-pr-telemetry-test-"));
}

function runCli(args, dataDir, input) {
  const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
    env: { ...process.env, PRE_PR_REVIEW_DATA_DIR: dataDir },
    encoding: "utf8",
    input,
  });
  return JSON.parse(stdout);
}

test("empty state analyze --json returns safe defaults", () => {
  const dir = makeTempDir();
  try {
    const res = runCli(["analyze", "--since-last-opt", "--json"], dir);
    assert.equal(res.totalRecords, 0);
    assert.equal(res.newReviewCount, 0);
    assert.equal(res.newAcceptedEscapes, 0);
    assert.equal(res.shouldOptimize, false);
    assert.deepEqual(res.recommendations.pruneCandidates, []);
    assert.deepEqual(res.recommendations.promoteCandidates, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("record-review validates input and redacts sensitive paths and emails", () => {
  const dir = makeTempDir();
  try {
    assert.throws(() => {
      runCli(
        ["record-review", "--json", JSON.stringify({ repo: "app" })],
        dir,
      );
    });

    const absLeak = ["/", "Users", "/alice/secret/file.dart"].join("");
    const emailLeak = ["alice", "example.com"].join("@");
    const res = runCli(
      [
        "record-review",
        "--json",
        JSON.stringify({
          repo: "sample-app",
          mode: "lite",
          diffFiles: 2,
          diffLines: 40,
          rounds: 1,
          verdict: "READY",
          notes: `checked ${absLeak} by ${emailLeak}`,
          perspectives: [
            {
              name: "Single Reviewer",
              found: { critical: 0, important: 1, minor: 0 },
              fixed: { critical: 0, important: 1, minor: 0 },
              dismissed: { critical: 0, important: 0, minor: 0 },
            },
          ],
        }),
      ],
      dir,
    );

    assert.equal(res.ok, true);
    assert.equal(
      res.record.notes,
      "checked <REDACTED_PATH> by <REDACTED_EMAIL>",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("detects pruneCandidates and promoteCandidates and resets after mark-optimized", () => {
  const dir = makeTempDir();
  try {
    // 5 reviews with a noisy perspective (precision < 0.20, 0 high-impact fixes)
    for (let i = 0; i < 5; i += 1) {
      runCli(
        [
          "record-review",
          "--json",
          JSON.stringify({
            repo: "sample-app",
            mode: "full",
            diffFiles: 6,
            diffLines: 300,
            rounds: 1,
            authorModel: "model-a",
            reviewerModel: "model-b",
            verdict: "FIX_REQUIRED",
            perspectives: [
              {
                name: "Architecture & Project Rules",
                found: { critical: 0, important: 0, minor: 2 },
                fixed: { critical: 0, important: 0, minor: 0 },
                dismissed: { critical: 0, important: 0, minor: 2 },
                dismissReasons: { nitpick: 2 },
              },
              {
                name: "Correctness & Edge Cases",
                found: { critical: 1, important: 0, minor: 0 },
                fixed: { critical: 1, important: 0, minor: 0 },
                dismissed: { critical: 0, important: 0, minor: 0 },
              },
            ],
          }),
        ],
        dir,
      );
    }

    // 2 accepted escapes in same category
    for (let i = 0; i < 2; i += 1) {
      runCli(
        [
          "record-escape",
          "--json",
          JSON.stringify({
            repo: "sample-app",
            source: "copilot",
            prePrReviewRan: true,
            prePrMode: "lite",
            findings: [
              {
                category: "async_lifecycle",
                severity: "important",
                accepted: true,
                abstractLesson: "Check mounted guard after async gap",
              },
            ],
          }),
        ],
        dir,
      );
    }

    const analysis = runCli(
      ["analyze", "--since-last-opt", "--min-new-reviews", "5", "--json"],
      dir,
    );
    assert.equal(analysis.shouldOptimize, true);
    assert.equal(analysis.newReviewCount, 5);
    assert.equal(analysis.newAcceptedEscapes, 2);
    assert.equal(analysis.recommendations.pruneCandidates.length, 1);
    assert.equal(
      analysis.recommendations.pruneCandidates[0].perspective,
      "Architecture & Project Rules",
    );
    assert.equal(analysis.recommendations.promoteCandidates.length, 1);
    assert.equal(
      analysis.recommendations.promoteCandidates[0].category,
      "async_lifecycle",
    );
    assert.ok(
      analysis.recommendations.thresholdSignals.some(
        (s) => s.signal === "lite_under_scoping",
      ),
    );

    const marked = runCli(
      [
        "mark-optimized",
        "--pr-url",
        "https://github.com/example/skills/pull/1",
        "--summary",
        "Optimized perspectives",
      ],
      dir,
    );
    assert.equal(marked.ok, true);
    assert.equal(marked.state.processedLineCount, 7);

    const after = runCli(
      ["analyze", "--since-last-opt", "--min-new-reviews", "5", "--json"],
      dir,
    );
    assert.equal(after.totalRecords, 7);
    assert.equal(after.newReviewCount, 0);
    assert.equal(after.newAcceptedEscapes, 0);
    assert.equal(after.shouldOptimize, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("analyze tolerates malformed JSON lines without crashing", () => {
  const dir = makeTempDir();
  try {
    fs.writeFileSync(
      path.join(dir, "telemetry.jsonl"),
      '{"broken json\n',
      "utf8",
    );
    runCli(
      [
        "record-review",
        "--json",
        JSON.stringify({
          repo: "sample-app",
          mode: "lite",
          diffFiles: 1,
          diffLines: 10,
          verdict: "READY",
          perspectives: [
            {
              name: "Single Reviewer",
              found: { critical: 0, important: 0, minor: 0 },
              fixed: { critical: 0, important: 0, minor: 0 },
              dismissed: { critical: 0, important: 0, minor: 0 },
            },
          ],
        }),
      ],
      dir,
    );

    const res = runCli(["analyze", "--json"], dir);
    assert.equal(res.malformedLines, 1);
    assert.equal(res.totalReviews, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function runGit(cwd, args) {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "init.defaultBranch=main",
      ...args,
    ],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

function makeReviewPayload(verdict = "READY", mode = "lite") {
  return JSON.stringify({
    repo: "sample-app",
    mode,
    diffFiles: 2,
    diffLines: 30,
    rounds: 1,
    verdict,
    perspectives: [
      {
        name: "Single Reviewer",
        found: { critical: 0, important: 0, minor: 0 },
        fixed: { critical: 0, important: 0, minor: 0 },
        dismissed: { critical: 0, important: 0, minor: 0 },
      },
    ],
  });
}

test("check-status returns not_a_git_repo outside git repositories", () => {
  const dataDir = makeTempDir();
  const nonGitDir = makeTempDir();
  try {
    const res = runCli(["check-status", "--cwd", nonGitDir, "--json"], dataDir);
    assert.equal(res.isGitRepo, false);
    assert.equal(res.reviewed, false);
    assert.equal(res.reason, "not_a_git_repo");
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(nonGitDir, { recursive: true, force: true });
  }
});

test("review stamp survives dirty->commit unchanged, invalidates on edit, and checks verdict", () => {
  const dataDir = makeTempDir();
  const repoDir = makeTempDir();
  try {
    runGit(repoDir, ["init"]);
    fs.writeFileSync(path.join(repoDir, "app.txt"), "v1\n", "utf8");
    runGit(repoDir, ["add", "-A"]);
    runGit(repoDir, ["commit", "-m", "init"]);
    runGit(repoDir, ["checkout", "-b", "feat/x"]);

    // 1. Before any stamp
    const before = runCli(["check-status", "--cwd", repoDir, "--json"], dataDir);
    assert.equal(before.isGitRepo, true);
    assert.equal(before.reviewed, false);
    assert.equal(before.reason, "no_stamp");

    // 2. Dirty working tree with FIX_REQUIRED verdict -> verdict_not_ready
    fs.writeFileSync(path.join(repoDir, "app.txt"), "v2\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "new.txt"), "untracked\n", "utf8");
    runCli(
      [
        "record-review",
        "--cwd",
        repoDir,
        "--json",
        makeReviewPayload("FIX_REQUIRED"),
      ],
      dataDir,
    );
    const notReady = runCli(
      ["check-status", "--cwd", repoDir, "--json"],
      dataDir,
    );
    assert.equal(notReady.reviewed, false);
    assert.equal(notReady.reason, "verdict_not_ready");

    // 3. Record READY while dirty -> reviewed: true
    const rec = runCli(
      [
        "record-review",
        "--cwd",
        repoDir,
        "--json",
        makeReviewPayload("READY", "full"),
      ],
      dataDir,
    );
    assert.equal(rec.stamp.verdict, "READY");
    assert.equal(rec.stamp.isDirty, undefined); // not needed in stamp
    const dirtyOk = runCli(
      ["check-status", "--cwd", repoDir, "--json"],
      dataDir,
    );
    assert.equal(dirtyOk.reviewed, true);
    assert.equal(dirtyOk.reason, "tree_exact_match");
    assert.equal(dirtyOk.commitsSinceReview, 0);

    // 4. Commit the exact reviewed changes -> still tree_exact_match!
    runGit(repoDir, ["add", "-A"]);
    runGit(repoDir, ["commit", "-m", "feat: v2"]);
    const committedOk = runCli(
      ["check-status", "--cwd", repoDir, "--json"],
      dataDir,
    );
    assert.equal(committedOk.reviewed, true);
    assert.equal(committedOk.reason, "tree_exact_match");
    assert.equal(committedOk.commitsSinceReview, 1);

    // 5. Modify file after review -> changed_since_review
    fs.writeFileSync(path.join(repoDir, "app.txt"), "v3\n", "utf8");
    const edited = runCli(
      ["check-status", "--cwd", repoDir, "--json"],
      dataDir,
    );
    assert.equal(edited.reviewed, false);
    assert.equal(edited.reason, "changed_since_review");
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test("review stamps share repoKey across git worktrees and detect base_advanced_same_diff on rebase", () => {
  const dataDir = makeTempDir();
  const repoDir = makeTempDir();
  const wtParent = makeTempDir();
  const wtDir = path.join(wtParent, "wt-other");
  try {
    runGit(repoDir, ["init"]);
    fs.writeFileSync(path.join(repoDir, "shared.txt"), "base\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "other.txt"), "base-other\n", "utf8");
    runGit(repoDir, ["add", "-A"]);
    runGit(repoDir, ["commit", "-m", "init"]);

    // Feature branch edit & READY stamp
    runGit(repoDir, ["checkout", "-b", "feat/topic"]);
    fs.writeFileSync(path.join(repoDir, "shared.txt"), "topic-change\n", "utf8");
    runGit(repoDir, ["add", "-A"]);
    runGit(repoDir, ["commit", "-m", "feat: topic"]);
    runCli(
      ["mark-reviewed", "--cwd", repoDir, "--mode", "full", "--rounds", "2"],
      dataDir,
    );

    // Separate worktree on main -> shares repoKey, sees reviewed: false
    runGit(repoDir, ["worktree", "add", "-b", "feat/other", wtDir, "main"]);
    const wtStatus = runCli(["check-status", "--cwd", wtDir, "--json"], dataDir);
    assert.equal(wtStatus.reviewed, false);
    assert.equal(wtStatus.reason, "changed_since_review");

    // Advance main with an unrelated file and rebase feat/topic onto main
    runGit(repoDir, ["checkout", "main"]);
    fs.writeFileSync(path.join(repoDir, "other.txt"), "main-updated\n", "utf8");
    runGit(repoDir, ["add", "-A"]);
    runGit(repoDir, ["commit", "-m", "chore: update other"]);

    runGit(repoDir, ["checkout", "feat/topic"]);
    runGit(repoDir, ["rebase", "main"]);

    const rebased = runCli(
      ["check-status", "--cwd", repoDir, "--json"],
      dataDir,
    );
    assert.equal(rebased.reviewed, false);
    assert.equal(rebased.sameDiffOnly, true);
    assert.equal(rebased.reason, "base_advanced_same_diff");

    // Re-stamping after rebase brings it back to reviewed: true
    runCli(["mark-reviewed", "--cwd", repoDir, "--mode", "full"], dataDir);
    const restamped = runCli(
      ["check-status", "--cwd", repoDir, "--json"],
      dataDir,
    );
    assert.equal(restamped.reviewed, true);
    assert.equal(restamped.reason, "tree_exact_match");
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wtParent, { recursive: true, force: true });
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test("canonicalizes standard perspective aliases on record and analyze while preserving custom names", () => {
  const dir = makeTempDir();
  try {
    // Seed legacy records directly into telemetry.jsonl with unnormalized & colliding aliases
    const legacyRecords = [
      {
        schemaVersion: 1,
        type: "pre_pr_review",
        timestamp: new Date().toISOString(),
        repo: "sample-app",
        mode: "full",
        diffFiles: 8,
        diffLines: 400,
        rounds: 2,
        authorModel: "model-a",
        reviewerModel: "model-a",
        verdict: "READY",
        perspectives: [
          {
            name: "correctness_edge_cases",
            found: { critical: 1, important: 1, minor: 0 },
            fixed: { critical: 1, important: 1, minor: 0 },
            dismissed: { critical: 0, important: 0, minor: 0 },
          },
          {
            name: "Architecture & Rules",
            found: { critical: 0, important: 1, minor: 1 },
            fixed: { critical: 0, important: 1, minor: 0 },
            dismissed: { critical: 0, important: 0, minor: 1 },
          },
          {
            // Colliding aliases in the same legacy review must count as 1 run
            name: "security",
            found: { critical: 0, important: 2, minor: 0 },
            fixed: { critical: 0, important: 2, minor: 0 },
            dismissed: { critical: 0, important: 0, minor: 0 },
          },
          {
            name: "Security & Performance",
            found: { critical: 0, important: 1, minor: 0 },
            fixed: { critical: 0, important: 1, minor: 0 },
            dismissed: { critical: 0, important: 0, minor: 0 },
          },
          {
            name: "Test & Verification",
            found: { critical: 0, important: 1, minor: 0 },
            fixed: { critical: 0, important: 1, minor: 0 },
            dismissed: { critical: 0, important: 0, minor: 0 },
          },
        ],
      },
      {
        schemaVersion: 1,
        type: "pre_pr_review",
        timestamp: new Date().toISOString(),
        repo: "sample-app",
        mode: "lite",
        diffFiles: 1,
        diffLines: 20,
        rounds: 1,
        verdict: "READY",
        perspectives: [
          {
            name: "Pre-PR Code Reviewer",
            found: { critical: 0, important: 0, minor: 1 },
            fixed: { critical: 0, important: 0, minor: 1 },
            dismissed: { critical: 0, important: 0, minor: 0 },
          },
        ],
      },
    ];
    fs.writeFileSync(
      path.join(dir, "telemetry.jsonl"),
      `${legacyRecords.map((r) => JSON.stringify(r)).join("\n")}\n`,
      "utf8",
    );

    // Record a new Full review with different aliases, colliding aliases, and custom perspectives
    const rec = runCli(
      [
        "record-review",
        "--no-stamp",
        "--json",
        JSON.stringify({
          repo: "sample-app",
          mode: "full",
          diffFiles: 5,
          diffLines: 250,
          rounds: 1,
          verdict: "READY",
          perspectives: [
            {
              name: "  correctness  ",
              found: { critical: 0, important: 2, minor: 0 },
              fixed: { critical: 0, important: 2, minor: 0 },
              dismissed: { critical: 0, important: 0, minor: 0 },
            },
            {
              name: "architecture",
              found: { critical: 0, important: 1, minor: 0 },
              fixed: { critical: 0, important: 1, minor: 0 },
              dismissed: { critical: 0, important: 0, minor: 0 },
            },
            {
              name: "Security & Data Integrity & Performance",
              found: { critical: 1, important: 0, minor: 0 },
              fixed: { critical: 1, important: 0, minor: 0 },
              dismissed: { critical: 0, important: 0, minor: 0 },
            },
            {
              name: "data_integrity",
              found: { critical: 0, important: 1, minor: 1 },
              fixed: { critical: 0, important: 1, minor: 0 },
              dismissed: { critical: 0, important: 0, minor: 1 },
              dismissReasons: { out_of_scope: 1 },
            },
            {
              name: "Testing & Verification",
              found: { critical: 0, important: 2, minor: 0 },
              fixed: { critical: 0, important: 2, minor: 0 },
              dismissed: { critical: 0, important: 0, minor: 0 },
            },
            {
              name: "  Accessibility Audit  ",
              found: { critical: 0, important: 1, minor: 0 },
              fixed: { critical: 0, important: 1, minor: 0 },
              dismissed: { critical: 0, important: 0, minor: 0 },
            },
            {
              name: "アクセシビリティ監査",
              found: { critical: 0, important: 0, minor: 1 },
              fixed: { critical: 0, important: 0, minor: 1 },
              dismissed: { critical: 0, important: 0, minor: 0 },
            },
          ],
        }),
      ],
      dir,
    );

    // Record a new Lite review using another Single Reviewer alias
    const liteRec = runCli(
      [
        "record-review",
        "--no-stamp",
        "--json",
        JSON.stringify({
          repo: "sample-app",
          mode: "lite",
          diffFiles: 2,
          diffLines: 30,
          rounds: 1,
          verdict: "READY",
          perspectives: [
            {
              name: "lite-reviewer",
              found: { critical: 0, important: 1, minor: 0 },
              fixed: { critical: 0, important: 1, minor: 0 },
              dismissed: { critical: 0, important: 0, minor: 0 },
            },
          ],
        }),
      ],
      dir,
    );

    assert.deepEqual(
      rec.record.perspectives.map((p) => p.name),
      [
        "Correctness & Edge Cases",
        "Architecture & Project Rules",
        "Security, Data Integrity & Performance",
        "Tests & Verification",
        "Accessibility Audit",
        "アクセシビリティ監査",
      ],
    );
    assert.deepEqual(
      liteRec.record.perspectives.map((p) => p.name),
      ["Single Reviewer"],
    );

    // Verify persisted JSONL lines directly (canonicalized & merged on write)
    const persisted = fs
      .readFileSync(path.join(dir, "telemetry.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const persistedFull = persisted[2];
    const persistedSec = persistedFull.perspectives.find(
      (p) => p.name === "Security, Data Integrity & Performance",
    );
    assert.deepEqual(persistedSec.found, { critical: 1, important: 1, minor: 1 });
    assert.deepEqual(persistedSec.fixed, { critical: 1, important: 1, minor: 0 });
    assert.deepEqual(persistedSec.dismissed, {
      critical: 0,
      important: 0,
      minor: 1,
    });
    assert.equal(persistedSec.dismissReasons.out_of_scope, 1);
    assert.equal(persisted[3].perspectives[0].name, "Single Reviewer");

    const analysis = runCli(["analyze", "--json"], dir);
    const bp = analysis.metrics.byPerspective;
    assert.equal(Object.keys(bp).length, 7);

    assert.equal(bp["Correctness & Edge Cases"].runs, 2);
    assert.equal(bp["Correctness & Edge Cases"].foundTotal, 4);
    assert.equal(bp["Correctness & Edge Cases"].fixedTotal, 4);
    assert.equal(bp["Correctness & Edge Cases"].precision, 1);

    assert.equal(bp["Architecture & Project Rules"].runs, 2);
    assert.equal(bp["Architecture & Project Rules"].foundTotal, 3);
    assert.equal(bp["Architecture & Project Rules"].fixedTotal, 2);
    assert.equal(bp["Architecture & Project Rules"].dismissedTotal, 1);
    assert.equal(bp["Architecture & Project Rules"].precision, 0.667);

    // Colliding aliases in both legacy and recorded reviews count as 2 runs total
    assert.equal(bp["Security, Data Integrity & Performance"].runs, 2);
    assert.equal(bp["Security, Data Integrity & Performance"].foundTotal, 6);
    assert.equal(bp["Security, Data Integrity & Performance"].fixedTotal, 5);
    assert.equal(bp["Security, Data Integrity & Performance"].dismissedTotal, 1);
    assert.equal(bp["Security, Data Integrity & Performance"].precision, 0.833);

    assert.equal(bp["Tests & Verification"].runs, 2);
    assert.equal(bp["Tests & Verification"].foundTotal, 3);
    assert.equal(bp["Tests & Verification"].fixedTotal, 3);

    assert.equal(bp["Single Reviewer"].runs, 2);
    assert.equal(bp["Single Reviewer"].foundTotal, 2);
    assert.equal(bp["Single Reviewer"].fixedTotal, 2);

    assert.equal(bp["Accessibility Audit"].runs, 1);
    assert.equal(bp["アクセシビリティ監査"].runs, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rejects invalid perspective names on record-review and falls back to unknown for malformed legacy records", () => {
  const dir = makeTempDir();
  try {
    for (const badName of ["", "   ", 123, null]) {
      assert.throws(() => {
        runCli(
          [
            "record-review",
            "--no-stamp",
            "--json",
            JSON.stringify({
              repo: "sample-app",
              mode: "lite",
              diffFiles: 1,
              diffLines: 10,
              verdict: "READY",
              perspectives: [
                {
                  name: badName,
                  found: { critical: 0, important: 0, minor: 0 },
                  fixed: { critical: 0, important: 0, minor: 0 },
                  dismissed: { critical: 0, important: 0, minor: 0 },
                },
              ],
            }),
          ],
          dir,
        );
      });
    }

    // Legacy JSONL with missing / whitespace / non-string perspective names
    const legacyBroken = [
      {
        schemaVersion: 1,
        type: "pre_pr_review",
        timestamp: new Date().toISOString(),
        repo: "sample-app",
        mode: "lite",
        diffFiles: 1,
        diffLines: 5,
        rounds: 1,
        verdict: "READY",
        perspectives: [
          {
            name: "   ",
            found: { critical: 0, important: 1, minor: 0 },
            fixed: { critical: 0, important: 1, minor: 0 },
            dismissed: { critical: 0, important: 0, minor: 0 },
          },
          {
            name: 123,
            found: { critical: 0, important: 0, minor: 1 },
            fixed: { critical: 0, important: 0, minor: 0 },
            dismissed: { critical: 0, important: 0, minor: 1 },
          },
          {
            found: { critical: 1, important: 0, minor: 0 },
            fixed: { critical: 1, important: 0, minor: 0 },
            dismissed: { critical: 0, important: 0, minor: 0 },
          },
        ],
      },
    ];
    fs.writeFileSync(
      path.join(dir, "telemetry.jsonl"),
      `${legacyBroken.map((r) => JSON.stringify(r)).join("\n")}\n`,
      "utf8",
    );

    const analysis = runCli(["analyze", "--json"], dir);
    const unknownStats = analysis.metrics.byPerspective.unknown;
    assert.ok(unknownStats);
    assert.equal(unknownStats.runs, 1);
    assert.equal(unknownStats.foundTotal, 3);
    assert.equal(unknownStats.fixedTotal, 2);
    assert.equal(unknownStats.dismissedTotal, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("detects lite_threshold_drift only when >=2 Lite reviews exceed Full thresholds", () => {
  const dir = makeTempDir();
  try {
    const recordReview = (mode, diffFiles, diffLines) =>
      runCli(
        [
          "record-review",
          "--no-stamp",
          "--json",
          JSON.stringify({
            repo: "sample-app",
            mode,
            diffFiles,
            diffLines,
            rounds: 1,
            verdict: "READY",
            perspectives: [
              {
                name:
                  mode === "lite"
                    ? "Single Reviewer"
                    : "Correctness & Edge Cases",
                found: { critical: 0, important: 1, minor: 0 },
                fixed: { critical: 0, important: 1, minor: 0 },
                dismissed: { critical: 0, important: 0, minor: 0 },
              },
            ],
          }),
        ],
        dir,
      );

    // At upper boundary of Lite (3 files, 149 lines) + 1 over-threshold Lite + 1 large Full -> no signal yet
    const withinLite = recordReview("lite", 3, 149);
    assert.equal(withinLite.warnings, undefined);

    const overFilesLite = recordReview("lite", 4, 120);
    assert.equal(overFilesLite.warnings?.length, 1);
    assert.match(overFilesLite.warnings[0], /lite_threshold_drift/);

    const largeFull = recordReview("full", 10, 500);
    assert.equal(largeFull.warnings, undefined);

    const beforeSignal = runCli(["analyze", "--json"], dir);
    assert.equal(
      beforeSignal.recommendations.thresholdSignals.some(
        (s) => s.signal === "lite_threshold_drift",
      ),
      false,
    );

    // Second over-threshold Lite review (>=150 lines) triggers lite_threshold_drift without Full pollution
    const overLinesLite = recordReview("lite", 2, 150);
    assert.equal(overLinesLite.warnings?.length, 1);
    assert.match(overLinesLite.warnings[0], /lite_threshold_drift/);

    const afterSignal = runCli(["analyze", "--json"], dir);
    const drift = afterSignal.recommendations.thresholdSignals.find(
      (s) => s.signal === "lite_threshold_drift",
    );
    assert.ok(drift);
    assert.equal(drift.count, 2);
    assert.equal(drift.liteRuns, 3);
    assert.equal(drift.maxDiffLines, 150);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

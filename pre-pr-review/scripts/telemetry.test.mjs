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

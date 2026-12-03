#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const VALID_MODES = new Set(["lite", "full", "codebase_audit"]);
const VALID_VERDICTS = new Set(["READY", "FIX_REQUIRED"]);
const VALID_ESCAPE_SOURCES = new Set(["copilot", "human", "ci", "bugfix"]);
const VALID_ESCAPE_PRE_MODES = new Set(["lite", "full", "none"]);
const VALID_SEVERITIES = new Set(["critical", "important", "minor"]);

const ABS_PATH_PATTERNS = [
  /\/Users\/[^\s"'`<>|]+/g,
  /\/home\/[^\s"'`<>|]+/g,
  /[A-Za-z]:\\Users\\[^\s"'`<>|]+/g,
];
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

function getDataDir() {
  const override = process.env.PRE_PR_REVIEW_DATA_DIR;
  if (override && override.trim().length > 0) {
    return override.trim();
  }
  return path.join(os.homedir(), ".local", "share", "pre-pr-review");
}

function getPaths() {
  const dir = getDataDir();
  return {
    dir,
    telemetryFile: path.join(dir, "telemetry.jsonl"),
    stateFile: path.join(dir, "optimizer_state.json"),
  };
}

function sanitizeString(value, strict, fieldPath, findings) {
  let result = value;
  for (const re of ABS_PATH_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(result)) {
      findings.push(`${fieldPath}: local absolute path detected`);
      if (!strict) {
        re.lastIndex = 0;
        result = result.replace(re, "<REDACTED_PATH>");
      }
    }
  }
  EMAIL_PATTERN.lastIndex = 0;
  if (EMAIL_PATTERN.test(result)) {
    findings.push(`${fieldPath}: email address detected`);
    if (!strict) {
      EMAIL_PATTERN.lastIndex = 0;
      result = result.replace(EMAIL_PATTERN, "<REDACTED_EMAIL>");
    }
  }
  return result;
}

function sanitizeValue(value, strict, fieldPath = "root", findings = []) {
  if (typeof value === "string") {
    return sanitizeString(value, strict, fieldPath, findings);
  }
  if (Array.isArray(value)) {
    return value.map((item, idx) =>
      sanitizeValue(item, strict, `${fieldPath}[${idx}]`, findings),
    );
  }
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = sanitizeValue(v, strict, `${fieldPath}.${k}`, findings);
    }
    return out;
  }
  return value;
}

function sanitizePayload(payload, strict) {
  const findings = [];
  const sanitized = sanitizeValue(payload, strict, "payload", findings);
  if (findings.length > 0) {
    if (strict) {
      throw new Error(
        `Sensitive/local data rejected (--strict): ${findings.join("; ")}`,
      );
    }
    console.error(
      `[telemetry] Warning: redacted sensitive pattern(s): ${findings.join("; ")}`,
    );
  }
  return sanitized;
}

function assertNonEmptyString(val, name) {
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new Error(`Invalid field '${name}': expected non-empty string`);
  }
  return val.trim();
}

function assertNonNegativeInt(val, name, min = 0) {
  if (typeof val !== "number" || !Number.isInteger(val) || val < min) {
    throw new Error(`Invalid field '${name}': expected integer >= ${min}`);
  }
  return val;
}

function normalizeSeverityCounts(obj, name) {
  if (obj === undefined) {
    return { critical: 0, important: 0, minor: 0 };
  }
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error(`Invalid field '${name}': expected object`);
  }
  return {
    critical:
      obj.critical === undefined
        ? 0
        : assertNonNegativeInt(obj.critical, `${name}.critical`),
    important:
      obj.important === undefined
        ? 0
        : assertNonNegativeInt(obj.important, `${name}.important`),
    minor:
      obj.minor === undefined
        ? 0
        : assertNonNegativeInt(obj.minor, `${name}.minor`),
  };
}

function normalizeDismissReasons(obj, name) {
  if (obj === undefined) {
    return undefined;
  }
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error(`Invalid field '${name}': expected object`);
  }
  const keys = [
    "false_positive",
    "nitpick",
    "out_of_scope",
    "intentional_design",
  ];
  const out = {};
  for (const k of keys) {
    out[k] =
      obj[k] === undefined ? 0 : assertNonNegativeInt(obj[k], `${name}.${k}`);
  }
  return out;
}

function validateAndBuildReview(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Review payload must be a JSON object");
  }
  const repo = assertNonEmptyString(raw.repo, "repo");
  const mode = assertNonEmptyString(raw.mode, "mode");
  if (!VALID_MODES.has(mode)) {
    throw new Error(
      `Invalid field 'mode': expected one of ${[...VALID_MODES].join(", ")}`,
    );
  }
  const diffFiles = assertNonNegativeInt(raw.diffFiles, "diffFiles");
  const diffLines = assertNonNegativeInt(raw.diffLines, "diffLines");
  const rounds =
    raw.rounds === undefined ? 1 : assertNonNegativeInt(raw.rounds, "rounds", 1);
  const verdict = assertNonEmptyString(raw.verdict, "verdict");
  if (!VALID_VERDICTS.has(verdict)) {
    throw new Error(
      `Invalid field 'verdict': expected one of ${[...VALID_VERDICTS].join(", ")}`,
    );
  }
  if (!Array.isArray(raw.perspectives) || raw.perspectives.length === 0) {
    throw new Error("Invalid field 'perspectives': expected non-empty array");
  }
  const perspectives = raw.perspectives.map((p, idx) => {
    if (!p || typeof p !== "object" || Array.isArray(p)) {
      throw new Error(`Invalid perspectives[${idx}]: expected object`);
    }
    const name = assertNonEmptyString(p.name, `perspectives[${idx}].name`);
    const found = normalizeSeverityCounts(
      p.found,
      `perspectives[${idx}].found`,
    );
    const fixed = normalizeSeverityCounts(
      p.fixed,
      `perspectives[${idx}].fixed`,
    );
    const dismissed = normalizeSeverityCounts(
      p.dismissed,
      `perspectives[${idx}].dismissed`,
    );
    const dismissReasons = normalizeDismissReasons(
      p.dismissReasons,
      `perspectives[${idx}].dismissReasons`,
    );
    return {
      name,
      found,
      fixed,
      dismissed,
      ...(dismissReasons ? { dismissReasons } : {}),
    };
  });

  const record = {
    schemaVersion: 1,
    type: "pre_pr_review",
    timestamp:
      typeof raw.timestamp === "string" && raw.timestamp.trim()
        ? raw.timestamp.trim()
        : new Date().toISOString(),
    repo,
    mode,
    diffFiles,
    diffLines,
    rounds,
    authorModel:
      typeof raw.authorModel === "string" && raw.authorModel.trim()
        ? raw.authorModel.trim()
        : "unknown",
    reviewerModel:
      typeof raw.reviewerModel === "string" && raw.reviewerModel.trim()
        ? raw.reviewerModel.trim()
        : "unknown",
    perspectives,
    verdict,
  };
  if (typeof raw.notes === "string" && raw.notes.trim().length > 0) {
    record.notes = raw.notes.trim();
  }
  return record;
}

function validateAndBuildEscape(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Escape payload must be a JSON object");
  }
  const repo = assertNonEmptyString(raw.repo, "repo");
  const source = assertNonEmptyString(raw.source, "source");
  if (!VALID_ESCAPE_SOURCES.has(source)) {
    throw new Error(
      `Invalid field 'source': expected one of ${[...VALID_ESCAPE_SOURCES].join(", ")}`,
    );
  }
  if (typeof raw.prePrReviewRan !== "boolean") {
    throw new Error("Invalid field 'prePrReviewRan': expected boolean");
  }
  const prePrMode = assertNonEmptyString(raw.prePrMode, "prePrMode");
  if (!VALID_ESCAPE_PRE_MODES.has(prePrMode)) {
    throw new Error(
      `Invalid field 'prePrMode': expected one of ${[...VALID_ESCAPE_PRE_MODES].join(", ")}`,
    );
  }
  if (!Array.isArray(raw.findings)) {
    throw new Error("Invalid field 'findings': expected array");
  }
  const findings = raw.findings.map((f, idx) => {
    if (!f || typeof f !== "object" || Array.isArray(f)) {
      throw new Error(`Invalid findings[${idx}]: expected object`);
    }
    const category = assertNonEmptyString(
      f.category,
      `findings[${idx}].category`,
    );
    const severity = assertNonEmptyString(
      f.severity,
      `findings[${idx}].severity`,
    );
    if (!VALID_SEVERITIES.has(severity)) {
      throw new Error(
        `Invalid findings[${idx}].severity: expected one of ${[...VALID_SEVERITIES].join(", ")}`,
      );
    }
    if (typeof f.accepted !== "boolean") {
      throw new Error(`Invalid findings[${idx}].accepted: expected boolean`);
    }
    const out = { category, severity, accepted: f.accepted };
    if (typeof f.abstractLesson === "string" && f.abstractLesson.trim()) {
      out.abstractLesson = f.abstractLesson.trim();
    }
    return out;
  });

  return {
    schemaVersion: 1,
    type: "escaped_defect",
    timestamp:
      typeof raw.timestamp === "string" && raw.timestamp.trim()
        ? raw.timestamp.trim()
        : new Date().toISOString(),
    repo,
    source,
    prePrReviewRan: raw.prePrReviewRan,
    prePrMode,
    authorModel:
      typeof raw.authorModel === "string" && raw.authorModel.trim()
        ? raw.authorModel.trim()
        : "unknown",
    reviewerModel:
      typeof raw.reviewerModel === "string" && raw.reviewerModel.trim()
        ? raw.reviewerModel.trim()
        : "unknown",
    findings,
  };
}

function appendRecord(record) {
  const { dir, telemetryFile } = getPaths();
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(telemetryFile, `${JSON.stringify(record)}\n`, "utf8");
  return telemetryFile;
}

function readAllLines() {
  const { telemetryFile } = getPaths();
  if (!fs.existsSync(telemetryFile)) {
    return [];
  }
  const content = fs.readFileSync(telemetryFile, "utf8");
  return content.split(/\r?\n/).filter((line) => line.trim().length > 0);
}

function parseLines(lines, offset = 0) {
  const records = [];
  let malformedLines = 0;
  for (let i = 0; i < lines.length; i += 1) {
    try {
      const parsed = JSON.parse(lines[i]);
      if (parsed && typeof parsed === "object") {
        records.push(parsed);
      } else {
        malformedLines += 1;
        console.error(
          `[telemetry] Warning: non-object JSON at line ${offset + i + 1}`,
        );
      }
    } catch (err) {
      malformedLines += 1;
      console.error(
        `[telemetry] Warning: malformed JSON at line ${offset + i + 1}: ${err.message}`,
      );
    }
  }
  return { records, malformedLines };
}

function readState() {
  const { stateFile } = getPaths();
  if (!fs.existsSync(stateFile)) {
    return {
      schemaVersion: 1,
      lastOptimizedAt: null,
      processedLineCount: 0,
      lastPrUrl: null,
      lastSummary: null,
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    return {
      schemaVersion: 1,
      lastOptimizedAt: parsed.lastOptimizedAt ?? null,
      processedLineCount:
        typeof parsed.processedLineCount === "number" &&
        parsed.processedLineCount >= 0
          ? parsed.processedLineCount
          : 0,
      lastPrUrl: parsed.lastPrUrl ?? null,
      lastSummary: parsed.lastSummary ?? null,
    };
  } catch (err) {
    console.error(
      `[telemetry] Warning: failed to parse optimizer_state.json (${err.message}); treating as empty`,
    );
    return {
      schemaVersion: 1,
      lastOptimizedAt: null,
      processedLineCount: 0,
      lastPrUrl: null,
      lastSummary: null,
    };
  }
}

function sumCounts(c) {
  return (c?.critical ?? 0) + (c?.important ?? 0) + (c?.minor ?? 0);
}

function roundNum(num, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(num * factor) / factor;
}

function aggregateRecords(records) {
  const reviews = records.filter((r) => r.type === "pre_pr_review");
  const escapes = records.filter((r) => r.type === "escaped_defect");

  const perspectiveMap = new Map();
  const modeMap = new Map();
  const modelMap = new Map();

  let totalFound = 0;
  let totalFixed = 0;
  let totalHighImpactFixed = 0;

  for (const r of reviews) {
    const mKey = r.mode || "unknown";
    if (!modeMap.has(mKey)) {
      modeMap.set(mKey, {
        runs: 0,
        totalDiffLines: 0,
        highImpactFixed: 0,
        fixedTotal: 0,
        escapedAccepted: 0,
      });
    }
    const modeEntry = modeMap.get(mKey);
    modeEntry.runs += 1;
    modeEntry.totalDiffLines += r.diffLines ?? 0;

    const modelKey = `${r.authorModel || "unknown"} -> ${r.reviewerModel || "unknown"}`;
    if (!modelMap.has(modelKey)) {
      modelMap.set(modelKey, {
        authorModel: r.authorModel || "unknown",
        reviewerModel: r.reviewerModel || "unknown",
        reviews: 0,
        foundTotal: 0,
        fixedTotal: 0,
        highImpactFixed: 0,
      });
    }
    const modelEntry = modelMap.get(modelKey);
    modelEntry.reviews += 1;

    for (const p of r.perspectives || []) {
      const pName = p.name || "unknown";
      if (!perspectiveMap.has(pName)) {
        perspectiveMap.set(pName, {
          runs: 0,
          found: { critical: 0, important: 0, minor: 0 },
          fixed: { critical: 0, important: 0, minor: 0 },
          dismissed: { critical: 0, important: 0, minor: 0 },
          dismissReasons: {
            false_positive: 0,
            nitpick: 0,
            out_of_scope: 0,
            intentional_design: 0,
          },
        });
      }
      const pEntry = perspectiveMap.get(pName);
      pEntry.runs += 1;
      for (const sev of ["critical", "important", "minor"]) {
        pEntry.found[sev] += p.found?.[sev] ?? 0;
        pEntry.fixed[sev] += p.fixed?.[sev] ?? 0;
        pEntry.dismissed[sev] += p.dismissed?.[sev] ?? 0;
      }
      if (p.dismissReasons) {
        for (const rk of Object.keys(pEntry.dismissReasons)) {
          pEntry.dismissReasons[rk] += p.dismissReasons[rk] ?? 0;
        }
      }

      const fSum = sumCounts(p.found);
      const fixSum = sumCounts(p.fixed);
      const hiFix = (p.fixed?.critical ?? 0) + (p.fixed?.important ?? 0);

      totalFound += fSum;
      totalFixed += fixSum;
      totalHighImpactFixed += hiFix;

      modeEntry.fixedTotal += fixSum;
      modeEntry.highImpactFixed += hiFix;

      modelEntry.foundTotal += fSum;
      modelEntry.fixedTotal += fixSum;
      modelEntry.highImpactFixed += hiFix;
    }
  }

  const escapedBySource = {};
  const escapedByCategory = {};
  let acceptedEscapes = 0;

  for (const e of escapes) {
    const src = e.source || "unknown";
    if (!escapedBySource[src]) {
      escapedBySource[src] = { total: 0, accepted: 0, rejected: 0 };
    }
    const eMode = e.prePrMode || "none";
    if (eMode !== "none") {
      if (!modeMap.has(eMode)) {
        modeMap.set(eMode, {
          runs: 0,
          totalDiffLines: 0,
          highImpactFixed: 0,
          fixedTotal: 0,
          escapedAccepted: 0,
        });
      }
    }

    for (const f of e.findings || []) {
      escapedBySource[src].total += 1;
      const cat = f.category || "other";
      if (!escapedByCategory[cat]) {
        escapedByCategory[cat] = {
          total: 0,
          accepted: 0,
          criticalAccepted: 0,
          importantAccepted: 0,
          lessons: [],
        };
      }
      escapedByCategory[cat].total += 1;
      if (f.accepted) {
        acceptedEscapes += 1;
        escapedBySource[src].accepted += 1;
        escapedByCategory[cat].accepted += 1;
        if (f.severity === "critical") {
          escapedByCategory[cat].criticalAccepted += 1;
        }
        if (f.severity === "important") {
          escapedByCategory[cat].importantAccepted += 1;
        }
        if (f.abstractLesson) {
          escapedByCategory[cat].lessons.push(f.abstractLesson);
        }
        if (eMode !== "none" && modeMap.has(eMode)) {
          modeMap.get(eMode).escapedAccepted += 1;
        }
      } else {
        escapedBySource[src].rejected += 1;
      }
    }
  }

  const byPerspective = {};
  for (const [name, p] of perspectiveMap.entries()) {
    const foundTotal = sumCounts(p.found);
    const fixedTotal = sumCounts(p.fixed);
    const dismissedTotal = sumCounts(p.dismissed);
    const highImpactFixed = p.fixed.critical + p.fixed.important;
    byPerspective[name] = {
      runs: p.runs,
      found: p.found,
      fixed: p.fixed,
      dismissed: p.dismissed,
      foundTotal,
      fixedTotal,
      dismissedTotal,
      precision: foundTotal > 0 ? roundNum(fixedTotal / foundTotal) : null,
      highImpactYield: p.runs > 0 ? roundNum(highImpactFixed / p.runs) : 0,
      highImpactFixed,
      dismissReasons: p.dismissReasons,
    };
  }

  const byMode = {};
  for (const [mode, m] of modeMap.entries()) {
    byMode[mode] = {
      runs: m.runs,
      avgDiffLines: m.runs > 0 ? roundNum(m.totalDiffLines / m.runs, 1) : 0,
      fixedTotal: m.fixedTotal,
      highImpactFixed: m.highImpactFixed,
      escapedAccepted: m.escapedAccepted,
    };
  }

  const byModel = {};
  for (const [k, m] of modelMap.entries()) {
    byModel[k] = {
      ...m,
      precision:
        m.foundTotal > 0 ? roundNum(m.fixedTotal / m.foundTotal) : null,
      highImpactYield:
        m.reviews > 0 ? roundNum(m.highImpactFixed / m.reviews) : 0,
    };
  }

  return {
    reviewCount: reviews.length,
    escapeCount: escapes.length,
    acceptedEscapes,
    totalFound,
    totalFixed,
    totalHighImpactFixed,
    overallPrecision:
      totalFound > 0 ? roundNum(totalFixed / totalFound) : null,
    byPerspective,
    byMode,
    byModel,
    escapedBySource,
    escapedByCategory,
  };
}

function buildRecommendations(targetAgg, targetRecords) {
  const pruneCandidates = [];
  for (const [name, stats] of Object.entries(targetAgg.byPerspective)) {
    if (
      stats.runs >= 5 &&
      stats.precision !== null &&
      stats.precision < 0.2 &&
      stats.highImpactFixed === 0
    ) {
      pruneCandidates.push({
        perspective: name,
        runs: stats.runs,
        foundTotal: stats.foundTotal,
        fixedTotal: stats.fixedTotal,
        precision: stats.precision,
        reason: "Low precision (<20%) across >=5 runs with 0 critical/important fixes",
      });
    }
  }

  const promoteCandidates = [];
  for (const [category, stats] of Object.entries(targetAgg.escapedByCategory)) {
    if (stats.accepted >= 2) {
      promoteCandidates.push({
        category,
        acceptedEscapes: stats.accepted,
        criticalAccepted: stats.criticalAccepted,
        importantAccepted: stats.importantAccepted,
        lessons: stats.lessons,
      });
    }
  }

  const thresholdSignals = [];
  const liteStats = targetAgg.byMode.lite;
  if (liteStats && liteStats.escapedAccepted >= 2) {
    thresholdSignals.push({
      signal: "lite_under_scoping",
      escapedAccepted: liteStats.escapedAccepted,
      suggestion:
        "Consider lowering Full mode threshold (fewer files/lines) because Lite mode missed >=2 accepted findings.",
    });
  }

  const smallFullZeroYield = targetRecords.filter((r) => {
    if (r.type !== "pre_pr_review" || r.mode !== "full") return false;
    if ((r.diffLines ?? 0) >= 200) return false;
    const fixed = (r.perspectives || []).reduce(
      (acc, p) => acc + sumCounts(p.fixed),
      0,
    );
    return fixed === 0;
  });
  if (smallFullZeroYield.length >= 2) {
    thresholdSignals.push({
      signal: "full_over_scoping",
      count: smallFullZeroYield.length,
      suggestion:
        "Consider raising Full mode threshold above 200 lines when no high-risk paths are touched.",
    });
  }

  return { pruneCandidates, promoteCandidates, thresholdSignals };
}

function computePeriodComparison(allRecords, windowDays) {
  const cutoff = Date.now() - windowDays * 24 * 60 * 60 * 1000;
  const recent = [];
  const older = [];
  for (const r of allRecords) {
    const ts = Date.parse(r.timestamp || "");
    if (!Number.isNaN(ts) && ts >= cutoff) {
      recent.push(r);
    } else {
      older.push(r);
    }
  }
  const recentAgg = aggregateRecords(recent);
  const olderAgg = aggregateRecords(older);
  return {
    windowDays,
    recent: {
      reviews: recentAgg.reviewCount,
      precision: recentAgg.overallPrecision,
      highImpactYield:
        recentAgg.reviewCount > 0
          ? roundNum(recentAgg.totalHighImpactFixed / recentAgg.reviewCount)
          : 0,
      acceptedEscapes: recentAgg.acceptedEscapes,
    },
    older: {
      reviews: olderAgg.reviewCount,
      precision: olderAgg.overallPrecision,
      highImpactYield:
        olderAgg.reviewCount > 0
          ? roundNum(olderAgg.totalHighImpactFixed / olderAgg.reviewCount)
          : 0,
      acceptedEscapes: olderAgg.acceptedEscapes,
    },
  };
}

function formatMarkdown(report) {
  const lines = [];
  lines.push("# Pre-PR Review Telemetry Report");
  lines.push("");
  lines.push(`- **Scope**: ${report.sinceLastOpt ? "Since last optimization" : "All time"}`);
  lines.push(`- **Last Optimized At**: ${report.state.lastOptimizedAt ?? "(never)"}`);
  lines.push(
    `- **Records (Total / New Reviews / New Accepted Escapes)**: ${report.totalRecords} / ${report.newReviewCount} / ${report.newAcceptedEscapes}`,
  );
  lines.push(
    `- **Should Optimize**: ${report.shouldOptimize ? "YES" : "NO"} (minNewReviews=${report.minNewReviews})`,
  );
  lines.push(
    `- **Overall Precision**: ${report.metrics.overallPrecision ?? "N/A"}`,
  );
  lines.push("");
  lines.push("## Perspectives");
  const pEntries = Object.entries(report.metrics.byPerspective);
  if (pEntries.length === 0) {
    lines.push("- (no review records)");
  } else {
    for (const [name, s] of pEntries) {
      lines.push(
        `- **${name}**: runs=${s.runs}, found=${s.foundTotal}, fixed=${s.fixedTotal}, precision=${s.precision ?? "N/A"}, highImpactYield=${s.highImpactYield}`,
      );
    }
  }
  lines.push("");
  lines.push("## Recommendations");
  lines.push(
    `- Prune candidates: ${report.recommendations.pruneCandidates.length}`,
  );
  lines.push(
    `- Promote candidates: ${report.recommendations.promoteCandidates.length}`,
  );
  lines.push(
    `- Threshold signals: ${report.recommendations.thresholdSignals.length}`,
  );
  return lines.join("\n");
}

function parseCliFlags(argv, booleanFlags) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      throw new Error(`Unexpected argument: ${arg}`);
    }
    const eqIdx = arg.indexOf("=");
    if (eqIdx !== -1) {
      const key = arg.slice(2, eqIdx);
      flags[key] = arg.slice(eqIdx + 1);
      continue;
    }
    const key = arg.slice(2);
    if (booleanFlags.has(key)) {
      flags[key] = true;
    } else {
      const val = argv[i + 1];
      if (val === undefined || val.startsWith("--")) {
        throw new Error(`Missing value for --${key}`);
      }
      flags[key] = val;
      i += 1;
    }
  }
  return flags;
}

function readJsonInput(flags) {
  let text;
  if (flags.stdin) {
    text = fs.readFileSync(0, "utf8");
  } else if (typeof flags.json === "string") {
    text = flags.json;
  } else {
    throw new Error("Provide either --json '<json>' or --stdin");
  }
  return JSON.parse(text);
}

function main() {
  const [, , subcommand, ...rest] = process.argv;
  if (!subcommand || subcommand === "--help" || subcommand === "-h") {
    console.log(
      "Usage: telemetry.mjs <record-review|record-escape|analyze|mark-optimized> [options]",
    );
    return;
  }

  const booleanFlags = new Set(["stdin", "strict", "since-last-opt"]);
  if (subcommand === "analyze") {
    booleanFlags.add("json");
  }
  const flags = parseCliFlags(rest, booleanFlags);
  const strict = Boolean(flags.strict);

  if (subcommand === "record-review") {
    const raw = readJsonInput(flags);
    const sanitized = sanitizePayload(raw, strict);
    const record = validateAndBuildReview(sanitized);
    const file = appendRecord(record);
    console.log(JSON.stringify({ ok: true, file, record }));
    return;
  }

  if (subcommand === "record-escape") {
    const raw = readJsonInput(flags);
    const sanitized = sanitizePayload(raw, strict);
    const record = validateAndBuildEscape(sanitized);
    const file = appendRecord(record);
    console.log(JSON.stringify({ ok: true, file, record }));
    return;
  }

  if (subcommand === "analyze") {
    const sinceLastOpt = Boolean(flags["since-last-opt"]);
    const windowDays =
      flags["window-days"] !== undefined ? Number(flags["window-days"]) : 30;
    const minNewReviews =
      flags["min-new-reviews"] !== undefined
        ? Number(flags["min-new-reviews"])
        : 5;
    if (!Number.isFinite(windowDays) || windowDays < 1) {
      throw new Error("Invalid --window-days");
    }
    if (!Number.isFinite(minNewReviews) || minNewReviews < 1) {
      throw new Error("Invalid --min-new-reviews");
    }

    const lines = readAllLines();
    const state = readState();
    const offset = Math.min(state.processedLineCount, lines.length);

    const allParsed = parseLines(lines, 0);
    const deltaParsed = parseLines(lines.slice(offset), offset);

    const allAgg = aggregateRecords(allParsed.records);
    const deltaAgg = aggregateRecords(deltaParsed.records);

    const targetRecords = sinceLastOpt ? deltaParsed.records : allParsed.records;
    const targetAgg = sinceLastOpt ? deltaAgg : allAgg;

    const newReviewCount = deltaAgg.reviewCount;
    const newAcceptedEscapes = deltaAgg.acceptedEscapes;
    const shouldOptimize =
      newReviewCount >= minNewReviews || newAcceptedEscapes >= 2;

    const report = {
      schemaVersion: 1,
      sinceLastOpt,
      minNewReviews,
      totalRecords: allParsed.records.length,
      totalReviews: allAgg.reviewCount,
      totalEscapes: allAgg.escapeCount,
      malformedLines: allParsed.malformedLines,
      newReviewCount,
      newAcceptedEscapes,
      shouldOptimize,
      state,
      metrics: targetAgg,
      periodComparison: computePeriodComparison(allParsed.records, windowDays),
      recommendations: buildRecommendations(targetAgg, targetRecords),
    };

    if (flags.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatMarkdown(report));
    }
    return;
  }

  if (subcommand === "mark-optimized") {
    const { dir, stateFile } = getPaths();
    const lines = readAllLines();
    const prev = readState();
    const prUrl =
      typeof flags["pr-url"] === "string"
        ? sanitizePayload(flags["pr-url"], strict)
        : prev.lastPrUrl;
    const summary =
      typeof flags.summary === "string"
        ? sanitizePayload(flags.summary, strict)
        : prev.lastSummary;

    const nextState = {
      schemaVersion: 1,
      lastOptimizedAt: new Date().toISOString(),
      processedLineCount: lines.length,
      lastPrUrl: prUrl ?? null,
      lastSummary: summary ?? null,
    };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      stateFile,
      `${JSON.stringify(nextState, null, 2)}\n`,
      "utf8",
    );
    console.log(JSON.stringify({ ok: true, stateFile, state: nextState }));
    return;
  }

  throw new Error(`Unknown subcommand: ${subcommand}`);
}

try {
  main();
} catch (err) {
  console.error(`[telemetry] Error: ${err.message}`);
  process.exitCode = 1;
}

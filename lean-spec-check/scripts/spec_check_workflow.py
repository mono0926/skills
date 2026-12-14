# spec_check_workflow.py: Antigravity `run_workflow` script for `lean-spec-check`.
# Adapted from kazunori279/agy-swarm-playbook (Apache License 2.0) for lightweight,
# human-in-the-loop review (no automatic PR/Issue publishing) and macOS/Linux portability.
#
# Usage via Antigravity `run_workflow`:
#   run_workflow(
#     ScriptPath="<skill-dir>/scripts/spec_check_workflow.py",
#     Description="Lean 4 spec check",
#     Args={
#       "mode": "standalone",        # "standalone" (default) or "worktree"
#       "config": ".agents/spec_check.md",
#       "sources": "",               # optional inline sources when config is absent
#       "out_of_scope": "",          # optional inline out-of-scope note
#       "out_dir": "",               # target directory for standalone mode
#       "dir": "spec/lean",          # target directory inside repo for worktree mode
#       "base": "HEAD",              # git base ref for worktree mode
#       "rounds": 3,                 # max build/gate retry rounds (>= 1)
#       "minutes": 25,               # per-round timeout in minutes (> 0)
#     },
#   )
#
# Primitives (`agent`, `log`, `phase`, `args`, `WORKSPACES`) are injected by `run_workflow`.
import asyncio
import hashlib
import json
import os
import pathlib
import re
import secrets
import shlex
import shutil
import subprocess
import tempfile
import time

REPO = pathlib.Path(WORKSPACES[0] if WORKSPACES else ".").resolve()
SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
GATE = SCRIPT_DIR / "lean_gate.sh"

MODE = str(args.get("mode", "standalone")).strip().lower()
if MODE not in ("standalone", "worktree"):
    raise SystemExit(f"invalid mode {MODE!r}: expected 'standalone' or 'worktree'")

CONFIG_REL = str(args.get("config", ".agents/spec_check.md")).strip()
CONFIG = (REPO / CONFIG_REL) if CONFIG_REL else None
ROUNDS = int(args.get("rounds", 3))
if ROUNDS < 1:
    raise SystemExit(f"invalid rounds {ROUNDS!r}: must be >= 1")
MINUTES = float(args.get("minutes", 25))
if MINUTES <= 0:
    raise SystemExit(f"invalid minutes {MINUTES!r}: must be > 0")
SECONDS = int(MINUTES * 60)
BASE = str(args.get("base", "HEAD")).strip() or "HEAD"
if BASE.startswith("-"):
    raise SystemExit(f"invalid base ref {BASE!r}: must not start with '-'")
DIR = str(args.get("dir", "spec/lean")).strip() or "spec/lean"
STAMP = f"{time.strftime('%Y%m%d-%H%M%S', time.gmtime())}-{secrets.token_hex(3)}"
BRANCH = f"spec-check-{STAMP}"

RESULT_SCHEMA = {
    "type": "object",
    "properties": {
        "gaps": {"type": "array", "items": {"type": "string"}},
        "assumptions": {"type": "array", "items": {"type": "string"}},
        "theorems": {"type": "integer"},
        "summary": {"type": "string"},
    },
    "required": ["gaps", "assumptions", "theorems", "summary"],
}


def run(*cmd, cwd=None, timeout=600):
    env = os.environ.copy()
    elan_bin = str(pathlib.Path.home() / ".elan" / "bin")
    env["PATH"] = f"{elan_bin}:{env.get('PATH', '')}"
    r = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=timeout,
        cwd=cwd or REPO,
        env=env,
    )
    return r.returncode, (r.stdout + r.stderr).strip()


def extract_section(text, name):
    m = re.search(rf"^## {re.escape(name)}\s*\n(.*?)(?=^## |\Z)", text, re.S | re.M)
    if not m:
        return ""
    return re.sub(r"<!--.*?-->", "", m.group(1), flags=re.S).strip()


def resolve_sources():
    inline_sources = str(args.get("sources", "")).strip()
    inline_oos = str(args.get("out_of_scope", "")).strip()
    if inline_sources:
        return inline_sources, inline_oos
    if CONFIG and CONFIG.is_file():
        text = CONFIG.read_text(encoding="utf-8")
        sources = extract_section(text, "Sources")
        if not sources:
            raise SystemExit(
                f"{CONFIG_REL} has an empty '## Sources' section (remove comments and list spec files)"
            )
        return sources, inline_oos or extract_section(text, "Out of scope")
    raise SystemExit(
        f"no sources provided: pass Args.sources or create {CONFIG_REL} with a '## Sources' section"
    )


def validate_repo_subdir(work_dir: pathlib.Path, rel_dir: str) -> pathlib.Path:
    p = pathlib.Path(rel_dir)
    if p.is_absolute() or ".." in p.parts:
        raise SystemExit(f"invalid dir {rel_dir!r}: must be a relative path inside the repository")
    resolved_work = work_dir.resolve()
    resolved_target = (resolved_work / p).resolve()
    if resolved_target == resolved_work or resolved_work not in resolved_target.parents:
        raise SystemExit(f"invalid dir {rel_dir!r}: escapes worktree root {resolved_work}")
    return resolved_target


def ensure_lake_gitignored(model_dir: pathlib.Path):
    ignore_path = model_dir / ".gitignore"
    current = ignore_path.read_text(encoding="utf-8") if ignore_path.exists() else ""
    lines = [ln.strip() for ln in current.splitlines()]
    if ".lake/" not in lines and ".lake" not in lines:
        prefix = "" if (not current or current.endswith("\n")) else "\n"
        ignore_path.write_text(current + prefix + ".lake/\n", encoding="utf-8")


def snapshot_git_repo_state(repo_dir: pathlib.Path):
    """Capture a fingerprint of HEAD + tracked & untracked state in REPO to detect standalone tampering."""
    code, _ = run("git", "rev-parse", "--is-inside-work-tree", cwd=repo_dir)
    if code != 0:
        return None
    c0, head_out = run("git", "rev-parse", "HEAD", cwd=repo_dir)
    c1, status_out = run("git", "status", "--porcelain=v1", cwd=repo_dir)
    c2, diff_out = run("git", "diff", "HEAD", cwd=repo_dir)
    if c0 != 0 or c1 != 0 or c2 != 0:
        return None
    digest = hashlib.sha256(
        (head_out + "\n---\n" + status_out + "\n---\n" + diff_out).encode("utf-8")
    ).hexdigest()
    return (head_out, status_out, digest)


def parse_verified_theorem_count(gate_output: str):
    m = re.search(r"ok\s+axioms of \d+ declarations \((\d+) theorems\)", gate_output)
    return int(m.group(1)) if m else None


def build_prompt(sources, scope_out, ref_root, work_dir, model_dir, existing, feedback, standalone):
    start = (
        f"{model_dir} already contains a Lean 4 model from an earlier check. Read it and "
        f"{model_dir}/GAPS.md first, then update the model for any spec changes. Keep every "
        "theorem that still holds; a theorem broken by a spec change is a new gap, never delete it silently."
        if existing
        else f"Create a Mathlib-free Lean 4 Lake project in {model_dir}: "
        "`lean-toolchain` matching `lean --version` (format `leanprover/lean4:vX.Y.Z`), "
        "`lakefile.toml` with package metadata, `defaultTargets = [\"Spec\"]`, and "
        '`[[lean_lib]]` using `roots = ["Spec"]` (omit `globs`; import any `Spec/*.lean` submodules from `Spec.lean`).'
    )
    if standalone:
        gate_cmd = f"bash {shlex.quote(str(GATE))} --standalone {shlex.quote(str(model_dir))}"
        scope_rule = f"Write files ONLY inside {model_dir}. Never modify any file in {ref_root}."
    else:
        gate_cmd = (
            f"cd {shlex.quote(str(work_dir))} && "
            f"bash {shlex.quote(str(GATE))} {shlex.quote(DIR)} {shlex.quote(BASE)}"
        )
        scope_rule = f"Change NO file outside {model_dir} (the gate verifies git diff against {BASE})."

    retry = (
        f"\n\nThe deterministic gate rejected the previous attempt:\n```\n{feedback}\n```\n"
        "Fix every reported failure directly. Never work around or weaken the gate."
        if feedback
        else ""
    )
    return f"""Lean 4 Spec Check: formalize the specification below and find contradictions or undecided gaps.

Repository root (read-only reference): {ref_root}
Target Lean model directory: {model_dir}

Read these sources in full (relative to {ref_root}):
{sources}

Out of scope (record in GAPS.md, do not model):
{scope_out or "Visual layout, wording, external I/O payloads, and non-deterministic AI answer quality."}

{start}

What to write under {model_dir}/:
1. Lean definitions modeling the rules. Quote the source path, line/section, and requirement in a comment above each definition.
   Where the spec decides a value, write a pure function. Where the spec does NOT decide, make the choice an explicit parameter tagged `-- GAP: <ID>` rather than guessing.
2. Three categories of theorems:
   - Safety / coherence / cross-document numeric consistency theorems.
   - Vacuity checks (non-triviality witnesses proving valid paths succeed and enumerated states are reachable, paired with Safety theorems).
   - Counterexample theorems (`∃ ...`) proving concrete cases where rules contradict or diverge.
3. `GAPS.md` with three mandatory sections:
   - `## Gaps` (`### <ID>: <title>` entries citing exact source lines, counterexample theorem name, and suggested resolution options)
   - `## Assumptions` (external assumptions outside Lean that implementation reviews/monitoring must verify)
   - `## Out of scope`

Hard constraints (enforced by `{gate_cmd}`):
- {scope_rule}
- No `sorry`, `sorryAx`, `admit`, `axiom`, `native_decide`, `implemented_by`, `extern`, `debug.*`, `skipKernelTC`, `#eval`, `macro`, `syntax`, `elab`, `initialize`, `@[init]`, `unsafe`, or `import Lean`.
- Import only `Init`, `Std`, and your own project modules.
- No `lakefile.lean`; only `lakefile.toml` with allowed keys and zero external packages.
- Verify `{gate_cmd}` exits 0 before calling `finish`.{retry}

Call `finish` with {{"gaps": [<gap headings>], "assumptions": [<external assumptions>], "theorems": <count>, "summary": "<one line>"}} within {SECONDS // 60} minutes."""


phase("Setup Lean spec check environment")
sources, scope_out = resolve_sources()
standalone = MODE == "standalone"
tmp_parent = None
worktree_created = False
repo_baseline_state = None

feedback, result, passed = "", {}, False
gate_output = ""
commit_info = None
verified_theorems = None

try:
    if standalone:
        out_dir_arg = str(args.get("out_dir", "")).strip()
        if out_dir_arg:
            model_dir = pathlib.Path(out_dir_arg).expanduser().resolve()
            model_dir.mkdir(parents=True, exist_ok=True)
        else:
            model_dir = pathlib.Path(tempfile.mkdtemp(prefix=f"lean-spec-check-{STAMP}-"))
        ref_root = REPO
        work_dir = model_dir
        repo_baseline_state = snapshot_git_repo_state(REPO)
        log(f"standalone mode in {model_dir}")
    else:
        # Validate DIR syntactically before creating any worktree or branch.
        rel_check = pathlib.Path(DIR)
        if rel_check.is_absolute() or ".." in rel_check.parts:
            raise SystemExit(f"invalid dir {DIR!r}: must be a relative path inside the repository")
        tmp_parent = pathlib.Path(tempfile.mkdtemp(prefix=f"lean-spec-check-{STAMP}-"))
        work_dir = tmp_parent / "worktree"
        code, out = run("git", "worktree", "add", "-q", "-b", BRANCH, str(work_dir), BASE)
        if code != 0:
            raise SystemExit(f"git worktree add failed: {out}")
        worktree_created = True
        ref_root = work_dir
        model_dir = validate_repo_subdir(work_dir, DIR)
        model_dir.mkdir(parents=True, exist_ok=True)
        ensure_lake_gitignored(model_dir)
        log(f"worktree mode in {work_dir} on branch {BRANCH}")

    for n in range(1, ROUNDS + 1):
        phase(f"Formalize and verify (round {n}/{ROUNDS})")
        existing = (model_dir / "lakefile.toml").is_file()
        try:
            result = await asyncio.wait_for(
                agent(
                    build_prompt(
                        sources,
                        scope_out,
                        ref_root,
                        work_dir,
                        model_dir,
                        existing,
                        feedback,
                        standalone,
                    ),
                    schema=RESULT_SCHEMA,
                    role=f"Lean Spec Check {n}",
                ),
                SECONDS + 60,
            )
        except Exception as e:
            result = {
                "gaps": [],
                "assumptions": [],
                "theorems": 0,
                "summary": f"ended early: {str(e)[:160]}",
            }

        if standalone:
            repo_after_state = snapshot_git_repo_state(REPO)
            if repo_baseline_state is not None and repo_after_state != repo_baseline_state:
                code = 1
                gate_output = (
                    "FAIL repository files in REPO were modified during standalone spec check "
                    "(never edit spec sources; write only inside model_dir)"
                )
            else:
                code, gate_output = run(
                    "bash", str(GATE), "--standalone", str(model_dir), cwd=REPO, timeout=1800
                )
        else:
            ensure_lake_gitignored(model_dir)
            code, gate_output = run("bash", str(GATE), DIR, BASE, cwd=work_dir, timeout=1800)

        log(f"round {n}: gate {'passed' if code == 0 else 'failed'}")
        if code == 0:
            verified_theorems = parse_verified_theorem_count(gate_output)
            if not standalone:
                add_code, add_out = run("git", "add", "-A", "--", DIR, cwd=work_dir)
                if add_code != 0:
                    feedback = f"git add failed: {add_out}"
                    gate_output = feedback
                    continue
                diff_idx_code, _ = run("git", "diff", "--cached", "--quiet", cwd=work_dir)
                if diff_idx_code == 0:
                    passed = True
                    _, commit_info = run("git", "log", "--oneline", "-1", BRANCH, cwd=work_dir)
                    break
                commit_code, commit_out = run(
                    "git",
                    "-c",
                    "commit.gpgsign=false",
                    "commit",
                    "-q",
                    "-m",
                    f"docs(spec): Lean 4 spec check ({len(result.get('gaps', []))} gaps)",
                    cwd=work_dir,
                )
                if commit_code != 0:
                    feedback = f"git commit failed: {commit_out}"
                    gate_output = feedback
                    log(f"round {n}: {feedback}")
                    continue
                _, commit_info = run("git", "log", "--oneline", "-1", BRANCH, cwd=work_dir)
            passed = True
            break
        feedback = gate_output[-3000:]
finally:
    if worktree_created:
        run("git", "worktree", "remove", "--force", str(work_dir), cwd=REPO)
        if not passed:
            run("git", "branch", "-D", BRANCH, cwd=REPO)
    if tmp_parent is not None:
        shutil.rmtree(tmp_parent, ignore_errors=True)

summary_payload = {
    "passed": passed,
    "mode": MODE,
    "model_dir": str(model_dir) if standalone else DIR,
    "branch": BRANCH if (passed and not standalone) else None,
    "commit": commit_info if (passed and not standalone) else None,
    "gaps": result.get("gaps", []),
    "assumptions": result.get("assumptions", []),
    "theorems": verified_theorems if verified_theorems is not None else 0,
    "summary": result.get("summary", ""),
    "gate": gate_output[-1500:],
}
print(json.dumps(summary_payload, ensure_ascii=False, indent=2))
summary_payload

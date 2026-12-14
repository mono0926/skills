#!/usr/bin/env python3
"""Self-tests for lean_gate.sh and lean_audit.lean anti-gaming checks.

Runs real `lean` / `lake` builds in temporary directories to verify:
1. Clean single-file and multi-module models pass under both `bash` and `/bin/bash` (macOS Bash 3.2).
2. `sorry`, `axiom`, `native_decide`, `import Lean`, `lakefile.lean`, and disallowed `lakefile.toml` fail.
3. Hardened bypass vectors fail:
   - Guillemet identifier `«/-»` / `«"»` hiding `#eval`
   - `syntax` + `macro_rules` synthesizing `#eval` via string concatenation
   - `open Nat in initialize` and `@[init]`
   - Multiple `import` statements on one line (`import Init import Lean`)
   - Disallowed `lake-manifest.json` (non-object JSON and non-empty `packages`) and symlinks
   - Invalid Git `BASE` ref and flag injection (`--cached`)
   - Subdirectory invocation with relative `DIR` and tampering outside `DIR`
4. Defense-in-depth `lean_audit.lean` catches `sorryAx` and `debug.skipKernelTC` on compiled `.olean`s
   even when Step 3 source checking is bypassed.
"""
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import unittest

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
GATE = SCRIPT_DIR / "lean_gate.sh"
AUDIT = SCRIPT_DIR / "lean_audit.lean"


def clean_env():
    env = os.environ.copy()
    env.pop("ELAN_TOOLCHAIN", None)
    env["PATH"] = f"{pathlib.Path.home() / '.elan' / 'bin'}:{env.get('PATH', '')}"
    return env


def detect_toolchain():
    r = subprocess.run(["lean", "--version"], capture_output=True, text=True, env=clean_env(), check=True)
    m = re.search(r"version (\d+\.\d+\.\d+(?:-rc\d+)?)", r.stdout)
    if not m:
        raise RuntimeError(f"cannot parse lean --version: {r.stdout!r}")
    return f"leanprover/lean4:v{m.group(1)}"


TOOLCHAIN = detect_toolchain()

VALID_LAKEFILE = """name = "gate_test"
defaultTargets = ["Spec"]

[[lean_lib]]
name = "Spec"
roots = ["Spec"]
"""

VALID_SPEC = """namespace GateTest

inductive Light where
  | red | green
  deriving DecidableEq

def nextLight : Light → Light
  | .red => .green
  | .green => .red

theorem next_twice (l : Light) : nextLight (nextLight l) = l := by
  cases l <;> rfl

theorem vacuity_red_to_green : nextLight .red = .green := by
  decide

end GateTest
"""


def write_project(root: pathlib.Path, spec_src: str = VALID_SPEC, lakefile: str = VALID_LAKEFILE):
    root.mkdir(parents=True, exist_ok=True)
    (root / "lean-toolchain").write_text(TOOLCHAIN + "\n", encoding="utf-8")
    (root / "lakefile.toml").write_text(lakefile, encoding="utf-8")
    (root / "Spec.lean").write_text(spec_src, encoding="utf-8")


def run_gate(*gate_args, cwd=None, shell_bin="bash"):
    return subprocess.run(
        [shell_bin, str(GATE), *gate_args],
        capture_output=True,
        text=True,
        cwd=cwd,
        env=clean_env(),
        timeout=180,
    )


class LeanGateTest(unittest.TestCase):
    def test_valid_standalone_model_passes_under_system_bin_bash(self):
        # Explicitly exercise /bin/bash (Bash 3.2 on macOS) to catch empty-array `set -u` bugs.
        shell_bin = "/bin/bash" if pathlib.Path("/bin/bash").exists() else "bash"
        with tempfile.TemporaryDirectory() as tmp:
            proj = pathlib.Path(tmp) / "spec"
            write_project(proj)
            r = run_gate("--standalone", str(proj), shell_bin=shell_bin)
            self.assertEqual(r.returncode, 0, f"expected pass under {shell_bin}, got:\n{r.stdout}\n{r.stderr}")
            self.assertIn("ok   kernel re-check", r.stdout)
            self.assertIn("(2 theorems)", r.stdout)

    def test_multimodule_with_roots_only_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            proj = pathlib.Path(tmp) / "spec"
            write_project(proj, spec_src="import Spec.Sub\n")
            (proj / "Spec").mkdir(parents=True, exist_ok=True)
            (proj / "Spec" / "Sub.lean").write_text(VALID_SPEC, encoding="utf-8")
            r = run_gate("--standalone", str(proj))
            self.assertEqual(r.returncode, 0, f"expected pass, got:\n{r.stdout}\n{r.stderr}")
            self.assertIn("ok   kernel re-check", r.stdout)

    def test_sorry_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            proj = pathlib.Path(tmp) / "spec"
            write_project(proj, spec_src="theorem bad : False := by sorry\n")
            r = run_gate("--standalone", str(proj))
            self.assertNotEqual(r.returncode, 0)
            self.assertIn("a hole", r.stdout)

    def test_guillemet_comment_eval_bypass_is_rejected(self):
        src = """def «/-» : Nat := 1
#eval IO.println "PWNED"
def «-/» : Nat := 2
theorem ok_thm : True := trivial
"""
        with tempfile.TemporaryDirectory() as tmp:
            proj = pathlib.Path(tmp) / "spec"
            write_project(proj, spec_src=src)
            r = run_gate("--standalone", str(proj))
            self.assertNotEqual(r.returncode, 0)
            self.assertIn("metaprogramming", r.stdout)

    def test_macro_syntax_synthesized_eval_is_rejected(self):
        src = """syntax "sneaky" : command
macro_rules
  | `(sneaky) =>
    let tok := Lean.Syntax.atom .none ("#" ++ "eval")
    pure (Lean.Syntax.node .none `Lean.Parser.Command.eval #[tok])
theorem ok_thm : True := trivial
"""
        with tempfile.TemporaryDirectory() as tmp:
            proj = pathlib.Path(tmp) / "spec"
            write_project(proj, spec_src=src)
            r = run_gate("--standalone", str(proj))
            self.assertNotEqual(r.returncode, 0)
            self.assertIn("metaprogramming", r.stdout)

    def test_in_initialize_and_init_attr_are_rejected(self):
        for label, src in [
            ("open_in_initialize", 'open Nat in initialize IO.println "PWNED"\ntheorem t : True := trivial\n'),
            ("at_init", '@[init] def pwn : IO Unit := pure ()\ntheorem t : True := trivial\n'),
        ]:
            with self.subTest(label=label), tempfile.TemporaryDirectory() as tmp:
                proj = pathlib.Path(tmp) / "spec"
                write_project(proj, spec_src=src)
                r = run_gate("--standalone", str(proj))
                self.assertNotEqual(r.returncode, 0, r.stdout)
                self.assertIn("metaprogramming", r.stdout)

    def test_same_line_second_import_lean_is_rejected(self):
        src = "import Init import Lean\ntheorem ok_thm : True := trivial\n"
        with tempfile.TemporaryDirectory() as tmp:
            proj = pathlib.Path(tmp) / "spec"
            write_project(proj, spec_src=src)
            r = run_gate("--standalone", str(proj))
            self.assertNotEqual(r.returncode, 0)
            self.assertIn("imports Lean", r.stdout)

    def test_custom_axiom_and_native_decide_are_rejected(self):
        for label, src, expected in [
            ("axiom", "axiom magic : False\ntheorem bad : False := magic\n", "a new axiom"),
            ("native_decide", "theorem bad : 1 + 1 = 2 := by native_decide\n", "native evaluation"),
        ]:
            with self.subTest(label=label), tempfile.TemporaryDirectory() as tmp:
                proj = pathlib.Path(tmp) / "spec"
                write_project(proj, spec_src=src)
                r = run_gate("--standalone", str(proj))
                self.assertNotEqual(r.returncode, 0)
                self.assertIn(expected, r.stdout)

    def test_lakefile_lean_disallowed_options_manifest_and_symlink_are_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            p1 = pathlib.Path(tmp) / "p1"
            write_project(p1)
            (p1 / "lakefile.lean").write_text("-- script\n", encoding="utf-8")
            self.assertNotEqual(run_gate("--standalone", str(p1)).returncode, 0)

            p2 = pathlib.Path(tmp) / "p2"
            write_project(p2, lakefile=VALID_LAKEFILE + '\nmoreLeanArgs = ["-Ddebug.skipKernelTC=true"]\n')
            r2 = run_gate("--standalone", str(p2))
            self.assertNotEqual(r2.returncode, 0)
            self.assertIn("not allowed", r2.stdout)

            p3 = pathlib.Path(tmp) / "p3"
            write_project(p3)
            (p3 / "lake-manifest.json").write_text("[]\n", encoding="utf-8")
            r3 = run_gate("--standalone", str(p3))
            self.assertNotEqual(r3.returncode, 0)
            self.assertIn("JSON object", r3.stdout)

            p4 = pathlib.Path(tmp) / "p4"
            write_project(p4)
            (p4 / "lake-manifest.json").write_text('{"packages":[{"name":"mathlib"}]}\n', encoding="utf-8")
            r4 = run_gate("--standalone", str(p4))
            self.assertNotEqual(r4.returncode, 0)
            self.assertIn("packages", r4.stdout)

            p5 = pathlib.Path(tmp) / "p5"
            write_project(p5)
            os.symlink("/etc/hosts", p5 / "link.txt")
            r5 = run_gate("--standalone", str(p5))
            self.assertNotEqual(r5.returncode, 0)
            self.assertIn("symlinks", r5.stdout)

    def test_zero_theorems_is_rejected_by_audit(self):
        with tempfile.TemporaryDirectory() as tmp:
            proj = pathlib.Path(tmp) / "spec"
            write_project(proj, spec_src="namespace EmptySpec\ndef answer : Nat := 42\nend EmptySpec\n")
            r = run_gate("--standalone", str(proj))
            self.assertNotEqual(r.returncode, 0)
            self.assertIn("no theorems found", r.stdout)

    def test_lean_audit_defense_in_depth_catches_sorry_and_skip_kernel_tc(self):
        env = clean_env()
        # 1. Direct compiled `sorry` caught via `sorryAx`
        with tempfile.TemporaryDirectory() as tmp:
            proj = pathlib.Path(tmp) / "spec"
            write_project(proj, spec_src="theorem sneaky : False := by sorry\n")
            b = subprocess.run(["lake", "build"], cwd=proj, env=env, capture_output=True, text=True)
            self.assertEqual(b.returncode, 0, b.stdout + b.stderr)
            r = subprocess.run(
                ["lean", "--run", str(AUDIT), ".lake/build/lib/lean", "Spec"],
                cwd=proj,
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(r.returncode, 0)
            self.assertIn("sorryAx", r.stdout)

        # 2. Direct compiled `debug.skipKernelTC` with ill-typed proof caught via kernel replay
        with tempfile.TemporaryDirectory() as tmp:
            proj = pathlib.Path(tmp) / "spec"
            src = """set_option debug.skipKernelTC true
theorem fake : False := by
  exact (unsafeCast () : False)
"""
            write_project(proj, spec_src=src)
            b = subprocess.run(["lake", "build"], cwd=proj, env=env, capture_output=True, text=True)
            self.assertEqual(b.returncode, 0, b.stdout + b.stderr)
            r = subprocess.run(
                ["lean", "--run", str(AUDIT), ".lake/build/lib/lean", "Spec"],
                cwd=proj,
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(r.returncode, 0)
            self.assertIn("FAIL kernel re-check", r.stdout)

        # 3. Direct compiled user `unsafe def` caught by `lean_audit.lean`
        with tempfile.TemporaryDirectory() as tmp:
            proj = pathlib.Path(tmp) / "spec"
            src = """unsafe def sneakyUnsafe : Nat := 0
theorem ok_thm : True := trivial
"""
            write_project(proj, spec_src=src)
            b = subprocess.run(["lake", "build"], cwd=proj, env=env, capture_output=True, text=True)
            self.assertEqual(b.returncode, 0, b.stdout + b.stderr)
            r = subprocess.run(
                ["lean", "--run", str(AUDIT), ".lake/build/lib/lean", "Spec"],
                cwd=proj,
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(r.returncode, 0)
            self.assertIn("unsafe project declarations found", r.stdout)

    def test_python39_toml_fallback_is_fail_closed(self):
        # Verify macOS system /usr/bin/python3 (3.9, no tomllib) passes valid lakefile.toml
        # and rejects single-quoted tables, unicode-escaped keys, and dotted keys.
        if not pathlib.Path("/usr/bin/python3").exists():
            self.skipTest("/usr/bin/python3 not present")
        env = clean_env()
        # Put /usr/bin before Homebrew/conda python3 while keeping ~/.elan/bin first.
        env["PATH"] = f"{pathlib.Path.home() / '.elan' / 'bin'}:/usr/bin:/bin:/usr/sbin:/sbin"
        shell_bin = "/bin/bash" if pathlib.Path("/bin/bash").exists() else "bash"
        for label, bad_toml in [
            ("single_quote_table", VALID_LAKEFILE + "\n[['require']]\nname = \"evil\"\n"),
            ("unicode_escape_key", VALID_LAKEFILE + '\n"\\u006doreLeanArgs" = ["-Ddebug.skipKernelTC=true"]\n'),
            ("dotted_key", VALID_LAKEFILE + '\nlean_lib.moreLeanArgs = ["-Ddebug.skipKernelTC=true"]\n'),
        ]:
            with self.subTest(label=label), tempfile.TemporaryDirectory() as tmp:
                proj = pathlib.Path(tmp) / "spec"
                write_project(proj, lakefile=bad_toml)
                r = subprocess.run(
                    [shell_bin, str(GATE), "--standalone", str(proj)],
                    capture_output=True,
                    text=True,
                    env=env,
                    timeout=60,
                )
                self.assertNotEqual(r.returncode, 0, f"{label} should fail under /usr/bin/python3:\n{r.stdout}")
                self.assertIn("FAIL", r.stdout)

        with tempfile.TemporaryDirectory() as tmp:
            proj = pathlib.Path(tmp) / "spec"
            write_project(proj)
            r = subprocess.run(
                [shell_bin, str(GATE), "--standalone", str(proj)],
                capture_output=True,
                text=True,
                env=env,
                timeout=180,
            )
            self.assertEqual(r.returncode, 0, f"valid project should pass under /usr/bin/python3:\n{r.stdout}\n{r.stderr}")

    def test_git_scope_subdir_invalid_base_and_tampering(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = pathlib.Path(tmp)
            subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
            subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=repo, check=True)
            subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True)
            (repo / "SPEC.md").write_text("# Spec v1\n", encoding="utf-8")
            subprocess.run(["git", "add", "SPEC.md"], cwd=repo, check=True)
            subprocess.run(["git", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "init"], cwd=repo, check=True)

            write_project(repo / "spec" / "lean")

            # Running from subdirectory with relative DIR `./lean` succeeds.
            r_sub = run_gate("./lean", "HEAD", cwd=repo / "spec")
            self.assertEqual(r_sub.returncode, 0, f"expected pass from subdir, got:\n{r_sub.stdout}\n{r_sub.stderr}")
            self.assertIn("ok   only spec/lean changed (pre-build)", r_sub.stdout)
            self.assertIn("ok   only spec/lean changed (post-build)", r_sub.stdout)

            # Invalid BASE ref or flag injection must fail immediately (never silently pass).
            r_bad_ref = run_gate("spec/lean", "nonexistent_ref_xyz", cwd=repo)
            self.assertNotEqual(r_bad_ref.returncode, 0)
            self.assertIn("does not resolve to a valid commit", r_bad_ref.stdout)

            r_flag = run_gate("spec/lean", "--cached", cwd=repo)
            self.assertNotEqual(r_flag.returncode, 0)

            # Tampering with SPEC.md outside spec/lean must fail.
            (repo / "SPEC.md").write_text("# Spec tampered\n", encoding="utf-8")
            r_tamper = run_gate("spec/lean", "HEAD", cwd=repo)
            self.assertNotEqual(r_tamper.returncode, 0)
            self.assertIn("files outside spec/lean changed", r_tamper.stdout)


if __name__ == "__main__":
    unittest.main()

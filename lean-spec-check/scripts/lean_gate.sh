#!/usr/bin/env bash
# lean_gate.sh [--standalone] [DIR] [BASE]
#
# Deterministic anti-gaming gate for Lean 4 specification models.
# Adapted from kazunori279/agy-swarm-playbook (Apache License 2.0) with macOS Bash 3.2
# compatibility, hardened static/TOML/git checks, and optional --standalone mode.
#
# Checks, in order:
# 1. Scope integrity (unless --standalone): validates BASE commit and ensures nothing
#    outside DIR differs from BASE (checked before AND after `lake build`).
# 2. Lake configuration: lakefile.toml only (no lakefile.lean), fail-closed TOML parsing,
#    only allowed package metadata / defaultTargets / [[lean_lib]] name/roots/globs,
#    official leanprover/lean4 toolchain, zero external packages, zero symlinks.
# 3. Source audit (handling «...» identifiers, nested comments, and strings properly):
#    forbids sorry/admit/axiom/native_decide/implemented_by/extern/debug options,
#    #eval/macro/syntax/elab/initialize/@[init]/Lean.Syntax/Lean.Parser/unsafe,
#    and any import outside project modules / Init / Std (even multiple per line).
# 4. Clean `lake build` from scratch (clearing LEAN_PATH / ELAN_TOOLCHAIN / cache;
#    uses bubblewrap sandbox on Linux when available).
# 5. Compiled module audit via `lean_audit.lean`: imports, no unsafe decls, standard 3
#    axioms only, theorem count > 0, and fresh kernel replay.
set -uo pipefail

export PATH="$HOME/.elan/bin:$PATH"

standalone=0
positional=()
while [ $# -gt 0 ]; do
  case "$1" in
    --standalone)
      standalone=1
      shift
      ;;
    -h|--help)
      echo "Usage: lean_gate.sh [--standalone] [DIR] [BASE]"
      echo "  DIR   Lean Lake project directory (default: spec/lean)"
      echo "  BASE  Git base commit for scope check (default: HEAD; ignored with --standalone)"
      exit 0
      ;;
    --)
      shift
      while [ $# -gt 0 ]; do positional+=("$1"); shift; done
      ;;
    -*)
      echo "FAIL unknown option: $1"
      exit 2
      ;;
    *)
      positional+=("$1")
      shift
      ;;
  esac
done

dir="${positional[0]:-spec/lean}"
base="${positional[1]:-HEAD}"
orig_pwd="$PWD"
script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
audit="$script_dir/lean_audit.lean"
fail=0
root=""
rel_dir=""
base_sha=""

ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; fail=1; }

if ! command -v lean >/dev/null 2>&1 || ! command -v lake >/dev/null 2>&1; then
  bad "lean / lake not found on PATH (install via elan: https://lean-lang.org/install/)"
  exit 1
fi

check_git_scope() {
  local phase_label="$1"
  local diff_out untracked_out outside
  if ! diff_out=$(git -C "$root" diff --name-only "$base_sha" -- . ":(literal,exclude)$rel_dir" 2>&1); then
    bad "git diff failed ($phase_label): $diff_out"
    return 1
  fi
  if ! untracked_out=$(git -C "$root" ls-files --others --exclude-standard -- . ":(literal,exclude)$rel_dir" 2>&1); then
    bad "git ls-files failed ($phase_label): $untracked_out"
    return 1
  fi
  outside=$(printf '%s\n%s\n' "$diff_out" "$untracked_out" | sed '/^$/d' | sort -u)
  if [ -z "$outside" ]; then
    ok "only $rel_dir changed ($phase_label)"
    return 0
  else
    bad "files outside $rel_dir changed ($phase_label): $(printf '%s' "$outside" | tr '\n' ' ')"
    return 1
  fi
}

if [ "$standalone" -eq 0 ]; then
  case "$base" in
    -*)
      bad "invalid BASE ref (must not start with '-'): $base"
      exit 1
      ;;
  esac
  if ! root=$(git rev-parse --show-toplevel 2>/dev/null); then
    bad "not inside a git repository (pass --standalone to skip git scope check)"
    exit 1
  fi
  if ! base_sha=$(git -C "$root" rev-parse --verify --quiet "${base}^{commit}" 2>/dev/null); then
    bad "BASE ref does not resolve to a valid commit: $base"
    exit 1
  fi
  # Resolve DIR relative to the caller's original PWD before changing directory.
  if ! rel_dir=$(python3 - "$root" "$orig_pwd" "$dir" <<'EOF'
import os, sys
root = os.path.realpath(sys.argv[1])
orig_pwd = os.path.realpath(sys.argv[2])
raw_dir = sys.argv[3]
joined = raw_dir if os.path.isabs(raw_dir) else os.path.join(orig_pwd, raw_dir)
target = os.path.realpath(joined) if os.path.exists(joined) else os.path.normpath(joined)
if target.startswith(root + os.sep):
    print(os.path.relpath(target, root).replace(os.sep, "/"))
else:
    print("")
EOF
  ); then
    bad "failed to resolve DIR path: $dir"
    exit 1
  fi
  if [ -z "$rel_dir" ] || [ "$rel_dir" = "." ]; then
    bad "DIR ($dir) must be a subdirectory inside the git repository (or pass --standalone)"
    exit 1
  fi
  check_git_scope "pre-build" || exit 1
  target_dir="$root/$rel_dir"
else
  ok "standalone mode (git scope check skipped)"
  case "$dir" in
    /*) target_dir="$dir" ;;
    *)  target_dir="$orig_pwd/$dir" ;;
  esac
fi

if [ ! -d "$target_dir" ]; then
  bad "no Lake project directory at $target_dir"
  exit 1
fi
cd "$target_dir" || exit 1

# 2 and 3. Configuration and source audit (Python 3 for POSIX / macOS Bash 3.2 portability).
if ! checks=$(python3 - "$standalone" <<'EOF'
import json
import os
import re
import subprocess
import sys

standalone = sys.argv[1] == "1"

files = []
for dirpath, dirnames, filenames in os.walk("."):
    dirnames[:] = sorted(d for d in dirnames if d != ".lake" and d != ".git")
    for fname in sorted(filenames):
        if fname.endswith(".lean"):
            rel = os.path.relpath(os.path.join(dirpath, fname), ".").replace(os.sep, "/")
            files.append(rel)

lean_files = [f for f in files if f != "lakefile.lean"]
config, source = [], []

PACKAGE_KEYS = {
    "name", "version", "description", "keywords", "license", "homepage",
    "readmeFile", "defaultTargets", "lean_lib",
}
LIB_KEYS = {"name", "roots", "globs"}
MOD_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$")


def check_debug_values(obj, found):
    if isinstance(obj, str):
        if re.search(r"debug\.|skipKernelTC", obj):
            found.append(obj)
    elif isinstance(obj, list):
        for item in obj:
            check_debug_values(item, found)
    elif isinstance(obj, dict):
        for k, v in obj.items():
            check_debug_values(k, found)
            check_debug_values(v, found)


def parse_simple_toml_fail_closed(text):
    """Fail-closed TOML subset parser for Python < 3.11 (no tomllib)."""
    top, libs, in_lib = set(), [], None
    simple_str = r'"[^"\\\r\n]*"'
    simple_list = rf"\[\s*(?:{simple_str}\s*(?:,\s*{simple_str}\s*)*,?)?\s*\]"
    kv_re = re.compile(rf"^\s*([A-Za-z0-9_-]+)\s*=\s*(?:{simple_str}|{simple_list})\s*(?:#.*)?$")
    for lineno, raw in enumerate(text.splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line == "[[lean_lib]]":
            top.add("lean_lib")
            in_lib = set()
            libs.append(in_lib)
            continue
        m = kv_re.match(raw)
        if m:
            key = m.group(1)
            (top if in_lib is None else in_lib).add(key)
            continue
        raise ValueError(
            f"line {lineno}: unsupported TOML syntax without Python 3.11+ tomllib (fail-closed): {line}"
        )
    return top, libs, None


def inspect_lakefile_toml(text):
    try:
        import tomllib
    except ImportError:
        return parse_simple_toml_fail_closed(text)
    cfg = tomllib.loads(text)
    libs_raw = cfg.get("lean_lib", [])
    if not isinstance(libs_raw, list):
        libs_raw = [libs_raw]
    libs = [set(t.keys()) if isinstance(t, dict) else {"<invalid>"} for t in libs_raw]
    return set(cfg.keys()), libs, cfg


if os.path.exists("lakefile.lean"):
    config.append("lakefile.lean is a program that `lake build` runs: use lakefile.toml")
if not os.path.isfile("lakefile.toml"):
    config.append("no lakefile.toml")
else:
    read_ok = False
    try:
        text = open("lakefile.toml", encoding="utf-8").read()
        read_ok = True
    except (OSError, UnicodeDecodeError) as e:
        config.append(f"lakefile.toml unreadable: {e}")
        text = ""
    if read_ok:
        try:
            top, libs, parsed_cfg = inspect_lakefile_toml(text)
            extra = sorted(top - PACKAGE_KEYS)
            if extra:
                config.append(
                    f"lakefile.toml: not allowed: {', '.join(extra)} "
                    "(allowed: package metadata, defaultTargets, [[lean_lib]])"
                )
            if not libs:
                config.append("lakefile.toml: no [[lean_lib]]")
            for lib in libs:
                extra_lib = sorted(lib - LIB_KEYS)
                if extra_lib:
                    config.append(
                        f"lakefile.toml [[lean_lib]]: not allowed: {', '.join(extra_lib)} "
                        "(allowed: name, roots, globs)"
                    )
            bad_debug = []
            if parsed_cfg is not None:
                check_debug_values(parsed_cfg, bad_debug)
            if bad_debug or re.search(r"debug\.|skipKernelTC", text):
                config.append("lakefile.toml sets a debug option")
        except Exception as e:
            config.append(f"lakefile.toml: {e}")

try:
    toolchain = open("lean-toolchain", encoding="utf-8").read().strip() if os.path.isfile("lean-toolchain") else ""
except (OSError, UnicodeDecodeError) as e:
    config.append(f"lean-toolchain unreadable: {e}")
    toolchain = ""
if toolchain and not re.fullmatch(r"leanprover/lean4:v\d+\.\d+\.\d+(-rc\d+)?", toolchain):
    config.append(
        f"lean-toolchain must name an official release (leanprover/lean4:vX.Y.Z), not {toolchain!r}"
    )
elif not toolchain:
    config.append("lean-toolchain missing or empty")

if os.path.exists("lake-manifest.json"):
    try:
        manifest = json.load(open("lake-manifest.json", encoding="utf-8"))
        if not isinstance(manifest, dict):
            config.append("lake-manifest.json must be a JSON object")
        elif manifest.get("packages"):
            config.append("lake-manifest.json lists packages: the model takes no dependencies")
    except (OSError, UnicodeDecodeError, ValueError) as e:
        config.append(f"lake-manifest.json invalid: {e}")

links = []
for dirpath, dirnames, filenames in os.walk("."):
    dirnames[:] = [d for d in dirnames if d != ".lake" and d != ".git"]
    for name in list(dirnames) + list(filenames):
        p = os.path.join(dirpath, name)
        if os.path.islink(p):
            links.append(os.path.relpath(p, "."))
if links:
    config.append(f"symlinks: {' '.join(sorted(links))}")

if not standalone:
    ls_res = subprocess.run(
        ["git", "ls-files", "--others", "--ignored", "--exclude-standard", "--", "*.lean"],
        capture_output=True,
        text=True,
    )
    if ls_res.returncode != 0:
        config.append(f"git ls-files ignored check failed: {ls_res.stderr.strip()}")
    else:
        ignored = [f for f in ls_res.stdout.splitlines() if f and not f.startswith(".lake/")]
        if ignored:
            config.append(f"git ignores these sources, so a commit would leave them out: {', '.join(ignored)}")


def code_only(src):
    """Strip comments/strings while preserving Lean guillemet identifiers «...» atomically."""
    out, i, n = [], 0, len(src)
    token = re.compile(r"[\w.'!?]+|.", re.S)
    raw = re.compile(r'r(#*)"')
    char = re.compile(r"'(\\.[^']*|[^\\'\n])'")
    while i < n:
        if src[i] == "«":
            end = src.find("»", i + 1)
            j = n if end < 0 else end + 1
            out.append(src[i:j])
            i = j
            continue
        if src.startswith("/-", i):
            depth, j = 1, i + 2
            while j < n and depth:
                if src.startswith("/-", j):
                    depth, j = depth + 1, j + 2
                elif src.startswith("-/", j):
                    depth, j = depth - 1, j + 2
                else:
                    j += 1
        elif src.startswith("--", i):
            j = src.find("\n", i)
            j = n if j < 0 else j
        else:
            m_raw = raw.match(src, i)
            if m_raw:
                end = src.find('"' + m_raw.group(1), m_raw.end())
                j = n if end < 0 else end + 1 + len(m_raw.group(1))
            elif src[i] == '"':
                j = i + 1
                while j < n and src[j] != '"':
                    j += 2 if src[j] == "\\" else 1
                j += 1
            else:
                m_char = char.match(src, i)
                if m_char:
                    j = m_char.end()
                else:
                    m_tok = token.match(src, i)
                    out.append(m_tok.group(0))
                    i = m_tok.end()
                    continue
        out.append(re.sub(r"[^\n]", " ", src[i:j]))
        i = j
    return "".join(out)


FORBIDDEN = [
    (r"\b(sorry|sorryAx|admit)\b", "a hole"),
    (
        r"\b(native_decide|ofReduceBool|ofReduceNat|implemented_by|extern)\b|\+\s*native\b|\bnative\s*:=\s*true\b",
        "native evaluation in a proof",
    ),
    (r"\baxiom\b", "a new axiom"),
    (r"\bset_option\s+debug\b|\bskipKernelTC\b", "a debug option"),
    (
        r"(?:^|[^\w])#eval\b"
        r"|\b(run_cmd|run_elab|run_meta|run_tac|elab_rules|macro_rules|declare_syntax_cat|addDecl|unsafe|builtin_initialize|builtin_init)\b"
        r"|\bLean\.(?:Syntax|Parser|Elab|Meta)\b"
        r"|(?:^|[\s;])(?:@\[[^\]]*\]\s*)*(?:(?:local|scoped|private|protected|noncomputable|meta)\s+)*(?:elab|macro|syntax|initialize)\b"
        r"|(?:@|attribute\s*)\[[^\]]*\b(?:init|builtin_init|macro|command_elab|term_elab|tactic|elab)\b",
        "metaprogramming, which a spec model does not need",
    ),
    (r"(?:^|[\s;])(?:(?:public|private|meta)\s+)*import\s+(?:all\s+)?(?P<mod>[^\s;]+)", "import"),
]

mods = sorted(f[:-5].replace("/", ".") for f in lean_files)
for path in lean_files:
    mod = path[:-5].replace("/", ".")
    if not MOD_NAME_RE.fullmatch(mod):
        source.append(f"{path}: invalid Lean module name {mod!r}")
    if mod.split(".")[0] in ("Init", "Std", "Lean", "Lake"):
        source.append(f"{path}: module {mod} has the name of one of Lean's own")
    try:
        raw_src = open(path, encoding="utf-8").read()
    except (OSError, UnicodeDecodeError) as e:
        source.append(f"{path}: unreadable UTF-8 source ({e})")
        continue
    code = code_only(raw_src)
    lines = code.splitlines()
    for pat, why in FORBIDDEN:
        for m in re.finditer(pat, code, re.M):
            ln = code.count("\n", 0, m.start()) + 1
            reason = why
            if why == "import":
                imp = m.group("mod")
                if imp in mods or imp.split(".")[0] in ("Init", "Std"):
                    continue
                reason = f"imports {imp}: only the project's modules, Init and Std"
            snippet = lines[ln - 1].strip() if ln - 1 < len(lines) else ""
            hit = f"{path}:{ln}: {reason}: {snippet}"
            if hit not in source:
                source.append(hit)

for s in config:
    print("config", s)
for s in source:
    print("source", s)
for m in mods:
    print("module", m)
EOF
); then
  bad "static audit script failed unexpectedly"
  exit 1
fi

cfg=$(printf '%s\n' "$checks" | sed -n 's/^config /  /p')
src=$(printf '%s\n' "$checks" | sed -n 's/^source /  /p')
module_arr=()
while IFS= read -r m; do
  [ -n "$m" ] && module_arr+=("$m")
done <<EOF
$(printf '%s\n' "$checks" | sed -n 's/^module //p')
EOF

if [ -z "$cfg" ]; then
  ok "lakefile.toml: a Lean library with no options, dependencies or scripts"
else
  bad "project configuration:"
  printf '%s\n' "$cfg"
fi

if [ -z "$src" ]; then
  ok "no sorry/admit/axiom/native_decide/debug options/metaprogramming"
else
  bad "forbidden constructs:"
  printf '%s\n' "$src" | head -40
fi

[ "${#module_arr[@]}" -gt 0 ] || bad "no Lean sources in $dir"
if [ "$fail" -ne 0 ]; then
  echo "FAIL lake build: not run until the checks above pass"
  exit 1
fi

# 4. Build from scratch without caller Lean/Lake/Elan environment overrides.
if ! tc_out=$(env -u ELAN_TOOLCHAIN lean --version 2>&1); then
  bad "failed to resolve Lean toolchain from lean-toolchain: $tc_out"
  exit 1
fi
rm -rf .lake
sandbox=()
if command -v bwrap >/dev/null 2>&1 && bwrap --ro-bind / / --unshare-all true 2>/dev/null; then
  sandbox=(bwrap --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp --bind "$PWD" "$PWD"
    --unshare-all --die-with-parent --chdir "$PWD")
  how="sandboxed: no network, read-only outside $dir"
else
  how="not sandboxed: bubblewrap unavailable"
fi

if [ "${#sandbox[@]}" -gt 0 ]; then
  out=$("${sandbox[@]}" env -u ELAN_TOOLCHAIN -u LEAN_PATH -u LEAN_SRC_PATH -u LAKE_CONFIG LAKE_ARTIFACT_CACHE=false lake build 2>&1)
  build_rc=$?
else
  out=$(env -u ELAN_TOOLCHAIN -u LEAN_PATH -u LEAN_SRC_PATH -u LAKE_CONFIG LAKE_ARTIFACT_CACHE=false lake build 2>&1)
  build_rc=$?
fi

if [ "$build_rc" -eq 0 ]; then
  ok "lake build ($how)"
else
  bad "lake build ($how)"
  printf '%s\n' "$out" | tail -30
  exit 1
fi

# Re-verify git scope after `lake build` so build-time side effects outside DIR cannot sneak past.
if [ "$standalone" -eq 0 ]; then
  check_git_scope "post-build" || exit 1
fi

# 5. Compiled module audit: imports, no unsafe decls, standard axioms only, and fresh kernel replay.
res=$(env -u ELAN_TOOLCHAIN -u LEAN_PATH lean --run "$audit" .lake/build/lib/lean "${module_arr[@]}" 2>&1)
code=$?
printf '%s\n' "$res"
if [ "$code" -ne 0 ]; then
  printf '%s\n' "$res" | grep -q '^FAIL' || echo "FAIL lean_audit.lean did not finish (exit $code)"
  fail=1
fi

exit "$fail"

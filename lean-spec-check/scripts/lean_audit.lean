/-
lean_audit.lean: Read-only audit of compiled Lean 4 modules (.olean) run by lean_gate.sh.
Adapted from kazunori279/agy-swarm-playbook (Apache License 2.0).

Usage (invoked by lean_gate.sh after `lake build`):
  lean --run lean_audit.lean <build-lib-dir> <module>...

Checks performed on the compiled environment (not source text):
1. Imports: every transitive dependency is either a project module or the toolchain's
   `Init` / `Std` library (blocking `import Lean` and metaprogramming escape hatches).
2. Axioms & Safety: every constant declared in project modules is safe (not `unsafe`)
   and depends exclusively on Lean's three standard axioms (`propext`, `Classical.choice`,
   `Quot.sound`), catching `sorryAx`, `Lean.ofReduceBool`, custom `axiom`, or hidden holes.
3. Kernel re-check: replays all project constants into a fresh base environment via
   Lean's kernel (`toKernelEnv.replay`), catching `debug.skipKernelTC` or bypassed checks.
-/
import Lean
open Lean

def allowedAxioms : List Name := [``propext, ``Classical.choice, ``Quot.sound]
def allowedRoots : List Name := [`Init, `Std]

unsafe def main (args : List String) : IO UInt32 := do
  let buildDir :: firstMod :: restMods := args
    | IO.eprintln "usage: lean_audit.lean <build lib dir> <module>..."
      return 2
  let mods := firstMod :: restMods
  let sysroot ← findSysroot
  let sysLib ← IO.FS.realPath (sysroot / "lib" / "lean")
  let buildDir ← IO.FS.realPath buildDir
  searchPathRef.set ((← getBuiltinSearchPath sysroot) ++ [buildDir])

  let mut failed := false
  let ok (s : String) := IO.println s!"ok   {s}"
  let bad (s : String) := IO.println s!"FAIL {s}"

  let mut missing := #[]
  for m in mods do
    let p ← findOLean m.toName
    unless ← p.pathExists do
      missing := missing.push m
  unless missing.isEmpty do
    bad s!"not built by `lake build` (add them to the library's roots or imports): {" ".intercalate missing.toList}"
    return 1

  let env ← importModules (mods.toArray.map fun m => { module := m.toName }) {}

  -- 1. Imports: only project modules, Init, and Std.
  let names := env.header.moduleNames
  let mut project : NameSet := {}
  for m in names do
    let p := (← IO.FS.realPath (← findOLean m)).toString
    if p.startsWith (buildDir.toString ++ "/") then
      project := project.insert m
  let mut outside := #[]
  for m in names, d in env.header.moduleData do
    if project.contains m then
      for i in d.imports do
        unless project.contains i.module || allowedRoots.contains i.module.getRoot do
          outside := outside.push s!"{i.module} (imported by {m})"
    else
      let p := (← IO.FS.realPath (← findOLean m)).toString
      unless allowedRoots.contains m.getRoot && p.startsWith (sysLib.toString ++ "/") do
        outside := outside.push s!"{m} ({p})"
  if outside.isEmpty then
    ok "imports: only the project's modules, Init and Std"
  else
    bad s!"imports outside Init and Std: {", ".intercalate outside.toList}"
    failed := true

  let moduleOf (c : Name) : Option Name :=
    (env.getModuleIdxFor? c).bind fun i => names[i.toNat]?
  let mut consts : Std.HashMap Name ConstantInfo := {}
  for (c, ci) in env.constants.map₁.toList do
    if (moduleOf c).any project.contains then
      consts := consts.insert c ci

  let inspectUserDecls : CoreM (Nat × Array String) :=
    consts.foldM (init := (0, #[])) fun (thmCount, unsafeNames) c ci => do
      let userName := privateToUserName c
      let isUserDecl := (← findDeclarationRanges? c).isSome && !userName.isInternalDetail
      if !isUserDecl then
        return (thmCount, unsafeNames)
      let nextThms := if ci matches .thmInfo _ then thmCount + 1 else thmCount
      let nextUnsafe := if ci.isUnsafe then unsafeNames.push s!"{userName}" else unsafeNames
      return (nextThms, nextUnsafe)
  let ((theorems, unsafeDecls), _) ← inspectUserDecls.toIO { fileName := "", fileMap := default } { env }

  if !unsafeDecls.isEmpty then
    bad s!"unsafe project declarations found: {", ".intercalate (unsafeDecls.qsort (· < ·) |>.toList.take 20)}"
    failed := true

  -- 2. Axioms: walk dependencies of every project constant.
  let mut via : NameMap Name := {}
  let mut todo := #[]
  for (c, _) in consts.toList do
    via := via.insert c c
    todo := todo.push c
  let mut badAxioms := #[]
  while h : todo.size > 0 do
    let c := todo.back
    todo := todo.pop
    let some ci := env.find? c
      | badAxioms := badAxioms.push s!"{via.getD c c} uses {c}, which is not in the environment"
        continue
    if ci matches .axiomInfo _ then
      unless allowedAxioms.contains c && !(moduleOf c).any project.contains do
        badAxioms := badAxioms.push s!"{privateToUserName (via.getD c c)} depends on {c}"
    for d in ci.getUsedConstantsAsSet do
      unless via.contains d do
        via := via.insert d (via.getD c c)
        todo := todo.push d

  if !badAxioms.isEmpty then
    bad "declarations depend on axioms other than propext, Classical.choice, Quot.sound:"
    for s in badAxioms.qsort (· < ·) |>.toList.take 20 do
      IO.println s!"  {s}"
    failed := true
  else if theorems == 0 then
    bad "no theorems found"
    failed := true
  else
    ok s!"axioms of {consts.size} declarations ({theorems} theorems): only propext, Classical.choice, Quot.sound"

  -- 3. Kernel re-check: replay every project constant into a fresh base environment.
  let mut base : Array Import := #[]
  for m in names, d in env.header.moduleData do
    if project.contains m then
      for i in d.imports do
        unless project.contains i.module || base.any (·.module == i.module) do
          base := base.push i
  try
    let baseEnv ← importModules base {}
    discard <| baseEnv.toKernelEnv.replay consts
    ok s!"kernel re-check of {consts.size} declarations"
  catch e =>
    bad s!"kernel re-check: {e}"
    failed := true

  return if failed then 1 else 0

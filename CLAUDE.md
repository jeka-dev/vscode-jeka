# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A VS Code extension (`jeka-dev.jeka`) integrating the [JeKa build tool](https://jeka.dev). It is the VS Code
counterpart of the IntelliJ plugin (https://github.com/jeka-dev/intellij-jeka), whose features it mirrors.
TypeScript, no runtime dependency, compiled with `tsc` only (no bundler).

## Commands

```bash
npm install
npm run compile                 # tsc -> out/
npm test                        # compile + node:test unit tests (out/test/core.test.js)
npx @vscode/vsce package        # builds the .vsix
```

F5 (`.vscode/launch.json`) launches an Extension Development Host.

Releases: set `version` in `package.json` and a `## <version>` section in `CHANGELOG.md`, commit, then push a
`v<version>` tag. `.github/workflows/release.yml` tests, packages, creates the GitHub release with the `.vsix`, and
publishes to the VS Code Marketplace and Open VSX if the `VSCE_PAT` / `OVSX_PAT` secrets are set.

## Architecture

Contributions (commands, views, menus, languages, settings, task type) are declared in `package.json`.
`src/extension.ts` wires everything.

The extension does not run JeKa in-process (the IntelliJ plugin uses `JkExternalToolApi` from jeka-core). Instead:

- `src/core/` is pure Node code, without `vscode` import, so it is unit-tested. It ports JeKa logic:
  - `properties.ts`: `jeka.properties` parsing and inheritance (mirrors `PropertiesHandler`: `_` keys local to a
    base, `+` keys appending to the parent value, `${}` interpolation, `jeka.root=true` stopping inheritance, the
    `jeka.local.properties` of the build root overriding, global properties as fallback; command
    shorthands exclude global properties as `JkExternalToolApi#getCmdShorthandsProperties` does).
  - `bases.ts`: base dir detection (`JkExternalToolApi#isJekaProject`) and `jeka.child-bases` (`RunbaseGraph`).
    A declared child base runs from its parent dir with `-cb=<relative path>` (ModulePathInfo of the IntelliJ plugin).
  - `kbeans.ts`: KBean naming (`KBean#name`, `KBean#nameMatches`), caches of `.jeka-work`
    (`jeka-kbean-classes.txt`, `kbeans-init.txt`), regex-based Java/Kotlin source parsing of local KBeans, and
    parsing of `jeka <class>: --doc-md` output for classpath KBeans.
  - `cli.ts`: locating the `jeka` script (setting, `jeka.distrib.location`, PATH, `~/.jeka/bin`, managed
    distributions in `<cache>/distributions/<version>`). `.ps1` scripts run through `powershell.exe -File`.
  - `eclipse.ts`: `.classpath`/`.project` for jeka-src only bases, which `eclipse: sync` leaves without classpath.
  - `bytecode.ts` (with `zip.ts`, a dependency-free jar reader): reads KBean class files of the KBean classpath
    (`.jeka-work/jeka-kbean-classpath.txt` + `jeka-src-classes`) to get `@JkSuggest` values, which have CLASS
    retention (`RuntimeInvisibleAnnotations`, invisible to reflection and absent from `--doc-md`), and enum
    constants, following field paths through field types, superclasses and `JkMultiValue` keys.
  - `depsFile.ts`: coordinates of `jeka.project.deps` (`JkDependenciesTxt`, `JkCoordinate#of`), checked against
    the `maven-metadata.xml` of the download repos by `src/depsDiagnostics.ts`.
  - `jekaVersions.ts`: names that depend on the JeKa version of a base. JeKa 0.12 renamed the `base` KBean
    `jekasrc` (`BaseKBean` → `JekasrcKBean`), `nodeJs` → `nodejs` (`@JkFormerNames`), and `--duration` →
    `--log-duration`. The version comes from `jeka.version`, else from the cached KBean classes. When it is unknown,
    the former names are used, because they work with both versions.
  - `depTree.ts`, `maven.ts`, `standardProperties.ts`, `keys.ts`, `templates.ts`.
- `src/workspace.ts`: model of the workspace bases, with caches invalidated by file watchers. Docs of classpath
  KBeans are computed by running JeKa (one at a time) and persisted in global storage.
- `src/runner.ts`: background runs (output channel `JeKa`) and terminal runs as `jeka` tasks with a
  `CustomExecution` pseudoterminal. Debug sets `JEKA_OPTS` to a JDWP agent, waits for "Listening for transport" in
  the output, then starts a `java` attach session (needs vscjava.vscode-java-debug).
- `src/sync.ts`: `eclipse: sync useVarPath=false` (absolute paths: VS Code has no `JEKA_USER_HOME` variable), retry
  with `--force`, then notifies the Java extension.
- `src/explorer.ts` (tree view), `codeLens.ts`, `completion.ts`, `propertiesFeatures.ts` (hover, definition,
  diagnostics), `scaffold.ts`, `distributions.ts`.

## Tests

Unit tests of `src/core` only, with `node:test`, in `test/core.test.ts`. Fixtures in `test/fixtures` are real JeKa
outputs (`--doc-md`, `depTreeAsXml`).

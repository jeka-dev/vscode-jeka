# JeKa for Visual Studio Code

[![VS Code Marketplace](https://img.shields.io/visual-studio-marketplace/v/jeka-dev.jeka?label=VS%20Code%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=jeka-dev.jeka)

Install it from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=jeka-dev.jeka).

VS Code extension for the [JeKa build tool](https://jeka.dev).
It lets you synchronize, explore, run, debug and scaffold JeKa projects without leaving the editor.

It is the VS Code counterpart of the [JeKa IntelliJ plugin](https://github.com/jeka-dev/intellij-jeka).

## Features

### JeKa explorer

The *JeKa* view, in the activity bar, shows each JeKa base of the workspace with:

* the commands declared as `jeka.cmd.*` in `jeka.properties`,
* the KBeans of the base, with their methods and fields (and the values set in `jeka.properties`): the default
  KBean, the KBeans of `jeka-src`, and the ones activated in `jeka.properties`. Other KBeans of the classpath are
  grouped under *Other KBeans*,
* the dependency trees: *compile*, *runtime* and *test* for project bases, *exported* and *full* for base ones,
* the child bases declared with `_jeka.child-bases`.

Click the ▶ or 🐞 buttons of a method or command to run or debug it. The context menu also offers to run with extra
arguments. Clicking an item opens its source: KBeans of `jeka-src`, but also of jeka-core and plugins (with their
inherited methods and fields), through the Java extension once the base is synced.

### Run and debug

* **Run** / **Debug** code lenses appear above KBean methods, in Java and Kotlin, and above `jeka.cmd.*` commands in
  `jeka.properties`.
* **JeKa: Run Command Line...** runs any JeKa command line, suggesting recent ones, commands and KBean methods.
* `jeka` tasks: commands and `project: build/pack/test` are available in *Terminal → Run Task*, and can be declared in
  `tasks.json`:

  ```json
  { "type": "jeka", "command": "project: build", "cwd": "${workspaceFolder}" }
  ```

Debugging starts JeKa with a JDWP agent (through `JEKA_OPTS`) and attaches the Java debugger as soon as the JVM
listens. It requires the [Debugger for Java](https://marketplace.visualstudio.com/items?itemName=vscjava.vscode-java-debug)
extension.

Child bases run from their parent base, with `-cb=<child path>`, as JeKa expects.

### Synchronization with the Java extension

**JeKa: Sync JeKa Changes** (editor and explorer context menus, explorer view) runs `jeka eclipse: sync`, so that the
[Language Support for Java](https://marketplace.visualstudio.com/items?itemName=redhat.java) extension gets the
dependencies and source folders computed by JeKa (`.classpath` and `.project` files).

* Dependency paths are written as absolute paths (`useVarPath=false`), as VS Code doesn't know the `JEKA_USER_HOME`
  Eclipse variable.
* For bases whose code lies in `jeka-src` only (no `project` KBean), JeKa doesn't write a `.classpath`: the
  extension writes one from the jeka-src classpath computed by JeKa.
* When `jeka.properties`, `jeka.project.deps` or a `@JkDep` of `jeka-src` changes, a sync button
  appears in the editor title bar and in the status bar.
* **JeKa: Sync All JeKa Bases** synchronizes every base.
* As in the IntelliJ plugin, a failed sync is retried once with `--force`.

Set `jeka.sync.ide` to `intellij` to generate `.iml` files instead, or to `none`.

### Code completion and navigation

* **`jeka.properties`**: standard properties, KBean activation (`@project=on`), KBean fields
  (`@project.pack.jarType=`), and values: dependency coordinates and versions (`jeka.classpath`,
  `@project.dependencies.compile`...), booleans, Java versions and distributions, JeKa versions, KBean names.
  Values declared with `@JkSuggest` or `@JkDepSuggest` on KBean fields, and enum constants, are suggested too: they
  are read from the bytecode of the KBean classpath.
* **`jeka.project.deps`**: sections (`[compile]`, `[test]`...), group ids, artifact ids and
  versions.
* **Java and Kotlin code**: coordinates in `@JkDep("...")`, and in dependency calls
  (`.add("...")`) of `jeka-src`.
* Hover on `jeka.properties` keys shows the documentation of KBeans, fields and standard properties.
  *Go to Definition* on `@kbean.field` keys opens the field, in local KBeans or, through the Java extension, in
  KBeans of jeka-core and plugins.
* Keys matching no field of a known KBean are flagged.
* In `jeka.project.deps`, modules and versions not found in the download repositories are underlined as errors
  (setting `jeka.diagnostics.unresolvedDependencies`).

Group and artifact ids are searched in Maven Central. Versions are read from the `maven-metadata.xml` of the
repositories of `jeka.repos.download` (Maven Central by default).

Syntax highlighting is provided for `jeka.properties` and dependency files.

### Scaffolding

**JeKa: Scaffold...** (also in the context menu of folders) creates a JeKa base from a template: Java project,
Spring Boot project, application in jeka-src, script, script for a Maven or Gradle project, JeKa plugin. Templates
can be added with the `jeka.scaffold.templates` setting.

### No JeKa installation needed

The extension uses, in this order:

1. the script set in `jeka.executablePath`,
2. the distribution of `jeka.distrib.location`, if set in `jeka.properties`,
3. the `jeka` script found on `PATH` (`jeka.ps1` or `jeka.bat` on Windows),
4. `~/.jeka/bin/jeka`,
5. a distribution installed with **JeKa: Install a JeKa Distribution...**, in JeKa's cache dir
   (`~/.jeka/cache/distributions/<version>`, shared with the IntelliJ plugin).

Set `jeka.jdkHome` to run JeKa with a specific JDK (passed as `JEKA_JDK_HOME`).

## How KBeans are discovered

The extension doesn't run JeKa to display the explorer:

* KBeans of `jeka-src` (and of `src`) are read from their Java or Kotlin source.
* KBeans of the classpath are listed from the cache JeKa writes in `.jeka-work` when it runs. Their methods and
  fields are read from `jeka <KBean class>: --doc-md`, computed on demand and cached.

So run any JeKa command (or a sync) once to see the KBeans of the classpath.

## Settings

| Setting | Description |
|---|---|
| `jeka.executablePath` | `jeka` script to use. |
| `jeka.distributionVersion` | Version of the managed distribution to use when no script is found. |
| `jeka.jdkHome` | JDK running JeKa (`JEKA_JDK_HOME`). |
| `jeka.extraOptions` | Options appended to every JeKa command, e.g. `--verbose`. |
| `jeka.sync.ide` | `eclipse` (default), `intellij` or `none`. |
| `jeka.sync.onOpen` | Sync never-synchronized bases when the workspace opens. |
| `jeka.sync.notifyOnChange` | Show the sync button when JeKa files change. |
| `jeka.completion.remote` | Query Maven repositories for completion. |
| `jeka.completion.searchUrl` | Maven Central search API URL. |
| `jeka.scaffold.templates` | Extra scaffold templates. |
| `jeka.diagnostics.unresolvedKBeanProperties` | Flag unknown `@kbean.field` keys. |

## How to build

Requires Node.js 18 or later.

```bash
npm install
npm run compile      # compiles to out/
npm test             # unit tests of the core logic (node:test)
npx @vscode/vsce package   # builds jeka-<version>.vsix
```

Press F5 in VS Code to launch an Extension Development Host with the extension.

## Resources

* [JeKa documentation](https://jeka-dev.github.io/jeka/)
* [JeKa IntelliJ plugin](https://github.com/jeka-dev/intellij-jeka)

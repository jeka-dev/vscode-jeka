# Changelog

## Unreleased

Support of JeKa 0.12.0. Bases on JeKa 0.11 keep working.

* The `base` KBean, renamed `jekasrc` in JeKa 0.12, is recognized under both names (`JekasrcKBean` and `BaseKBean`).
  The jeka-src dependency tree runs `jekasrc: depTreeAsXml` on 0.12 bases, and sync uses `--log-duration`. The
  version comes from `jeka.version`, else from the KBeans of the last run. When it is unknown, the former names are
  used: JeKa 0.12 still accepts them.
* The former KBean names `base` and `nodeJs` still resolve in `jeka.properties` (hover, navigation, field checks). On
  0.12 bases they are flagged as deprecated, in `@bean` keys, `jeka.kbean.default` and `bean:` tokens of commands,
  with a quick fix to the new name.
* Scaffolding runs the picked JeKa version (`-Djeka.version`), so the generated code matches it, and uses
  `jekasrc: scaffold` from 0.12 on. Custom templates can use the `${jekasrc}` token.
* `jeka.root=true` stops the inheritance of `jeka.properties` from parent directories, as in JeKa 0.12.
* The `jeka.local.properties` of the build root overrides the `jeka.properties` values, and gets syntax coloring.
* `jeka.root` is suggested in `jeka.properties`. The description of `jeka.dep.engine` now gives `native` as the
  default.

## 0.1.0

First version, ported from the features of the JeKa IntelliJ plugin:

* JeKa explorer: commands, KBeans with methods and fields, child bases, and dependency trees with the labels and
  tooltips of the IntelliJ plugin, including the jeka-src dependencies of projects.
* Navigation to the sources of KBeans, methods and fields from the explorer and from `jeka.properties`, including
  KBeans of jeka-core and plugins (through the Java extension).
* Run and debug KBean methods and commands from code lenses, the explorer, tasks and a command line prompt.
* Synchronization with the Java extension, through `eclipse: sync`, with a `.classpath` written for jeka-src only
  bases, and an offer to clean the Java workspace after the first sync.
* Syntax coloring and file icons for `jeka.properties` and `jeka.project.deps`.
* Completion in `jeka.properties`: standard properties, KBean keys, and values suggested by `@JkSuggest`,
  `@JkDepSuggest` and enums, read from the bytecode of the KBean classpath.
* Completion of dependency coordinates and versions in `jeka.properties`, `jeka.project.deps` and `@JkDep`,
  from Maven Central and the download repositories.
* Diagnostics: unknown KBean fields in `jeka.properties`, and modules or versions of `jeka.project.deps` not found
  in the download repositories.
* Hover documentation in `jeka.properties`.
* Scaffolding from templates.
* Installation of JeKa distributions.
* Restricted Mode support: JeKa runs only once the workspace is trusted.
* Names removed after JeKa 0.11.74 are not recognized: `dependencies.txt` (use `jeka.project.deps`),
  `@JkInjectClasspath` (use `@JkDep`) and the `jeka.inject.classpath` property (use `jeka.classpath`).

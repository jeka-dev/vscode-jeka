# Changelog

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

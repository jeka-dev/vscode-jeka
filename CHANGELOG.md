# Changelog

## Unreleased

* The names JeKa no longer reads after 0.11.74 are no longer recognized: `dependencies.txt` (use `jeka.project.deps`),
  `@JkInjectClasspath` (use `@JkDep`) and the `jeka.inject.classpath` property (use `jeka.classpath`).

## 0.1.0

First version, ported from the features of the JeKa IntelliJ plugin:

* JeKa explorer: commands, KBeans with methods and fields, dependency trees, child bases.
* Run and debug KBean methods and commands from code lenses, the explorer, tasks and a command line prompt.
* Synchronization with the Java extension, through `eclipse: sync`, with a `.classpath` written for jeka-src only bases.
* Completion of `jeka.properties`, `jeka.project.deps`, `dependencies.txt` and `@JkDep` coordinates.
* Hover, go-to-definition and diagnostics in `jeka.properties`.
* Scaffolding from templates.
* Installation of JeKa distributions.

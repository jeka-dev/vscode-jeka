Manages the build and execution of a JVM project.


It contains all information and methods for resolving dependencies, compiling, testing and packaging as JARs.



|KBean Initialisation  |
|--------|
|Applies the specified configuration to the underlying `JkProject` instance. |


**This KBean exposes the following fields:**

|Field  |Description  |
|-------|-------------|
|version [String] |Version of the project. Can be used by a CI/CD tool to inject version. |
|moduleId [String] |Module id of the project. Only needed if the project is published on a Maven repository. |
|sourceEncoding [String] |The encoding format used for handling source files within the project. |
|javaVersion [String] |Specifies the Java version used to compile and run the project. By default, this is the same as the version used to run Jeka. |
|pack.jarType [enum:JkProjectPackaging$JarType] |Type of jar to produce for the main artifact. |
|pack.shadeJarClassifier [String] |If not blank, the project will produce an extra shade jar having the specified classifier name.<br/>A shade Jar embeds classes coming from dependency jars. The dependency class packages are relocated to avoid potential collisions with other jar present in the classpath. |
|pack.mainClass [String] |Main class name to include in Manifest. |
|pack.detectMainClass [boolean] |If true and no mainClass specified, it will be detected and added to the Manifest. |
|pack.javadocOptions [String] |Options to pass to javadoc tool when invoked. e.g '--notimestamp -doctitle "My Project API"'. |
|run.jvmOptions [String] |JVM options to use when running generated jar. |
|run.programArgs [String] |Program arguments to use when running generated jar. |
|run.useRuntimeDepsForClasspath [boolean] |If true, the resolved runbase classpath will be used when running the generated jar. If the generated jar is a Uber jar or contains all the needed dependencies, leave it to 'false'. |
|dependencies.compile [String] |Comma separated compile dependencies to include at scaffold time. |
|dependencies.runtime [String] |Comma separated runtime dependencies to include at scaffold time. |
|dependencies.test [String] |Comma separated test dependencies to include at scaffold time. |
|test.includePatterns [String] |Space-separated string to filter the test class names to run. Use regex patterns like '.*', '.*Test', '.*IT', or 'ac.me.MyTest'. |
|test.skip [boolean] |If true, tests are not run. |
|test.fork [boolean] |If true, tests are executed in a forked process, running on the JDK of the project Java version. Otherwise, they are executed in the JeKa process. |
|test.jvmOptions [String] |Argument passed to the JVM if tests are executed in a forked process (example -Xms2G -Xmx2G). |
|test.progress [enum:JkTestProcessor$JkProgressStyle] |The style to use to show test execution progress. |
|scaffold.generateLibsFolders [boolean] |Generate libs sub-folders for hosting local libraries. |
|scaffold.kind [enum:JkProjectScaffold$Kind] |The template used for scaffolding the build class. |
|scaffold.jekaVersion [String] |Set a specific jeka.version to include in jeka.properties. NO: no jeka.version specified, [EMPTY]: last version found in Maven Central. |
|scaffold.jekaLocation [String] |Set a specific jeka.distrib.location to include in jeka.properties. |
|scaffold.jekaDistribRepo [String] |Set a specific jeka.distrib.repo to include in jeka.properties. |
|scaffold.extraJekaProps [String] |Coma separated string representing properties to add to jeka.properties. If this file already exists, they are appended to it, except the ones already declared. |
|scaffold.rawJekaPropsContentPath [Path] |Set the path of a file containing the exact content of the jeka.properties file to generate.<br/>An existing jeka.properties file is kept as is.<br/>If this field is set, all others related to jeka.properties generation are ignored. |
|layout.style [enum:JkCompileLayout$Style] |Style of directory source structure (src/main/java or just src). |
|layout.mixSourcesAndResources [boolean] |If true, Resource files are located in same folder than Java code. |
|compilation.fork [boolean] |Specify whether to fork the compilation process. |
|compilation.javaVersion [String] |Deprecated: use 'javaVersion' instead. The target JVM version for compiled files. |
|compilation.compilerOptions [String] |Extra arguments to be passed to the compiler (example -Xlint:unchecked). |
|compilation.addCompilerModuleExportOptions [boolean] |If true, compiler module export options will be added to the compiler classpath, allowing for better compile plugin compatibility. |
|outputFile [Path] |The output file for the xml dependency description. |
|scope [enum:ProjectKBean$DepScope] |Combine with `depTree` to narrow the dependency analysis. |
|gitVersioning.enable [boolean] |If true, the version is computed from the current Git branch/tag. |
|gitVersioning.tagPrefix [String] |Some prefer to prefix version tags like 'v1.3.1' instead of simply using '1.3.1'. In such cases, this value can be set to 'v' or any other chosen prefix. |


**This KBean exposes the following methods:**

|Method  |Description  |
|--------|-------------|
|build |Runs a full build: cleans, compiles, tests, packs, checks quality and runs end-to-end tests. |
|checkQuality |Runs the quality checkers. |
|clean |Deletes the content of jeka-output directory and might execute extra clean actions. |
|compile |Performs compilation and resource processing. |
|depTree |Displays resolved dependency trees on console. Combine with 'scope' to narrow analysis. |
|depTreeAsXml |Displays resolved dependency trees as xml, on console. |
|e2eTest |Runs the registered end-to-end tests. |
|generateSources |Generates sources. |
|info |Displays information about the Java project to build. |
|pack |Generates artifacts based on 'pack' options. Creates a single JAR by default. Does not run tests: use 'test pack' or 'build' for that. |
|runJar |Runs the generated jar. |
|runMain |Runs the compiled classes. |
|scaffold |Scaffolds a JeKa project skeleton in working directory. |
|test |Compiles and run tests defined within the project (typically Junit tests). |


import * as assert from 'assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, it } from 'node:test';
import { childBaseDirs, findBaseDirs, isJekaBase, locate, looksLikeProject } from '../src/core/bases';
import {
    ClassFinder, classOfDescriptor, dependencySuggestion, kbeanClasspath, parseClassFile, suggestedKeys,
    suggestedValues, suggestOf, typeArgument,
} from '../src/core/bytecode';
import { readZipEntry } from '../src/core/zip';
import { formatCommandLine, parseCommandLine, spawnSpec } from '../src/core/cli';
import {
    dependenciesFromClasspath, dependenciesTooltip, dependencyDescription, dependencyLabel, hasBaseDepTreeAsXml,
    parseDependencyTrees, purposeDisplay, withJekaSrcPurpose,
} from '../src/core/depTree';
import { matchField, parseKBeanKey } from '../src/core/keys';
import {
    BASE_KBEAN, isJeka012, isJekaVersionAtLeast, JEKASRC_KBEAN, jekaNames, kbeanFormerNames,
} from '../src/core/jekaVersions';
import {
    extractJkDoc, findKBeanClass, kbeanName, kbeanNameMatches, kbeanNameOrFormerNameMatches, parseDocMd, parseJavaSource, parseKotlinSource, readInitKBeans,
    selectKBeans, splitClassName,
} from '../src/core/kbeans';
import { compareVersions, downloadRepos, findGroupModules, findVersions, moduleVersions, searchModules } from '../src/core/maven';
import { isPlainVersion, parseDepsCoordinates } from '../src/core/depsFile';
import {
    cmdShorthands, interpolate, JekaProperties, kbeansDeclaredInProperties, parsePropertyEntries, parseProperties,
    buildRoot, readBaseProperties,
} from '../src/core/properties';
import { findStandardProperty, isCoordinatesKey } from '../src/core/standardProperties';
import { BUILTIN_TEMPLATES, resolveTemplateArgs } from '../src/core/templates';
import { completeJekaSrcEclipseFiles, hasJekaClasspath, JAVA_NATURE, readJekaSrcClasspath } from '../src/core/eclipse';

const FIXTURES = path.join(__dirname, '..', '..', 'test', 'fixtures');

function tempDir(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-jeka-test-'));
}

function write(file: string, content = '') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}

describe('bytecode', () => {

    // Compiled from test/fixtures/bytecode-src, with stubs of JkSuggest and JkMultiValue
    const JAR = path.join(FIXTURES, 'sample-kbeans.jar');
    const KBEAN = 'sample.SampleKBean';

    it('reads jar entries and class files', () => {
        const bytes = readZipEntry(JAR, 'sample/SampleKBean.class')!;
        const cls = parseClassFile(bytes);
        assert.equal(cls.name, 'sample/SampleKBean');
        assert.equal(cls.superName, 'sample/BaseBean');
        const javaVersion = cls.fields.find(f => f.name === 'javaVersion')!;
        assert.equal(javaVersion.descriptor, 'Ljava/lang/String;');
        assert.deepEqual(suggestOf(javaVersion, 'value'), ['17', '21', '25']);
        assert.equal(cls.fields.find(f => f.name === 'modes')!.signature,
            'Ldev/jeka/core/tool/JkMultiValue<Lsample/SampleKBean$Mode;>;');
        assert.equal(readZipEntry(JAR, 'missing/Missing.class'), undefined);
        assert.equal(readZipEntry(path.join(FIXTURES, 'no-such.jar'), 'a.class'), undefined);
    });

    it('suggests @JkSuggest values and enum constants', () => {
        const finder = new ClassFinder([JAR]);
        assert.deepEqual(suggestedValues(finder, KBEAN, 'javaVersion'), ['17', '21', '25']);
        assert.deepEqual(suggestedValues(finder, KBEAN, 'mode'), ['FAST', 'SAFE']);
        assert.deepEqual(suggestedValues(finder, KBEAN, 'options.mode'), ['FAST', 'SAFE']);
        assert.deepEqual(suggestedValues(finder, KBEAN, 'inherited'), ['inherited-a', 'inherited-b']);
        assert.deepEqual(suggestedValues(finder, KBEAN, 'plain'), []);
        assert.deepEqual(suggestedValues(finder, KBEAN, 'unknown.path'), []);
    });

    it('suggests keys and values of multi-value fields', () => {
        const finder = new ClassFinder([JAR]);
        // Compile-time constants are inlined in the annotation
        assert.deepEqual(suggestedKeys(finder, KBEAN, 'options.all'), { keys: ['--constant', '--name'], terminal: true });
        assert.deepEqual(suggestedValues(finder, KBEAN, 'options.all.--name'), ['x', 'y']);
        assert.deepEqual(suggestedValues(finder, KBEAN, 'options.all'), []);
        assert.deepEqual(suggestedKeys(finder, KBEAN, 'options.nested'), { keys: ['--nested'], terminal: false });
        assert.deepEqual(suggestedValues(finder, KBEAN, 'modes.any'), ['FAST', 'SAFE']);
        assert.deepEqual(suggestedKeys(finder, KBEAN, 'javaVersion').keys, []);
    });

    it('reads @JkDepSuggest as the IntelliJ plugin does', () => {
        const finder = new ClassFinder([JAR]);
        assert.deepEqual(dependencySuggestion(finder, KBEAN, 'agentVersion'),
            { kind: 'versions', moduleId: 'org.jacoco:org.jacoco.agent' });
        assert.deepEqual(dependencySuggestion(finder, KBEAN, 'choice'), { kind: 'choices', values: ['one', 'two', 'three'] });
        assert.deepEqual(dependencySuggestion(finder, KBEAN, 'coordinate'), { kind: 'coordinates', hint: 'com.google.guava:' });
        assert.equal(dependencySuggestion(finder, KBEAN, 'javaVersion'), undefined);
        assert.equal(dependencySuggestion(finder, KBEAN, 'options.all.--name'), undefined);
    });

    it('finds classes in class dirs, and reads the KBean classpath of a base', () => {
        const root = tempDir();
        const classes = path.join(root, '.jeka-work', 'jeka-src-classes');
        write(path.join(classes, 'sample', 'SampleKBean.class'), '');
        fs.writeFileSync(path.join(classes, 'sample', 'SampleKBean.class'), readZipEntry(JAR, 'sample/SampleKBean.class')!);
        write(path.join(root, '.jeka-work', 'jeka-kbean-classpath.txt'), `${JAR}${path.delimiter}${JAR}\n`);
        const classpath = kbeanClasspath(root);
        assert.deepEqual(classpath, [classes, JAR]);
        const finder = new ClassFinder([classes]);
        assert.deepEqual(suggestedValues(finder, KBEAN, 'javaVersion'), ['17', '21', '25']);
        // Classes not in the dir (the enum) are not found
        assert.deepEqual(suggestedValues(finder, KBEAN, 'mode'), []);
        assert.deepEqual(kbeanClasspath(tempDir()).length, 1);
    });

    it('parses descriptors and signatures', () => {
        assert.equal(classOfDescriptor('La/b/C;'), 'a/b/C');
        assert.equal(classOfDescriptor('I'), undefined);
        assert.equal(typeArgument('La/Multi<Ljava/lang/String;>;'), 'Ljava/lang/String;');
        assert.equal(typeArgument(undefined), undefined);
    });
});

describe('language contributions', () => {

    // VS Code silently ignores invalid grammars and language configurations: no coloring at all
    it('are valid JSON with compiling regexes', () => {
        const root = path.join(__dirname, '..', '..');
        for (const dir of ['syntaxes', 'language']) {
            for (const name of fs.readdirSync(path.join(root, dir)).filter(n => n.endsWith('.json'))) {
                const json = JSON.parse(fs.readFileSync(path.join(root, dir, name), 'utf8'));
                const regexes: string[] = [];
                const collect = (node: unknown): void => {
                    if (Array.isArray(node)) {
                        node.forEach(collect);
                    } else if (node && typeof node === 'object') {
                        for (const [key, value] of Object.entries(node)) {
                            if (['match', 'begin', 'end', 'wordPattern'].includes(key) && typeof value === 'string') {
                                regexes.push(value);
                            } else {
                                collect(value);
                            }
                        }
                    }
                };
                collect(json);
                regexes.forEach(source => assert.doesNotThrow(() => new RegExp(source), `${name}: ${source}`));
            }
        }
    });

    it('colors jeka.properties keys and continuation lines', () => {
        const grammar = JSON.parse(fs.readFileSync(
            path.join(__dirname, '..', '..', 'syntaxes', 'jeka-properties.tmLanguage.json'), 'utf8'));
        const begin = new RegExp(grammar.repository.entry.begin);
        assert.equal(begin.exec('@project.version=1.0')![1], '@project.version');
        assert.equal(begin.exec('a\\:b=c')![1], 'a\\:b');
        const end = new RegExp(grammar.repository.entry.end);
        assert.ok(end.test('value'));
        assert.ok(!end.test('value \\'));
    });
});

describe('properties', () => {

    it('parses as java.util.Properties', () => {
        const props = parseProperties([
            '# comment',
            '! other comment',
            'a=1',
            'b : 2',
            'c 3',
            '  d=multi \\',
            '     line',
            'e=\\u0041\\tb',
            'f\\=g=h',
            'empty=',
        ].join('\n'));
        assert.equal(props.get('a'), '1');
        assert.equal(props.get('b'), '2');
        assert.equal(props.get('c'), '3');
        assert.equal(props.get('d'), 'multi line');
        assert.equal(props.get('e'), 'A\tb');
        assert.equal(props.get('f=g'), 'h');
        assert.equal(props.get('empty'), '');
        assert.equal(props.size, 7);
    });

    it('gives entry positions', () => {
        const entries = parsePropertyEntries('\n  @project.version = 1.0\njeka.cmd.build=project: build \\\n  pack\n');
        assert.equal(entries.length, 2);
        assert.deepEqual([entries[0].line, entries[0].keyStart, entries[0].keyEnd], [1, 2, 18]);
        assert.equal(entries[0].value, '1.0');
        assert.equal(entries[1].line, 2);
        assert.equal(entries[1].endLine, 3);
        assert.equal(entries[1].value, 'project: build pack');
    });

    it('inherits parent properties, with _ and + keys', () => {
        const root = tempDir();
        write(path.join(root, 'jeka.properties'), [
            'jeka.java.version=21',
            '_jeka.child-bases=*',
            'jeka.classpath=dev.jeka:springboot-plugin',
            'shared=${jeka.java.version}-x',
        ].join('\n'));
        write(path.join(root, 'child', 'jeka.properties'), [
            '+jeka.classpath=dev.jeka:jacoco-plugin',
            'own=${shared}/${HOME_TEST_VAR}',
            'unresolved=${nope}',
        ].join('\n'));
        const env = { HOME_TEST_VAR: 'env' };
        const parent = readBaseProperties(root, { env, globalFile: path.join(root, 'none') });
        assert.equal(parent.get('jeka.child-bases'), '*');
        const child = readBaseProperties(path.join(root, 'child'), { env, globalFile: path.join(root, 'none') });
        assert.equal(child.get('jeka.java.version'), '21');
        assert.equal(child.get('jeka.child-bases'), undefined, 'underscore props apply to their own base only');
        assert.equal(child.get('jeka.classpath'), 'dev.jeka:springboot-plugin dev.jeka:jacoco-plugin');
        assert.equal(child.get('own'), '21-x/env');
        assert.equal(child.get('unresolved'), '${nope}');
    });

    it('stops inheritance at a parent dir without jeka.properties', () => {
        const root = tempDir();
        write(path.join(root, 'jeka.properties'), 'a=1');
        write(path.join(root, 'mid', 'nothing.txt'));
        write(path.join(root, 'mid', 'child', 'jeka.properties'), 'b=2');
        const props = readBaseProperties(path.join(root, 'mid', 'child'), { globalFile: path.join(root, 'none') });
        assert.equal(props.get('a'), undefined);
        assert.equal(props.get('b'), '2');
    });

    it('stops inheritance at a dir declaring jeka.root=true', () => {
        const root = tempDir();
        write(path.join(root, 'jeka.properties'), 'a=1\njeka.classpath=x');
        write(path.join(root, 'sample', 'jeka.properties'), '_jeka.root=true\n+jeka.classpath=y\nb=2');
        write(path.join(root, 'sample', 'child', 'jeka.properties'), 'c=3');
        const none = { globalFile: path.join(root, 'none') };
        const sample = readBaseProperties(path.join(root, 'sample'), none);
        assert.equal(sample.get('a'), undefined);
        assert.equal(sample.get('jeka.classpath'), 'y', 'with no parent, +key is read as key');
        const child = readBaseProperties(path.join(root, 'sample', 'child'), none);
        assert.equal(child.get('b'), '2');
        assert.equal(child.get('a'), undefined);
        assert.equal(buildRoot(path.join(root, 'sample', 'child'), none), path.join(root, 'sample'));
        assert.equal(buildRoot(root, none), root);
    });

    it('overrides properties with the jeka.local.properties of the build root', () => {
        const root = tempDir();
        write(path.join(root, 'jeka.properties'), 'a=1\nb=${a}-b');
        write(path.join(root, 'jeka.local.properties'), 'a=local\n_own=root-only');
        write(path.join(root, 'child', 'jeka.properties'), 'c=${a}');
        write(path.join(root, 'child', 'jeka.local.properties'), 'a=ignored');
        const none = { globalFile: path.join(root, 'none') };
        const child = readBaseProperties(path.join(root, 'child'), none);
        assert.equal(child.get('a'), 'local');
        assert.equal(child.get('b'), 'local-b');
        assert.equal(child.get('c'), 'local');
        assert.equal(child.get('own'), undefined);
        assert.equal(readBaseProperties(root, none).get('own'), 'root-only');
    });

    it('uses global properties as fallback', () => {
        const root = tempDir();
        write(path.join(root, 'global.properties'), 'jeka.repos.download=https://my.repo\na=global');
        write(path.join(root, 'base', 'jeka.properties'), 'a=local');
        const props = readBaseProperties(path.join(root, 'base'), { globalFile: path.join(root, 'global.properties') });
        assert.equal(props.get('a'), 'local');
        assert.equal(props.get('jeka.repos.download'), 'https://my.repo');
    });

    it('reads document content instead of files', () => {
        const root = tempDir();
        write(path.join(root, 'jeka.properties'), 'a=file');
        const props = readBaseProperties(root, {
            globalFile: path.join(root, 'none'),
            contentOf: file => (file === path.join(root, 'jeka.properties') ? 'a=editor' : undefined),
        });
        assert.equal(props.get('a'), 'editor');
    });

    it('interpolates recursively', () => {
        const values: Record<string, string> = { a: '${b}', b: 'c' };
        assert.equal(interpolate('x${a}y', t => values[t]), 'xcy');
    });

    it('lists command shorthands and declared KBeans', () => {
        const props = new JekaProperties(new Map([
            ['jeka.cmd.build', 'project: build'],
            ['jeka.cmd._append', '--verbose'],
            ['jeka.cmd.a', 'base: test'],
            ['@project', 'on'],
            ['@docker', 'off'],
            ['@project.version', '1'],
            ['@springboot', ''],
        ]));
        assert.deepEqual([...cmdShorthands(props).keys()], ['a', 'build']);
        assert.deepEqual(kbeansDeclaredInProperties(props).sort(), ['project', 'springboot']);
    });
});

describe('bases', () => {

    it('finds bases and child bases', () => {
        const root = tempDir();
        write(path.join(root, 'jeka.properties'), '_jeka.child-bases=libs/*, app');
        write(path.join(root, 'libs', 'a', 'jeka.project.deps'), '[compile]');
        write(path.join(root, 'libs', 'b', 'jeka-src', 'Build.java'), 'class Build {}');
        write(path.join(root, 'libs', 'notabase', 'readme.txt'));
        write(path.join(root, 'app', 'jeka.properties'), '');
        write(path.join(root, 'node_modules', 'x', 'jeka.properties'), '');
        const bases = findBaseDirs(root).map(dir => path.relative(root, dir)).sort();
        assert.deepEqual(bases, ['', 'app', path.join('libs', 'a'), path.join('libs', 'b')]);
        const children = childBaseDirs(root, readBaseProperties(root)).map(dir => path.relative(root, dir));
        assert.deepEqual(children, [path.join('libs', 'a'), path.join('libs', 'b'), 'app']);
        const location = locate(path.join(root, 'libs', 'a'), findBaseDirs(root));
        assert.equal(location.runDir, path.resolve(root));
        assert.equal(location.childRelativePath, 'libs/a');
        assert.equal(locate(root, findBaseDirs(root)).childRelativePath, undefined);
        assert.equal(isJekaBase(path.join(root, 'libs', 'notabase')), false);
    });

    it('recognizes projects configured in code', () => {
        const root = tempDir();
        write(path.join(root, 'injected', 'jeka-src', 'Build.java'),
            'class Build extends KBean { @JkInject ProjectKBean projectKBean; }');
        write(path.join(root, 'layout', 'jeka-src', 'Build.java'), 'class Build extends KBean {}');
        write(path.join(root, 'layout', 'src', 'main', 'java', 'App.java'), 'class App {}');
        write(path.join(root, 'script', 'jeka-src', 'Script.java'), 'class Script extends KBean {}');
        assert.ok(looksLikeProject(path.join(root, 'injected')));
        assert.ok(looksLikeProject(path.join(root, 'layout')));
        assert.ok(!looksLikeProject(path.join(root, 'script')));
    });
});

describe('kbeans', () => {

    it('names KBeans as JeKa does', () => {
        assert.equal(kbeanName('dev.jeka.core.tool.builtins.project.ProjectKBean'), 'project');
        assert.equal(kbeanName('Build'), 'build');
        assert.equal(kbeanName('KBean'), 'kBean');
        assert.ok(kbeanNameMatches('a.b.ProjectKBean', 'project'));
        assert.ok(kbeanNameMatches('a.b.ProjectKBean', 'ProjectKBean'));
        assert.ok(kbeanNameMatches('a.b.ProjectKBean', 'a.b.ProjectKBean'));
        assert.ok(kbeanNameMatches('a.b.Build', 'build'));
        assert.ok(!kbeanNameMatches('a.b.ProjectKBean', 'base'));
    });

    it('matches the former names of KBeans renamed in JeKa 0.12', () => {
        assert.equal(kbeanName(JEKASRC_KBEAN), 'jekasrc');
        assert.equal(kbeanName('dev.jeka.plugins.nodejs.NodejsKBean'), 'nodejs');
        assert.deepEqual(kbeanFormerNames(JEKASRC_KBEAN), ['base']);
        assert.deepEqual(kbeanFormerNames('dev.jeka.plugins.nodejs.NodejsKBean'), ['nodeJs']);
        assert.ok(!kbeanNameMatches(JEKASRC_KBEAN, 'base'));
        assert.ok(kbeanNameOrFormerNameMatches(JEKASRC_KBEAN, 'base'));
        assert.ok(kbeanNameOrFormerNameMatches(JEKASRC_KBEAN, 'jekasrc'));
        assert.ok(kbeanNameMatches(BASE_KBEAN, 'base'));
        const id = (cls: string) => cls;
        assert.equal(findKBeanClass([JEKASRC_KBEAN, 'x.ProjectKBean'], 'base', id), JEKASRC_KBEAN);
        // A KBean whose current name is the former name of another one prevails, as in JeKa
        assert.equal(findKBeanClass([JEKASRC_KBEAN, 'my.BaseKBean'], 'base', id), 'my.BaseKBean');
        assert.equal(findKBeanClass([JEKASRC_KBEAN], 'nope', id), undefined);
    });

    it('splits class names', () => {
        assert.deepEqual(splitClassName('dev.jeka.core.tool.builtins.project.ProjectKBean'),
            { pkg: 'dev.jeka.core.tool.builtins.project', simple: 'ProjectKBean' });
        assert.deepEqual(splitClassName('a.Outer$Inner'), { pkg: 'a', simple: 'Inner' });
        assert.deepEqual(splitClassName('Build'), { pkg: '', simple: 'Build' });
    });

    it('parses Java KBeans', () => {
        const source = `
package org.acme;

import dev.jeka.core.tool.*;

@JkDoc("Builds the " +
       "application.")
public class Build extends KBean {

    @JkDoc("The name to greet")
    public String name = "World";

    public int count;

    @JkDoc("Documented, not public")
    boolean verbose;

    public static final String CONSTANT = "x";

    private String hidden;

    @JkInject
    ProjectKBean projectKBean;

    public String notAField() { return "x"; }

    @JkDoc("Says hello")
    public void hello() {
        String local = "{ not a brace }";  // { neither }
        if (count > 0) {
            System.out.println(local);
        }
    }

    /* public void commented() {} */
    public void run() throws Exception {
    }

    @Deprecated
    public void old() {}

    public void withParam(String x) {}

    public static void staticMethod() {}

    private void privateMethod() {}

    public static class Nested {
        public void notAKBeanMethod() {}
    }
}
`;
        const classes = parseJavaSource(source, '/x/Build.java');
        const build = classes.find(c => c.className === 'org.acme.Build')!;
        assert.equal(build.superClass, 'KBean');
        assert.equal(build.doc, 'Builds the application.');
        assert.deepEqual(build.methods.map(m => m.name), ['hello', 'run']);
        assert.equal(build.methods[0].doc, 'Says hello');
        assert.deepEqual(build.fields.map(f => f.name), ['name', 'count', 'verbose']);
        assert.equal(build.fields[0].doc, 'The name to greet');
        assert.equal(build.fields[0].type, 'String');
        assert.equal(build.location.line, 7);
        assert.ok(classes.some(c => c.className === 'org.acme.Build$Nested'));

        const kbeans = selectKBeans(classes);
        assert.equal(kbeans.length, 1);
        assert.equal(kbeans[0].name, 'build');
    });

    it('resolves KBeans extending local or known classes', () => {
        const a = parseJavaSource('public class Base extends KBean { public void a() {} }', 'A.java');
        const b = parseJavaSource('public class Custom extends Base { public void b() {} }', 'B.java');
        const c = parseJavaSource('public class Tpl extends ProjectKBean { public void c() {} }', 'C.java');
        const d = parseJavaSource('public class NotBean extends Object { public void d() {} }', 'D.java');
        const kbeans = selectKBeans([...a, ...b, ...c, ...d], ['dev.jeka.core.tool.builtins.project.ProjectKBean']);
        assert.deepEqual(kbeans.map(k => k.name).sort(), ['base', 'custom', 'tpl']);
        assert.deepEqual(kbeans.find(k => k.name === 'custom')!.methods.map(m => m.name), ['a', 'b']);
    });

    it('extracts JkDoc text', () => {
        assert.equal(extractJkDoc('@JkDoc("a \\"b\\"")'), 'a "b"');
        assert.equal(extractJkDoc('@JkDoc(value = "x", hide = true)'), 'x');
        assert.equal(extractJkDoc('@JkDoc("""\n        Line 1\n          Line 2\n        """)'), 'Line 1\n  Line 2');
        assert.equal(extractJkDoc('@Other("x")'), undefined);
    });

    it('parses Kotlin KBeans', () => {
        const source = `
package org.acme

@JkDoc("Kotlin build")
class Build : KBean() {

    @JkDoc("Who to greet")
    @JvmField
    var name = "World"

    private var hidden = 1

    @JkDoc("Greets")
    fun hello() {
        println("Hello $name")
    }

    fun withArgs(x: String) {}

    private fun secret() {}
}
`;
        const kbeans = selectKBeans(parseKotlinSource(source, 'Build.kt'));
        assert.equal(kbeans.length, 1);
        assert.equal(kbeans[0].className, 'org.acme.Build');
        assert.equal(kbeans[0].doc, 'Kotlin build');
        assert.deepEqual(kbeans[0].methods.map(m => m.name), ['hello']);
        assert.equal(kbeans[0].methods[0].doc, 'Greets');
        assert.deepEqual(kbeans[0].fields.map(f => f.name), ['name']);
    });

    it('parses --doc-md output', () => {
        const doc = parseDocMd(fs.readFileSync(path.join(FIXTURES, 'project-doc.md'), 'utf8'));
        assert.ok(doc.doc?.startsWith('Manages the build and execution of a JVM project.'));
        assert.ok(doc.methods.some(m => m.name === 'build' && m.doc?.startsWith('Runs a full build')));
        assert.ok(doc.methods.some(m => m.name === 'depTreeAsXml'));
        const jarType = doc.fields.find(f => f.name === 'pack.jarType');
        assert.ok(jarType);
        assert.equal(jarType!.type, 'enum:JkProjectPackaging$JarType');
        const shade = doc.fields.find(f => f.name === 'pack.shadeJarClassifier')!;
        assert.ok(shade.doc!.includes('\n'), '<br/> becomes a line break');
        assert.ok(!doc.fields.some(f => f.name === 'Field'));
    });

    it('reads the KBean init store', () => {
        const root = tempDir();
        write(path.join(root, '.jeka-work', 'kbeans-init.txt'),
            '#KBean init store\ndefault=\ninvolved=a.ProjectKBean,b.Other\n');
        const init = readInitKBeans(root);
        assert.equal(init.defaultClassName, undefined);
        assert.deepEqual(init.involvedClassNames, ['a.ProjectKBean', 'b.Other']);
        assert.deepEqual(readInitKBeans(path.join(root, 'none')).involvedClassNames, []);
    });
});

describe('keys', () => {

    it('parses KBean keys and matches fields', () => {
        assert.deepEqual(parseKBeanKey('@project'), { bean: 'project' });
        assert.deepEqual(parseKBeanKey('_@project.pack.jarType'), { bean: 'project', fieldPath: 'pack.jarType' });
        assert.equal(parseKBeanKey('jeka.version'), undefined);
        const fields = [{ name: 'pack.jarType' }, { name: 'preset' }, { name: 'phones' }];
        assert.equal(matchField(fields, 'pack.jarType')?.name, 'pack.jarType');
        assert.equal(matchField(fields, 'preset.0')?.name, 'preset');
        assert.equal(matchField(fields, 'phones.home')?.name, 'phones');
        assert.equal(matchField(fields, 'unknown'), undefined);
    });

    it('knows standard and coordinate properties', () => {
        assert.ok(findStandardProperty('jeka.root'));
        assert.ok(findStandardProperty('jeka.jdk.21'));
        assert.ok(findStandardProperty('jeka.repos.download.headers.X-Token'));
        assert.equal(findStandardProperty('foo.bar'), undefined);
        assert.ok(isCoordinatesKey('jeka.classpath'));
        assert.ok(isCoordinatesKey('@project.dependencies.compile'));
        assert.ok(!isCoordinatesKey('jeka.version'));
    });
});

describe('dependency trees', () => {

    it('parses depTreeAsXml output', () => {
        const trees = parseDependencyTrees(fs.readFileSync(path.join(FIXTURES, 'dep-tree.xml'), 'utf8'));
        assert.deepEqual([...trees.byPurpose.keys()], ['compile', 'runtime', 'test']);
        const guava = trees.byPurpose.get('compile')![0];
        assert.equal(guava.moduleId, 'com.google.guava:guava');
        assert.ok(guava.children.length > 0);
        assert.equal(dependencyLabel(guava), 'com.google.guava:guava:33.3.1-jre');
    });

    it('labels evicted and overridden versions', () => {
        const trees = parseDependencyTrees(`<dependencies><rootDependency purpose="x">
            <dependency moduleId="a:b" declaredVersion="1.0" resolvedVersion="2.0" evicted="true"/>
            <dependency file="/local.jar"/>
        </rootDependency></dependencies>`);
        const deps = trees.byPurpose.get('x')!;
        assert.equal(deps.length, 1);
        assert.ok(deps[0].evicted);
        assert.equal(dependencyLabel(deps[0]), 'a:b:2.0');
        assert.equal(dependencyDescription(deps[0]), '(evicted)');
        assert.equal(dependencyDescription({ ...deps[0], evicted: false }), '(1.0 requested)');
        assert.equal(dependencyDescription({ ...deps[0], evicted: false, declaredVersion: '2.0' }), undefined);
    });

    it('adds the jeka-src classpath to project trees', () => {
        const project = parseDependencyTrees(`<dependencies><rootDependency purpose="compile">
            <dependency moduleId="a:b" resolvedVersion="1"/></rootDependency></dependencies>`);
        const base = parseDependencyTrees(`<dependencies>
            <rootDependency purpose="exported"><dependency moduleId="x:y" resolvedVersion="1"/></rootDependency>
            <rootDependency purpose="full"><dependency moduleId="p:q" resolvedVersion="2"/></rootDependency>
        </dependencies>`);
        const trees = withJekaSrcPurpose(project, base);
        assert.deepEqual([...trees.byPurpose.keys()], ['compile', 'jeka-src']);
        assert.equal(trees.byPurpose.get('jeka-src')![0].moduleId, 'p:q');
        assert.equal(trees.errorByPurpose!.size, 0);
        const failed = withJekaSrcPurpose(project, new Error('Unmatched arguments'));
        assert.deepEqual(failed.byPurpose.get('jeka-src'), []);
        assert.equal(failed.errorByPurpose!.get('jeka-src'), 'Unmatched arguments');
        assert.equal(failed.byPurpose.get('compile')!.length, 1);
        assert.equal(purposeDisplay('jeka-src').label, 'jeka-src');
    });

    it('reads dependencies from a jeka-src classpath', () => {
        const deps = dependenciesFromClasspath([
            'C:\\Users\\me\\.jeka\\cache\\repo\\com.google.code.gson\\gson\\jars\\gson-2.11.0.jar',
            '/home/me/.jeka/cache/repo/dev.jeka/springboot-plugin/jars/springboot-plugin-0.11.71.jar',
            '/home/me/.jeka/cache/repo/dev.jeka/springboot-plugin/jars/springboot-plugin-0.11.71-sources.jar',
            '/home/me/.jeka/cache/distributions/0.11.71/bin/dev.jeka.jeka-core.jar',
            '/work/lib/local.jar',
        ]);
        assert.deepEqual(deps.map(dependencyLabel), ['com.google.code.gson:gson:2.11.0', 'dev.jeka:springboot-plugin:0.11.71']);
        assert.equal(dependencyDescription(deps[0]), undefined);
    });

    it('knows which JeKa versions have base: depTreeAsXml', () => {
        assert.ok(!hasBaseDepTreeAsXml('0.11.0'));
        assert.ok(!hasBaseDepTreeAsXml('0.11.71'));
        assert.ok(!hasBaseDepTreeAsXml('0.10.45'));
        assert.ok(hasBaseDepTreeAsXml('0.11.73'));
        assert.ok(hasBaseDepTreeAsXml('0.12.0'));
        assert.ok(hasBaseDepTreeAsXml('1.0.0'));
        assert.ok(hasBaseDepTreeAsXml(undefined));
        assert.ok(hasBaseDepTreeAsXml('.'));
        assert.ok(hasBaseDepTreeAsXml('master-SNAPSHOT'));
    });

    it('labels purposes as the IntelliJ plugin does', () => {
        assert.equal(purposeDisplay('exported').label, 'runtime');
        assert.match(purposeDisplay('exported').tooltip!, /^Dependencies needed to run the application hosted/);
        assert.equal(purposeDisplay('compile').tooltip, 'Dependencies needed to compile the main sources');
        assert.deepEqual(purposeDisplay('other'), { label: 'other' });
        assert.equal(dependenciesTooltip('base'),
            'Dependencies resolved by JeKa: exported dependencies, and full jeka-src classpath');
    });
});

describe('maven', () => {

    it('compares versions', () => {
        const sorted = ['1.0', '1.10', '1.2', '1.0-RC1', '1.0.1', '2.0-SNAPSHOT', '0.11.67', '33.3.1-jre']
            .sort(compareVersions);
        assert.deepEqual(sorted, ['0.11.67', '1.0-RC1', '1.0', '1.0.1', '1.2', '1.10', '2.0-SNAPSHOT', '33.3.1-jre']);
    });

    it('reads versions from maven-metadata.xml', async () => {
        const urls: string[] = [];
        const fetcher = async (url: string) => {
            urls.push(url);
            return {
                ok: true, status: 200,
                text: async () => '<metadata><versioning><versions><version>1.0</version><version>1.2</version>' +
                    '<version>1.10</version></versions></versioning></metadata>',
            };
        };
        const versions = await findVersions('org.acme:lib', downloadRepos(undefined), fetcher);
        assert.deepEqual(versions, ['1.10', '1.2', '1.0']);
        assert.equal(urls[0], 'https://repo.maven.apache.org/maven2/org/acme/lib/maven-metadata.xml');
    });

    // Fake search API: the modules of 'org.acme', 200 rows per page as Maven Central caps them
    const acme = [...Array(250).keys()].map(i => `artifact-${String(i).padStart(3, '0')}`).concat(['spring-boot-x', 'spring-boot']);
    const searchFetcher = (requested: string[], failing = false) => async (url: string) => {
        requested.push(decodeURIComponent(url));
        const params = new URL(url).searchParams;
        if (failing || params.get('q') !== 'g:"org.acme"') {
            return { ok: failing ? false : true, status: failing ? 504 : 200,
                text: async () => JSON.stringify({ response: { numFound: 0, docs: [] } }) };
        }
        const start = Number(params.get('start'));
        const docs = acme.slice(start, start + Number(params.get('rows'))).map(a => ({ g: 'org.acme', a }));
        return { ok: true, status: 200, text: async () => JSON.stringify({ response: { numFound: acme.length, docs } }) };
    };

    it('searches modules of a group by artifact prefix, without wildcard query', async () => {
        const requested: string[] = [];
        const found = await searchModules('org.acme:spring-boot', 'https://search', searchFetcher(requested));
        assert.deepEqual(found, ['org.acme:spring-boot', 'org.acme:spring-boot-x']);
        // Wildcard queries hang on Maven Central: only plain group queries, by pages of 200
        assert.ok(requested.every(url => url.includes('q=g:"org.acme"&rows=200')));
        assert.deepEqual(requested.map(url => new URL(url).searchParams.get('start')), ['0', '200']);
        const all = await findGroupModules('org.acme', 'https://search', searchFetcher([]));
        assert.equal(all!.length, 252);
    });

    it('searches complete groups first, and reports failures', async () => {
        const requested: string[] = [];
        assert.equal((await searchModules('org.acme', 'https://search', searchFetcher(requested))).length, 252);
        assert.ok(!requested.some(url => url.includes('*')));
        const failed: string[] = [];
        assert.equal(await findGroupModules('org.acme', 'https://search', searchFetcher(failed, true)), undefined);
        assert.equal(failed.length, 2);  // retried once
        assert.deepEqual(await searchModules('org.acme:x', 'https://search', searchFetcher([], true)), []);
        const prefix: string[] = [];
        await searchModules('org.ac', 'https://search', searchFetcher(prefix));
        assert.ok(prefix[prefix.length - 1].includes('q=g:org.ac*'));
    });

    it('reads download repos', () => {
        const props = new JekaProperties(new Map([
            ['jeka.repos.download', 'https://a.org/maven/, my'],
            ['jeka.repos.my', 'https://my.org/repo'],
            ['jeka.repos.my.username', 'u'],
            ['jeka.repos.my.password', 'p'],
        ]));
        const repos = downloadRepos(props);
        assert.deepEqual(repos.map(r => r.url), ['https://a.org/maven', 'https://my.org/repo']);
        assert.equal(repos[1].username, 'u');
    });
});

describe('cli', () => {

    it('parses and formats command lines', () => {
        assert.deepEqual(parseCommandLine('project: build "a b" c=\'d e\' --x'), ['project:', 'build', 'a b', 'c=d e', '--x']);
        assert.deepEqual(parseCommandLine('  '), []);
        assert.equal(formatCommandLine(['project:', 'a b']), 'project: "a b"');
    });

    it('runs PowerShell scripts through PowerShell', () => {
        const spec = spawnSpec('C:\\jeka\\bin\\jeka.ps1', ['project:', 'build']);
        assert.equal(spec.command, 'powershell.exe');
        assert.deepEqual(spec.args.slice(-3), ['C:\\jeka\\bin\\jeka.ps1', 'project:', 'build']);
        assert.deepEqual(spawnSpec('/usr/bin/jeka', ['a']), { command: '/usr/bin/jeka', args: ['a'] });
    });

    it('resolves scaffold templates', () => {
        assert.deepEqual(
            resolveTemplateArgs('project: scaffold scaffold.jekaVersion=${jeka.version} ${projectLayoutOptions}', '0.11.73', true),
            ['project:', 'scaffold', 'scaffold.jekaVersion=0.11.73', 'layout.style=SIMPLE', 'layout.mixSourcesAndResources=true']);
        assert.deepEqual(
            resolveTemplateArgs('base: scaffold scaffold.jekaVersion=${jeka.version}', '', false),
            ['base:', 'scaffold', 'scaffold.jekaVersion=NO']);
        const script = BUILTIN_TEMPLATES.find(t => t.name === 'Script')!.args;
        assert.deepEqual(resolveTemplateArgs(script, '0.12.0', false, 'jekasrc').slice(0, 2), ['jekasrc:', 'scaffold']);
        assert.deepEqual(resolveTemplateArgs(script, '', false).slice(0, 2), ['base:', 'scaffold']);
    });

    it('chooses names according to the JeKa version', () => {
        assert.equal(isJekaVersionAtLeast('0.12.0', '0.12.0'), true);
        assert.equal(isJekaVersionAtLeast('0.11.83', '0.12.0'), false);
        assert.equal(isJekaVersionAtLeast('1.0.0', '0.12.0'), true);
        assert.equal(isJekaVersionAtLeast('0.12.1-SNAPSHOT', '0.12.0'), true);
        assert.equal(isJekaVersionAtLeast('.', '0.12.0'), undefined);
        assert.ok(isJeka012('0.12.0'));
        assert.ok(!isJeka012('0.11.83', [JEKASRC_KBEAN]), 'jeka.version prevails');
        assert.ok(isJeka012(undefined, ['x.ProjectKBean', JEKASRC_KBEAN]));
        assert.ok(!isJeka012('.', [BASE_KBEAN]));
        assert.ok(!isJeka012(undefined), 'former names work with every version');
        assert.deepEqual(jekaNames(true), { jekasrcKBean: 'jekasrc', logDuration: '--log-duration' });
        assert.deepEqual(jekaNames(false), { jekasrcKBean: 'base', logDuration: '--duration' });
    });
});

describe('global properties', () => {

    it('does not list global command shorthands', () => {
        const root = tempDir();
        write(path.join(root, 'global.properties'), 'jeka.cmd.global=base: info');
        write(path.join(root, 'base', 'jeka.properties'), 'jeka.cmd.local=project: build');
        const props = readBaseProperties(path.join(root, 'base'), { globalFile: path.join(root, 'global.properties') });
        assert.equal(props.get('jeka.cmd.global'), 'base: info');
        assert.deepEqual([...cmdShorthands(props).keys()], ['local']);
    });
});

describe('eclipse files for jeka-src bases', () => {

    it('writes .classpath and a Java .project, and regenerates only its own .classpath', () => {
        const root = tempDir();
        write(path.join(root, 'jeka-src', 'Script.java'), 'class Script {}');
        const jar = path.join(root, 'libs', 'a.jar');
        const classes = path.join(root, '.jeka-work', 'jeka-src-classes');
        write(path.join(root, '.jeka-work', 'jeka-src-classpath.txt'), [jar, classes, jar].join(path.delimiter));
        write(path.join(root, '.project'), '<projectDescription><natures></natures></projectDescription>');
        assert.ok(completeJekaSrcEclipseFiles(root, true));
        const classpath = fs.readFileSync(path.join(root, '.classpath'), 'utf8');
        assert.ok(classpath.includes('<classpathentry kind="src" path="jeka-src"/>'));
        assert.equal(classpath.split('a.jar').length - 1, 1, 'no duplicates');
        assert.ok(!classpath.includes('jeka-src-classes'));
        assert.ok(fs.readFileSync(path.join(root, '.project'), 'utf8').includes(JAVA_NATURE));
        assert.ok(completeJekaSrcEclipseFiles(root, false), 'own .classpath is regenerated');

        write(path.join(root, '.classpath'), '<classpath>by JeKa</classpath>');
        assert.ok(!completeJekaSrcEclipseFiles(root, false), '.classpath of others is kept');
        assert.equal(readJekaSrcClasspath(root).length, 2);
    });

    it('keeps a foreign .project without Java nature', () => {
        const root = tempDir();
        write(path.join(root, 'jeka-src', 'Script.java'), 'class Script {}');
        write(path.join(root, '.project'), '<projectDescription>mine</projectDescription>');
        assert.ok(!completeJekaSrcEclipseFiles(root, false));
        assert.ok(!fs.existsSync(path.join(root, '.classpath')));
    });

    it('tells a JeKa .classpath from a generated one', () => {
        const root = tempDir();
        write(path.join(root, 'jeka-src', 'Script.java'), 'class Script {}');
        assert.ok(!hasJekaClasspath(root));
        completeJekaSrcEclipseFiles(root, true);
        assert.ok(!hasJekaClasspath(root));
        write(path.join(root, '.classpath'), '<classpath></classpath>');
        assert.ok(hasJekaClasspath(root));
    });
});

describe('jeka.project.deps coordinates', () => {
    it('parses modules and versions with their positions', () => {
        const text = [
            '# comment',
            '[version]',
            'org.springframework.boot:spring-boot-dependencies:4.2.0@pom',
            'com.fasterxml.jackson.core:*:2.18.1',
            '[compile]',
            '  com.google.guava:guava:33.3.1-jre  # trailing',
            'org.acme:lib',
            'org.acme:native:linux:jar:1.0',
            'org.acme:other:linux:jar:',
            '!! commons-logging:commons-logging',
            'libs/foo.jar',
            'C:\libs\foo.jar',
            'org.acme:lib:${lib.version}',
        ].join('\n');
        const entries = parseDepsCoordinates(text);
        assert.deepEqual(entries.map(e => [e.line, e.moduleId, e.version, e.exclusion]), [
            [2, 'org.springframework.boot:spring-boot-dependencies', '4.2.0', false],
            [5, 'com.google.guava:guava', '33.3.1-jre', false],
            [6, 'org.acme:lib', undefined, false],
            [7, 'org.acme:native', '1.0', false],
            [8, 'org.acme:other', undefined, false],
            [9, 'commons-logging:commons-logging', undefined, true],
        ]);
        const guava = entries[1];
        const line = text.split('\n')[5];
        assert.equal(line.substring(guava.moduleStart, guava.moduleEnd), 'com.google.guava:guava');
        assert.equal(line.substring(guava.versionStart, guava.versionEnd), '33.3.1-jre');
        const bom = entries[0];
        assert.equal(text.split('\n')[2].substring(bom.versionStart, bom.versionEnd), '4.2.0');
        const excluded = entries[5];
        assert.equal(text.split('\n')[9].substring(excluded.moduleStart, excluded.moduleEnd), 'commons-logging:commons-logging');
    });

    it('tells plain versions from ranges, dynamic versions and snapshots', () => {
        assert.ok(isPlainVersion('3.6.3.Final'));
        assert.ok(!isPlainVersion('[1.0,2.0)'));
        assert.ok(!isPlainVersion('1.+'));
        assert.ok(!isPlainVersion('1.0-SNAPSHOT'));
        assert.ok(!isPlainVersion('latest.release'));
    });

    it('tells missing modules from unreachable repositories', async () => {
        const answer = (status: number, body = '') => async () =>
            ({ ok: status === 200, status, text: async () => body });
        const repos = downloadRepos(undefined);
        assert.deepEqual(await moduleVersions('org.acme:none', repos, answer(404)), []);
        assert.equal(await moduleVersions('org.acme:lib', repos, answer(503)), undefined);
        assert.equal(await moduleVersions('org.acme:lib', repos, async () => { throw new Error('offline'); }), undefined);
        assert.deepEqual(await moduleVersions('org.acme:lib', repos,
            answer(200, '<versions><version>1.0</version><version>1.1</version></versions>')), ['1.1', '1.0']);
    });
});

describe('KBean superclasses', () => {
    it('lists the class then its superclasses found in the classpath', () => {
        const finder = new ClassFinder([path.join(FIXTURES, 'sample-kbeans.jar')]);
        assert.deepEqual(finder.superClasses('sample.SampleKBean'), ['sample.SampleKBean', 'sample.BaseBean']);
        assert.deepEqual(finder.superClasses('sample.Missing'), ['sample.Missing']);
    });
});

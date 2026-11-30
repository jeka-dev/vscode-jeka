/*
 * Parsing of the dependency trees printed by 'jeka project: depTreeAsXml' and 'jeka base: depTreeAsXml':
 * <dependencies>
 *     <rootDependency purpose="compile">
 *         <dependency moduleId="..." declaredVersion="..." resolvedVersion="..." [evicted="true"]>...
 */

export interface ResolvedDependency {
    moduleId: string;
    declaredVersion?: string;
    resolvedVersion?: string;
    evicted: boolean;
    children: ResolvedDependency[];
}

export interface DependencyTrees {
    /** Trees by purpose, in document order (e.g. compile, runtime, test or exported, full). */
    byPurpose: Map<string, ResolvedDependency[]>;
    /** Errors that prevented resolving some purposes, displayed instead of their dependencies. */
    errorByPurpose?: Map<string, string>;
}

/**
 * Dependencies of a classpath, as JeKa writes it in .jeka-work/jeka-src-classpath.txt: jars of JeKa's cache repo,
 * '<repo>/<group>/<artifact>/jars/<artifact>-<version>.jar', give module coordinates. Other entries (local jars,
 * the JeKa distribution) and sources or javadoc jars are skipped. Without tree, as the classpath is flat.
 */
export function dependenciesFromClasspath(entries: string[]): ResolvedDependency[] {
    const result: ResolvedDependency[] = [];
    for (const entry of entries) {
        const m = /\/repo\/([^/]+)\/([^/]+)\/jars\/([^/]+)\.jar$/.exec(entry.replace(/\\/g, '/'));
        if (!m || !m[3].startsWith(m[2] + '-') || /-(sources|javadoc)$/.test(m[3])) {
            continue;
        }
        const version = m[3].substring(m[2].length + 1);
        const moduleId = `${m[1]}:${m[2]}`;
        if (!result.some(dep => dep.moduleId === moduleId)) {
            result.push({ moduleId, declaredVersion: version, resolvedVersion: version, evicted: false, children: [] });
        }
    }
    return result;
}

/**
 * Whether the JeKa version of a base ('jeka.version' property) has 'base: depTreeAsXml', added in 0.11.73.
 * Unknown versions (unset, '.', snapshots of branches) are assumed to have it.
 */
export function hasBaseDepTreeAsXml(jekaVersion: string | undefined): boolean {
    const m = /^\s*(\d+)\.(\d+)\.(\d+)/.exec(jekaVersion ?? '');
    if (!m) {
        return true;
    }
    const [major, minor, patch] = [m[1], m[2], m[3]].map(Number);
    return major !== 0 || minor > 11 || (minor === 11 && patch >= 73);
}

/** Purpose of the jeka-src classpath, added to the ones of projects. */
export const JEKA_SRC_PURPOSE = 'jeka-src';

/**
 * Adds to project trees the classpath of jeka-src, which is the 'full' purpose of the base trees, under the
 * 'jeka-src' purpose. If it can't be resolved, the error is reported for this purpose only, as the IntelliJ plugin
 * does (DependencyTreeService#withJekaSrcDependencies).
 */
export function withJekaSrcPurpose(projectTrees: DependencyTrees, baseTrees: DependencyTrees | Error): DependencyTrees {
    const byPurpose = new Map(projectTrees.byPurpose);
    const errorByPurpose = new Map(projectTrees.errorByPurpose ?? []);
    if (baseTrees instanceof Error) {
        byPurpose.set(JEKA_SRC_PURPOSE, []);
        errorByPurpose.set(JEKA_SRC_PURPOSE, baseTrees.message);
    } else {
        byPurpose.set(JEKA_SRC_PURPOSE, baseTrees.byPurpose.get('full') ?? []);
    }
    return { byPurpose, errorByPurpose };
}

interface XmlElement {
    name: string;
    attributes: Map<string, string>;
    children: XmlElement[];
}

function decodeEntities(text: string): string {
    return text
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, '\'')
        .replace(/&#(\d+);/g, (_m, code: string) => String.fromCharCode(parseInt(code, 10)))
        .replace(/&#x([0-9a-fA-F]+);/g, (_m, code: string) => String.fromCharCode(parseInt(code, 16)))
        .replace(/&amp;/g, '&');
}

/** A minimal XML parser: elements and attributes only, text content is ignored. */
export function parseXml(xml: string): XmlElement {
    const root: XmlElement = { name: '#document', attributes: new Map(), children: [] };
    const stack: XmlElement[] = [root];
    const tagRegex = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<!DOCTYPE[^>]*>|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
    let m: RegExpExecArray | null;
    while ((m = tagRegex.exec(xml)) !== null) {
        if (m[1]) {
            if (stack.length > 1) {
                stack.pop();
            }
            continue;
        }
        if (!m[2]) {
            continue;  // comment, declaration...
        }
        const attributes = new Map<string, string>();
        const attrRegex = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
        let a: RegExpExecArray | null;
        while ((a = attrRegex.exec(m[3] ?? '')) !== null) {
            attributes.set(a[1], decodeEntities(a[2] ?? a[3] ?? ''));
        }
        const element: XmlElement = { name: m[2], attributes, children: [] };
        stack[stack.length - 1].children.push(element);
        if (m[4] !== '/') {
            stack.push(element);
        }
    }
    return root;
}

export function parseDependencyTrees(xml: string): DependencyTrees {
    const document = parseXml(xml);
    const rootElement = document.children.find(e => e.name === 'dependencies');
    if (!rootElement) {
        throw new Error('No <dependencies> element found in dependency tree output');
    }
    const byPurpose = new Map<string, ResolvedDependency[]>();
    for (const rootDependency of rootElement.children.filter(e => e.name === 'rootDependency')) {
        byPurpose.set(rootDependency.attributes.get('purpose') ?? '?', dependenciesOf(rootDependency));
    }
    return { byPurpose };
}

function dependenciesOf(parent: XmlElement): ResolvedDependency[] {
    const result: ResolvedDependency[] = [];
    for (const element of parent.children.filter(e => e.name === 'dependency')) {
        const moduleId = element.attributes.get('moduleId');
        if (!moduleId) {
            continue;  // not a module dependency (e.g. a local jar)
        }
        result.push({
            moduleId,
            declaredVersion: element.attributes.get('declaredVersion') || undefined,
            resolvedVersion: element.attributes.get('resolvedVersion') || undefined,
            evicted: element.attributes.get('evicted') === 'true',
            children: dependenciesOf(element),
        });
    }
    return result;
}

/*
 * Labels and tooltips of the dependency tree, as the IntelliJ plugin displays them (DependenciesNode,
 * DependencyTreeService.ModuleKind).
 */

/** Tooltip of the 'Dependencies' node of a module. */
export function dependenciesTooltip(moduleKind: 'project' | 'base'): string {
    return 'Dependencies resolved by JeKa: ' + (moduleKind === 'project'
        ? 'compile, runtime and test dependencies, and jeka-src classpath'
        : 'exported dependencies, and full jeka-src classpath');
}

export interface PurposeDisplay {
    label: string;
    tooltip?: string;
}

// By purpose name, as written by JeKa
const PURPOSES = new Map<string, PurposeDisplay>([
    ['jeka-src', {
        label: 'jeka-src',
        tooltip: 'Classpath of jeka-src: dependencies declared with @JkDep in jeka-src code, '
            + 'and in jeka.classpath property',
    }],
    ['compile', { label: 'compile', tooltip: 'Dependencies needed to compile the main sources' }],
    ['runtime', {
        label: 'runtime',
        tooltip: 'Dependencies needed to run the application, and embedded in the packaged application',
    }],
    ['test', { label: 'test', tooltip: 'Dependencies needed to compile and run the tests' }],
    ['exported', {
        label: 'runtime',
        tooltip: 'Dependencies needed to run the application hosted in jeka-src, and embedded when '
            + 'packing it. Private dependencies, declared in packages starting with \'_\', are excluded',
    }],
    ['full', {
        label: 'full',
        tooltip: 'Classpath of jeka-src: dependencies of the application plus private dependencies, '
            + 'declared in packages starting with \'_\', and in jeka.classpath property',
    }],
]);

/** Label and tooltip of the node of a purpose (compile, runtime, test, exported, full...). */
export function purposeDisplay(purpose: string): PurposeDisplay {
    return PURPOSES.get(purpose) ?? { label: purpose };
}

/** Label of a dependency: 'group:name:resolvedVersion'. */
export function dependencyLabel(dep: ResolvedDependency): string {
    return dep.moduleId + ':' + (dep.resolvedVersion ?? '');
}

/** Grayed text following the label of a dependency, if any: '(evicted)' or '(<declared version> requested)'. */
export function dependencyDescription(dep: ResolvedDependency): string | undefined {
    if (dep.evicted) {
        return '(evicted)';
    }
    if (dep.declaredVersion && dep.declaredVersion !== (dep.resolvedVersion ?? '')) {
        return `(${dep.declaredVersion} requested)`;
    }
    return undefined;
}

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

/**
 * Display label of a dependency: 'group:name:version', mentioning the declared version when it differs
 * from the resolved one.
 */
export function dependencyLabel(dep: ResolvedDependency): string {
    let label = dep.moduleId;
    const resolved = dep.resolvedVersion;
    const declared = dep.declaredVersion;
    if (resolved) {
        label += ':' + resolved;
        if (declared && declared !== resolved) {
            label += ` (${declared})`;
        }
    } else if (declared) {
        label += ':' + declared;
    }
    return label;
}

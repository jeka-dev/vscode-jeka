/*
 * Code completion:
 * - jeka.properties: standard keys, KBean keys ('@bean=on', '@bean.field='), and values (dependency
 *   coordinates, booleans, JeKa versions...),
 * - jeka.project.deps: sections and dependency coordinates,
 * - Java/Kotlin code: coordinates in '@JkDep(...)' strings.
 */

import * as path from 'path';
import * as vscode from 'vscode';
import { ClassFinder, dependencySuggestion, kbeanClasspath, suggestedKeys, suggestedValues } from './core/bytecode';
import { kbeanName } from './core/kbeans';
import { parseKBeanKey, matchField } from './core/keys';
import {
    compareVersions, downloadRepos, findGroupModules, moduleVersions, POPULAR_GROUPS, searchModules,
} from './core/maven';
import { JekaProperties, PROPERTIES_FILE } from './core/properties';
import { findStandardProperty, isCoordinatesKey, STANDARD_PROPERTIES } from './core/standardProperties';
import { JekaWorkspace } from './workspace';

const CACHE_TTL_MS = 5 * 60 * 1000;
const DOC_WAIT_MS = 20000;
const MIN_JEKA_VERSION = '0.11.67';

export const DEPS_SECTIONS: { name: string; description: string }[] = [
    { name: 'compile', description: 'Dependencies needed to compile and run' },
    { name: 'compile-only', description: 'Dependencies needed to compile only' },
    { name: 'runtime', description: 'Dependencies needed at runtime only' },
    { name: 'test', description: 'Dependencies needed to compile and run tests' },
    { name: 'processor', description: 'Annotation processors' },
    { name: 'version', description: 'Versions of transitive dependencies, or BOMs (with @pom)' },
];

class TimedCache<T> {
    private readonly values = new Map<string, { time: number; value: T }>();
    get(key: string): T | undefined {
        const entry = this.values.get(key);
        if (entry && Date.now() - entry.time < CACHE_TTL_MS) {
            return entry.value;
        }
        return undefined;
    }
    set(key: string, value: T) {
        this.values.set(key, { time: Date.now(), value });
    }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
    return Promise.race([promise, new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), ms))]);
}

/** Completes dependency coordinates: 'group:artifact' from search, then versions after the second ':'. */
export class CoordinateCompleter {

    private readonly searchCache = new TimedCache<string[]>();
    private readonly groupCache = new TimedCache<string[]>();
    private readonly versionCache = new TimedCache<string[]>();
    private readonly pendingVersions = new Map<string, Promise<string[] | undefined>>();

    private config() {
        return vscode.workspace.getConfiguration('jeka.completion');
    }

    private async groupModules(group: string, searchUrl: string): Promise<string[] | undefined> {
        let result = this.groupCache.get(group);
        if (!result) {
            result = await findGroupModules(group, searchUrl);
            if (result) {
                this.groupCache.set(group, result);
            }
        }
        return result;
    }

    /** Whether remote repositories may be queried (setting 'jeka.completion.remote'). */
    remoteEnabled(): boolean {
        return this.config().get<boolean>('remote', true);
    }

    async versions(moduleId: string, props: JekaProperties | undefined): Promise<string[]> {
        return (await this.moduleVersions(moduleId, props)) ?? [];
    }

    /** Versions of the module, empty if it does not exist, undefined if the repos could not answer. */
    async moduleVersions(moduleId: string, props: JekaProperties | undefined): Promise<string[] | undefined> {
        const repos = downloadRepos(props);
        const key = `${repos.map(r => r.url).join(',')}|${moduleId}`;
        let result = this.versionCache.get(key);
        if (!result) {
            const pending = this.pendingVersions.get(key) ?? moduleVersions(moduleId, repos);
            this.pendingVersions.set(key, pending);
            try {
                result = await pending;
            } finally {
                this.pendingVersions.delete(key);
            }
            if (result) {
                this.versionCache.set(key, result);
            }
        }
        return result;
    }

    async items(token: string, range: vscode.Range, props: JekaProperties | undefined): Promise<vscode.CompletionItem[]> {
        const remote = this.config().get<boolean>('remote', true);
        const colons = (token.match(/:/g) ?? []).length;
        let suggestions: string[];
        if (token.trim() === '') {
            suggestions = POPULAR_GROUPS;
        } else if (colons >= 2) {
            if (!remote) {
                return [];
            }
            const [group, artifact] = token.split(':');
            const versions = await this.versions(`${group}:${artifact}`, props);
            // Only versions are displayed, replacing what follows 'group:artifact:'
            const prefix = token.substring(0, token.indexOf(':', token.indexOf(':') + 1) + 1);
            const versionRange = new vscode.Range(range.start.translate(0, prefix.length), range.end);
            return versions.slice(0, 60).map((v, i) => this.item(v, versionRange, i, true));
        } else {
            if (!remote || token.length < 2) {
                return POPULAR_GROUPS.filter(g => g.startsWith(token)).map((g, i) => this.item(g, range, i, false));
            }
            let found = this.searchCache.get(token);
            if (!found) {
                const searchUrl = this.config().get<string>('searchUrl', 'https://search.maven.org/solrsearch/select');
                // Modules of a group are cached per group, so typing the artifact filters them without request
                found = await searchModules(token, searchUrl, undefined, group => this.groupModules(group, searchUrl));
                if (found.length > 0) {
                    this.searchCache.set(token, found);
                }
            }
            suggestions = found;
        }
        return suggestions.map((s, i) => this.item(s, range, i, false));
    }

    private item(coordinate: string, range: vscode.Range, index: number, version: boolean): vscode.CompletionItem {
        const item = new vscode.CompletionItem(coordinate, version ? vscode.CompletionItemKind.Constant
            : vscode.CompletionItemKind.Module);
        item.range = range;
        item.sortText = String(index).padStart(4, '0');
        item.filterText = coordinate;
        if (!version) {
            // Go on with the version
            item.insertText = coordinate + ':';
            item.command = { command: 'editor.action.triggerSuggest', title: 'Suggest versions' };
        }
        return item;
    }
}

/** The coordinate-like token ending at the cursor: chars other than spaces, commas, quotes. */
function tokenBefore(lineText: string, character: number, separators = ' \t,"\'='): { token: string; start: number } {
    let start = character;
    while (start > 0 && !separators.includes(lineText[start - 1])) {
        start--;
    }
    return { token: lineText.substring(start, character), start };
}

function tokenEnd(lineText: string, character: number, separators = ' \t,"\'='): number {
    let end = character;
    while (end < lineText.length && !separators.includes(lineText[end])) {
        end++;
    }
    return end;
}

export class PropertiesCompletionProvider implements vscode.CompletionItemProvider {

    constructor(private readonly workspace: JekaWorkspace, private readonly coordinates: CoordinateCompleter) {
    }

    async provideCompletionItems(document: vscode.TextDocument, position: vscode.Position):
        Promise<vscode.CompletionItem[] | vscode.CompletionList | undefined> {
        const baseDir = this.workspace.baseDirOf(document.uri.fsPath) ?? path.dirname(document.uri.fsPath);
        const lineText = document.lineAt(position.line).text;
        const before = lineText.substring(0, position.character);
        if (/^\s*[#!]/.test(before)) {
            return undefined;
        }
        // Continuation lines are values
        const previousLine = position.line > 0 ? document.lineAt(position.line - 1).text : '';
        const continued = /(^|[^\\])(\\\\)*\\$/.test(previousLine);
        const separator = before.search(/[=:]/);
        if (!continued && separator < 0) {
            return this.keyItems(baseDir, before, position);
        }
        const key = continued ? this.keyOfContinuedLine(document, position.line) : before.substring(0, separator).trim();
        if (!key) {
            return undefined;
        }
        return this.valueItems(baseDir, key, lineText, position);
    }

    private keyOfContinuedLine(document: vscode.TextDocument, line: number): string | undefined {
        for (let l = line - 1; l >= 0; l--) {
            const text = document.lineAt(l).text;
            const prev = l > 0 ? document.lineAt(l - 1).text : '';
            if (!/(^|[^\\])(\\\\)*\\$/.test(prev)) {
                const sep = text.search(/[=:]/);
                return sep >= 0 ? text.substring(0, sep).trim() : undefined;
            }
        }
        return undefined;
    }

    private async keyItems(baseDir: string, before: string, position: vscode.Position): Promise<vscode.CompletionList> {
        const start = before.length - before.trimStart().length;
        const prefix = before.trimStart();
        const range = new vscode.Range(position.line, start, position.line, position.character);
        const items: vscode.CompletionItem[] = [];

        if (!prefix.startsWith('@') && !prefix.startsWith('_@')) {
            for (const property of STANDARD_PROPERTIES) {
                const item = new vscode.CompletionItem(property.key, vscode.CompletionItemKind.Property);
                item.documentation = new vscode.MarkdownString(property.description);
                item.range = range;
                if (property.template) {
                    let index = 1;
                    item.insertText = new vscode.SnippetString(
                        property.key.replace(/<([^>]+)>/g, (_m, name: string) => `\${${index++}:${name}}`) + '=');
                } else {
                    item.insertText = property.key + '=';
                }
                if (property.values || property.coordinates || property.key === 'jeka.version'
                    || property.key === 'jeka.kbean.default') {
                    item.command = { command: 'editor.action.triggerSuggest', title: 'Suggest values' };
                }
                item.sortText = '1' + property.key;
                items.push(item);
            }
        }

        const underscore = prefix.startsWith('_') ? '_' : '';
        const kbeanPrefix = parseKBeanKey(prefix.replace(/\.$/, '.x'));
        for (const className of this.workspace.allKBeanClassNames(baseDir)) {
            const name = kbeanName(className);
            const activation = new vscode.CompletionItem(`${underscore}@${name}=on`, vscode.CompletionItemKind.Class);
            activation.detail = className;
            activation.documentation = new vscode.MarkdownString(`Activates the KBean **${name}**.`);
            activation.range = range;
            activation.sortText = '0' + name;
            items.push(activation);

            // Fields are suggested once the KBean name is typed
            if (!kbeanPrefix || kbeanPrefix.bean !== name || kbeanPrefix.fieldPath === undefined) {
                const fieldsEntry = new vscode.CompletionItem(`${underscore}@${name}.`, vscode.CompletionItemKind.Module);
                fieldsEntry.detail = `Fields of ${className}`;
                fieldsEntry.range = range;
                fieldsEntry.sortText = '0' + name + '.';
                fieldsEntry.command = { command: 'editor.action.triggerSuggest', title: 'Suggest fields' };
                items.push(fieldsEntry);
                continue;
            }
            const info = await withTimeout(this.workspace.kbeanInfo(baseDir, className), DOC_WAIT_MS);
            for (const field of info?.fields ?? []) {
                const item = new vscode.CompletionItem(`${underscore}@${name}.${field.name}`, vscode.CompletionItemKind.Field);
                item.insertText = `${underscore}@${name}.${field.name}=`;
                item.detail = field.type;
                if (field.doc) {
                    item.documentation = new vscode.MarkdownString(field.doc);
                }
                item.range = range;
                item.sortText = '0' + name + '.' + field.name;
                if (field.type === 'boolean' || field.type?.startsWith('enum')) {
                    item.command = { command: 'editor.action.triggerSuggest', title: 'Suggest values' };
                }
                items.push(item);
            }
            // Keys suggested by @JkSuggest for a JkMultiValue field, once its path is typed ('@bundle.jpackage.options.all.')
            const fieldPathPrefix = prefix.endsWith('.') ? prefix.substring(prefix.indexOf('.') + 1, prefix.length - 1) : '';
            if (fieldPathPrefix !== '') {
                const { keys, terminal } = suggestedKeys(new ClassFinder(kbeanClasspath(baseDir)), className, fieldPathPrefix);
                for (const key of keys) {
                    const full = `${prefix}${key}`;
                    const item = new vscode.CompletionItem(full, vscode.CompletionItemKind.Property);
                    item.insertText = full + (terminal ? '=' : '.');
                    item.detail = 'Suggested key';
                    item.range = range;
                    item.sortText = '00' + full;
                    item.command = { command: 'editor.action.triggerSuggest', title: 'Suggest' };
                    items.push(item);
                }
            }
        }
        return new vscode.CompletionList(items, true);
    }

    private async valueItems(baseDir: string, key: string, lineText: string, position: vscode.Position):
        Promise<vscode.CompletionItem[] | vscode.CompletionList | undefined> {
        const { token, start } = tokenBefore(lineText, position.character);
        const end = tokenEnd(lineText, position.character);
        const range = new vscode.Range(position.line, start, position.line, end);
        const props = this.workspace.properties(baseDir);
        const normalizedKey = key.replace(/^[_+]/, '');

        if (isCoordinatesKey(normalizedKey)) {
            return new vscode.CompletionList(await this.coordinates.items(token, range, props), true);
        }
        const values = (list: string[], kind = vscode.CompletionItemKind.Value) => list.map((value, i) => {
            const item = new vscode.CompletionItem(value, kind);
            item.range = range;
            item.sortText = String(i).padStart(4, '0');
            return item;
        });
        const kbeanKey = parseKBeanKey(normalizedKey);
        if (kbeanKey && !kbeanKey.fieldPath) {
            return values(['on', 'off']);
        }
        if (kbeanKey?.fieldPath) {
            const found = this.workspace.findKBean(baseDir, kbeanKey.bean);
            const finder = new ClassFinder(kbeanClasspath(baseDir));
            // @JkDepSuggest, read from the bytecode of the KBean classpath
            const dependency = found ? dependencySuggestion(finder, found.className, kbeanKey.fieldPath) : undefined;
            if (dependency?.kind === 'choices') {
                return values(dependency.values);
            }
            if (dependency?.kind === 'versions') {
                // Versions of the module on the download repos of the base, most recent first
                if (!this.coordinates.remoteEnabled() || !dependency.moduleId.includes(':')) {
                    return undefined;
                }
                const versions = await withTimeout(this.coordinates.versions(dependency.moduleId, props), 10000) ?? [];
                return values(versions.slice(0, 60), vscode.CompletionItemKind.Constant);
            }
            if (dependency?.kind === 'coordinates') {
                const search = token.trim() === '' ? dependency.hint : token;
                return new vscode.CompletionList(await this.coordinates.items(search, range, props), true);
            }
            // @JkSuggest values and enum constants
            const suggested = found ? suggestedValues(finder, found.className, kbeanKey.fieldPath) : [];
            if (suggested.length > 0) {
                return values(suggested);
            }
            const info = found ? found.local ?? await withTimeout(this.workspace.kbeanInfo(baseDir, found.className), DOC_WAIT_MS)
                : undefined;
            const field = info ? matchField(info.fields, kbeanKey.fieldPath) : undefined;
            if (field?.type === 'boolean' || field?.type === 'Boolean') {
                return values(['true', 'false']);
            }
            return undefined;
        }
        if (normalizedKey === 'jeka.version') {
            const versions = (await withTimeout(this.coordinates.versions('dev.jeka:jeka-core', props), 10000) ?? [])
                .filter(v => compareVersions(v, MIN_JEKA_VERSION) >= 0);
            return values(versions);
        }
        if (normalizedKey === 'jeka.kbean.default') {
            return values(this.workspace.allKBeanClassNames(baseDir).map(kbeanName), vscode.CompletionItemKind.Class);
        }
        const standard = findStandardProperty(normalizedKey);
        if (standard?.values) {
            return values(standard.values);
        }
        return undefined;
    }
}

export class DepsCompletionProvider implements vscode.CompletionItemProvider {

    constructor(private readonly workspace: JekaWorkspace, private readonly coordinates: CoordinateCompleter) {
    }

    async provideCompletionItems(document: vscode.TextDocument, position: vscode.Position):
        Promise<vscode.CompletionItem[] | vscode.CompletionList | undefined> {
        const lineText = document.lineAt(position.line).text;
        const before = lineText.substring(0, position.character);
        if (before.includes('#')) {
            return undefined;
        }
        const trimmed = before.trimStart();
        const start = before.length - trimmed.length;
        if (trimmed.startsWith('[') || trimmed === '') {
            const sectionRange = new vscode.Range(position.line, start, position.line, lineText.length);
            const sections = DEPS_SECTIONS.map((section, i) => {
                const item = new vscode.CompletionItem(`[${section.name}]`, vscode.CompletionItemKind.Folder);
                item.documentation = section.description;
                item.range = sectionRange;
                item.sortText = 'z' + i;
                return item;
            });
            if (trimmed.startsWith('[')) {
                return sections;
            }
            const baseDir = this.workspace.baseDirOf(document.uri.fsPath);
            const props = baseDir ? this.workspace.properties(baseDir) : undefined;
            const range = new vscode.Range(position.line, start, position.line, position.character);
            return [...await this.coordinates.items('', range, props), ...sections];
        }
        // Exclusions start with '!' or '!!'
        const exclusion = /^!{1,2}\s*/.exec(trimmed)?.[0] ?? '';
        // The range starts exactly at the token, so that version items can replace only what follows 'group:artifact:'
        const tokenStart = start + exclusion.length;
        const end = tokenEnd(lineText, position.character, ' \t#');
        const range = new vscode.Range(position.line, tokenStart, position.line, end);
        const baseDir = this.workspace.baseDirOf(document.uri.fsPath);
        const props = baseDir ? this.workspace.properties(baseDir) : undefined;
        const token = lineText.substring(tokenStart, position.character).trimEnd();
        return new vscode.CompletionList(await this.coordinates.items(token, range, props), true);
    }
}

/** Completion of coordinates in the strings of JeKa annotations in Java and Kotlin code. */
export class CodeDependencyCompletionProvider implements vscode.CompletionItemProvider {

    constructor(private readonly workspace: JekaWorkspace, private readonly coordinates: CoordinateCompleter) {
    }

    async provideCompletionItems(document: vscode.TextDocument, position: vscode.Position):
        Promise<vscode.CompletionList | undefined> {
        const lineText = document.lineAt(position.line).text;
        const before = lineText.substring(0, position.character);
        // Inside a string literal of @JkDep(...), or of dependency calls in jeka-src
        const m = /@(JkDep)\s*\(\s*(?:value\s*=\s*)?(?:\{\s*)?(?:"[^"]*"\s*,\s*)*"([^"]*)$/.exec(before);
        const inDepsCall = document.uri.fsPath.split(path.sep).includes('jeka-src')
            && /\.(add|and|addCompileOnly|addRuntimeOnly|addTest|andFile)\s*\(\s*"([^"]*)$/.exec(before);
        const match = m ?? inDepsCall;
        if (!match) {
            return undefined;
        }
        const token = match[2];
        const start = position.character - token.length;
        let end = position.character;
        while (end < lineText.length && lineText[end] !== '"') {
            end++;
        }
        const baseDir = this.workspace.baseDirOf(document.uri.fsPath);
        const props = baseDir ? this.workspace.properties(baseDir) : undefined;
        const range = new vscode.Range(position.line, start, position.line, end);
        return new vscode.CompletionList(await this.coordinates.items(token, range, props), true);
    }
}

export const DEPS_SELECTOR: vscode.DocumentSelector = [
    { language: 'jeka-deps' },
    { pattern: '**/jeka.project.deps' },
];

export const CODE_SELECTOR: vscode.DocumentSelector = [
    { language: 'java', scheme: 'file' },
    { language: 'kotlin', scheme: 'file' },
];

export function isPropertiesFile(file: string): boolean {
    return path.basename(file) === PROPERTIES_FILE;
}

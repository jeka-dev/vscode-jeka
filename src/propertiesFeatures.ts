/*
 * jeka.properties support: hover and go-to-definition on KBean keys, and diagnostics of unresolved ones,
 * as the reference contributor and annotator of the IntelliJ plugin.
 */

import * as path from 'path';
import * as vscode from 'vscode';
import { ClassFinder, kbeanClasspath } from './core/bytecode';
import { KBeanInfo, kbeanName, kbeanNameMatches } from './core/kbeans';
import { matchField, parseKBeanKey } from './core/keys';
import { CMD_PREFIX, parsePropertyEntries, PropertyEntry, PROPERTIES_FILE } from './core/properties';
import { findStandardProperty } from './core/standardProperties';
import { locateInClasspath } from './javaNavigation';
import { JekaWorkspace } from './workspace';

export const PROPERTIES_SELECTOR: vscode.DocumentSelector = [
    { language: 'jeka-properties' },
    { pattern: `**/${PROPERTIES_FILE}` },
];

function entryAt(document: vscode.TextDocument, position: vscode.Position): PropertyEntry | undefined {
    return parsePropertyEntries(document.getText())
        .find(e => e.line === position.line && position.character >= e.keyStart && position.character <= e.keyEnd);
}

async function kbeanOf(workspace: JekaWorkspace, baseDir: string, beanName: string): Promise<KBeanInfo | undefined> {
    const found = workspace.findKBean(baseDir, beanName);
    if (!found) {
        return undefined;
    }
    return found.local ?? workspace.kbeanInfo(baseDir, found.className);
}

export class PropertiesHoverProvider implements vscode.HoverProvider {

    constructor(private readonly workspace: JekaWorkspace) {
    }

    async provideHover(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Hover | undefined> {
        const entry = entryAt(document, position);
        const baseDir = this.workspace.baseDirOf(document.uri.fsPath);
        if (!entry || !baseDir) {
            return undefined;
        }
        const range = new vscode.Range(entry.line, entry.keyStart, entry.line, entry.keyEnd);
        const kbeanKey = parseKBeanKey(entry.key);
        if (kbeanKey) {
            const info = await kbeanOf(this.workspace, baseDir, kbeanKey.bean);
            if (!info) {
                return undefined;
            }
            const md = new vscode.MarkdownString();
            if (!kbeanKey.fieldPath) {
                md.appendMarkdown(`**KBean ${info.name}** — \`${info.className}\``);
                if (info.doc) {
                    md.appendMarkdown('\n\n' + info.doc);
                }
                md.appendMarkdown('\n\n`on` activates the KBean, `off` deactivates it.');
                return new vscode.Hover(md, range);
            }
            const field = matchField(info.fields, kbeanKey.fieldPath);
            if (!field) {
                return undefined;
            }
            md.appendMarkdown(`**${info.name}.${field.name}**`);
            if (field.type) {
                md.appendMarkdown(` _${field.type}_`);
            }
            if (field.doc) {
                md.appendMarkdown('\n\n' + field.doc);
            }
            return new vscode.Hover(md, range);
        }
        const key = entry.key.replace(/^[_+]/, '');
        const standard = findStandardProperty(key);
        if (standard) {
            return new vscode.Hover(new vscode.MarkdownString(`**${standard.key}**\n\n${standard.description}`), range);
        }
        return undefined;
    }
}

export class PropertiesDefinitionProvider implements vscode.DefinitionProvider {

    constructor(private readonly workspace: JekaWorkspace) {
    }

    async provideDefinition(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Location | undefined> {
        const entry = entryAt(document, position);
        const baseDir = this.workspace.baseDirOf(document.uri.fsPath);
        const kbeanKey = entry ? parseKBeanKey(entry.key) : undefined;
        if (!kbeanKey || !baseDir) {
            return undefined;
        }
        const found = this.workspace.findKBean(baseDir, kbeanKey.bean);
        const local = found?.local;
        if (local) {
            const location = kbeanKey.fieldPath
                ? matchField(local.fields, kbeanKey.fieldPath)?.location ?? local.location
                : local.location;
            if (location) {
                return new vscode.Location(vscode.Uri.file(location.file), new vscode.Position(location.line, 0));
            }
        }
        // KBean of the classpath (jeka-core, plugins): resolved through the Java extension
        return found ? locateInClasspath(new ClassFinder(kbeanClasspath(baseDir)).superClasses(found.className),
            kbeanKey.fieldPath) : undefined;
    }
}

/**
 * Flags '@bean.field' keys matching no field of the KBean. Only KBeans whose fields are known are checked:
 * local ones, and the ones whose documentation has been computed.
 */
export class PropertiesDiagnostics implements vscode.Disposable {

    private readonly collection = vscode.languages.createDiagnosticCollection('jeka');
    private readonly disposables: vscode.Disposable[] = [];
    private timer: NodeJS.Timeout | undefined;

    constructor(private readonly workspace: JekaWorkspace) {
        this.disposables.push(
            this.collection,
            vscode.workspace.onDidOpenTextDocument(doc => this.update(doc, true)),
            vscode.workspace.onDidChangeTextDocument(event => this.schedule(event.document)),
            vscode.workspace.onDidCloseTextDocument(doc => this.collection.delete(doc.uri)),
            workspace.onDidChange(() => vscode.workspace.textDocuments.forEach(doc => this.update(doc, false))),
            vscode.workspace.onDidChangeConfiguration(event => {
                if (event.affectsConfiguration('jeka.diagnostics')) {
                    vscode.workspace.textDocuments.forEach(doc => this.update(doc, false));
                }
            }),
        );
        vscode.workspace.textDocuments.forEach(doc => this.update(doc, true));
    }

    dispose() {
        this.disposables.forEach(d => d.dispose());
    }

    private schedule(document: vscode.TextDocument) {
        if (this.timer) {
            clearTimeout(this.timer);
        }
        this.timer = setTimeout(() => this.update(document, false), 500);
    }

    private update(document: vscode.TextDocument, opening: boolean) {
        if (path.basename(document.uri.fsPath) !== PROPERTIES_FILE || document.uri.scheme !== 'file') {
            return;
        }
        const baseDir = this.workspace.baseDirOf(document.uri.fsPath);
        if (!baseDir) {
            return;
        }
        if (opening) {
            this.workspace.prefetchDocs(baseDir);
        }
        const entries = parsePropertyEntries(document.getText());
        const diagnostics = this.deprecatedNames(document, baseDir, entries);
        if (!vscode.workspace.getConfiguration('jeka').get<boolean>('diagnostics.unresolvedKBeanProperties', true)) {
            this.collection.set(document.uri, diagnostics);
            return;
        }
        const knownClasses = this.workspace.cachedKBeanClasses(baseDir);
        for (const entry of entries) {
            const kbeanKey = parseKBeanKey(entry.key);
            if (!kbeanKey) {
                continue;
            }
            const range = new vscode.Range(entry.line, entry.keyStart, entry.line, entry.keyEnd);
            const found = this.workspace.findKBean(baseDir, kbeanKey.bean);
            if (!found) {
                // KBeans of the classpath are known once JeKa has run; plugins may be missing until then
                if (knownClasses.length > 0 && !kbeanKey.bean.includes('.')) {
                    const diagnostic = new vscode.Diagnostic(range,
                        `No KBean '${kbeanKey.bean}' found in the classpath of the last run. ` +
                        'Run or sync if it comes from a newly added plugin.', vscode.DiagnosticSeverity.Information);
                    diagnostic.source = 'jeka';
                    diagnostics.push(diagnostic);
                }
                continue;
            }
            if (!kbeanKey.fieldPath) {
                continue;
            }
            const info = this.workspace.cachedKBeanInfo(baseDir, found.className);
            if (!info || info.fields.length === 0) {
                continue;
            }
            if (!matchField(info.fields, kbeanKey.fieldPath)) {
                const diagnostic = new vscode.Diagnostic(range,
                    `KBean '${info.name}' has no field '${kbeanKey.fieldPath}'.`, vscode.DiagnosticSeverity.Warning);
                diagnostic.source = 'jeka';
                diagnostics.push(diagnostic);
            }
        }
        this.collection.set(document.uri, diagnostics);
    }

    /**
     * Flags the former names of renamed KBeans ('base' for 'jekasrc', 'nodeJs' for 'nodejs' since JeKa 0.12), which
     * JeKa still accepts with a warning: in '@bean' keys, 'jeka.kbean.default' and 'bean:' tokens of commands.
     */
    private deprecatedNames(document: vscode.TextDocument, baseDir: string,
                            entries: PropertyEntry[]): vscode.Diagnostic[] {
        const result: vscode.Diagnostic[] = [];
        const check = (name: string, line: number, start: number) => {
            const found = this.workspace.findKBean(baseDir, name);
            if (!found || kbeanNameMatches(found.className, name)) {
                return;
            }
            const range = new vscode.Range(line, start, line, start + name.length);
            const diagnostic = new vscode.Diagnostic(range,
                `KBean name '${name}' is deprecated: use '${kbeanName(found.className)}' instead.`,
                vscode.DiagnosticSeverity.Warning);
            diagnostic.source = 'jeka';
            diagnostic.code = DEPRECATED_KBEAN_NAME;
            diagnostic.tags = [vscode.DiagnosticTag.Deprecated];
            result.push(diagnostic);
        };
        for (const entry of entries) {
            const lineText = document.lineAt(entry.line).text;
            const kbeanKey = parseKBeanKey(entry.key);
            if (kbeanKey) {
                check(kbeanKey.bean, entry.line, lineText.indexOf('@', entry.keyStart) + 1);
                continue;
            }
            const key = entry.key.replace(/^[_+]/, '');
            const valueText = lineText.substring(entry.valueStart);
            if (key === 'jeka.kbean.default') {
                const name = valueText.trim();
                if (name !== '') {
                    check(name, entry.line, entry.valueStart + valueText.indexOf(name));
                }
            } else if (key.startsWith(CMD_PREFIX) || key.startsWith('jeka.program.build')) {
                // 'bean:' tokens of the first line of the command
                for (const m of valueText.matchAll(/(^|\s)([A-Za-z][\w$]*):(?=\s|$)/g)) {
                    check(m[2], entry.line, entry.valueStart + m.index! + m[1].length);
                }
            }
        }
        return result;
    }
}

const DEPRECATED_KBEAN_NAME = 'deprecated-kbean-name';

/** Quick fix of deprecated KBean names: replaces them with the current one. */
export class PropertiesCodeActionProvider implements vscode.CodeActionProvider {

    static readonly metadata: vscode.CodeActionProviderMetadata = {
        providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
    };

    provideCodeActions(document: vscode.TextDocument, _range: vscode.Range,
                       context: vscode.CodeActionContext): vscode.CodeAction[] {
        const result: vscode.CodeAction[] = [];
        for (const diagnostic of context.diagnostics) {
            const newName = diagnostic.code === DEPRECATED_KBEAN_NAME
                ? /use '([^']+)' instead/.exec(diagnostic.message)?.[1] : undefined;
            if (!newName) {
                continue;
            }
            const action = new vscode.CodeAction(`Replace with '${newName}'`, vscode.CodeActionKind.QuickFix);
            action.edit = new vscode.WorkspaceEdit();
            action.edit.replace(document.uri, diagnostic.range, newName);
            action.diagnostics = [diagnostic];
            action.isPreferred = true;
            result.push(action);
        }
        return result;
    }
}

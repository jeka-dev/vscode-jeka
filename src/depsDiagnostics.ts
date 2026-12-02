/*
 * Flags coordinates of 'jeka.project.deps' whose module or version does not exist in the download repositories.
 */

import * as path from 'path';
import * as vscode from 'vscode';
import { CoordinateCompleter } from './completion';
import { isPlainVersion, parseDepsCoordinates } from './core/depsFile';
import { downloadRepos } from './core/maven';
import { JekaWorkspace } from './workspace';

const DEPS_FILE = 'jeka.project.deps';

export class DepsDiagnostics implements vscode.Disposable {

    private readonly collection = vscode.languages.createDiagnosticCollection('jeka-deps');
    private readonly disposables: vscode.Disposable[] = [];
    private readonly timers = new Map<string, NodeJS.Timeout>();

    constructor(private readonly workspace: JekaWorkspace, private readonly coordinates: CoordinateCompleter) {
        this.disposables.push(
            this.collection,
            vscode.workspace.onDidOpenTextDocument(doc => this.update(doc)),
            vscode.workspace.onDidChangeTextDocument(event => this.schedule(event.document)),
            vscode.workspace.onDidCloseTextDocument(doc => this.collection.delete(doc.uri)),
            vscode.workspace.onDidGrantWorkspaceTrust(() => this.updateAll()),
            vscode.workspace.onDidChangeConfiguration(event => {
                if (event.affectsConfiguration('jeka.diagnostics') || event.affectsConfiguration('jeka.completion')) {
                    this.updateAll();
                }
            }),
        );
        this.updateAll();
    }

    dispose() {
        this.timers.forEach(timer => clearTimeout(timer));
        this.disposables.forEach(d => d.dispose());
    }

    private updateAll() {
        vscode.workspace.textDocuments.forEach(doc => this.update(doc));
    }

    private schedule(document: vscode.TextDocument) {
        const key = document.uri.toString();
        clearTimeout(this.timers.get(key));
        this.timers.set(key, setTimeout(() => {
            this.timers.delete(key);
            this.update(document);
        }, 800));
    }

    private async update(document: vscode.TextDocument) {
        if (path.basename(document.uri.fsPath) !== DEPS_FILE || document.uri.scheme !== 'file') {
            return;
        }
        // Repositories come from jeka.properties, with credentials: only queried in trusted workspaces
        if (!vscode.workspace.isTrusted || !this.coordinates.remoteEnabled()
            || !vscode.workspace.getConfiguration('jeka').get<boolean>('diagnostics.unresolvedDependencies', true)) {
            this.collection.delete(document.uri);
            return;
        }
        const version = document.version;
        const baseDir = this.workspace.baseDirOf(document.uri.fsPath);
        const props = baseDir ? this.workspace.properties(baseDir) : undefined;
        const repos = downloadRepos(props).map(r => r.url).join(', ');
        const entries = parseDepsCoordinates(document.getText());
        const results = await Promise.all(entries.map(async entry => {
            const versions = await this.coordinates.moduleVersions(entry.moduleId, props);
            if (!versions) {
                return undefined;  // repositories unreachable: nothing can be told
            }
            if (versions.length === 0) {
                const diagnostic = new vscode.Diagnostic(
                    new vscode.Range(entry.line, entry.moduleStart, entry.line, entry.moduleEnd),
                    `Module '${entry.moduleId}' not found in ${repos}.`,
                    entry.exclusion ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error);
                diagnostic.source = 'jeka';
                return diagnostic;
            }
            if (entry.version && !entry.exclusion && isPlainVersion(entry.version) && !versions.includes(entry.version)) {
                const diagnostic = new vscode.Diagnostic(
                    new vscode.Range(entry.line, entry.versionStart, entry.line, entry.versionEnd),
                    `Version '${entry.version}' of '${entry.moduleId}' not found in ${repos}. ` +
                    `Latest is '${versions[0]}'.`, vscode.DiagnosticSeverity.Error);
                diagnostic.source = 'jeka';
                return diagnostic;
            }
            return undefined;
        }));
        // The document may have been edited or closed meanwhile
        if (document.isClosed || document.version !== version) {
            return;
        }
        this.collection.set(document.uri, results.filter((d): d is vscode.Diagnostic => d !== undefined));
    }
}

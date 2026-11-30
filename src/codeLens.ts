/*
 * Run/Debug code lenses on KBean methods (Java and Kotlin) and on 'jeka.cmd.*' commands of jeka.properties,
 * as the gutter icons of the IntelliJ plugin.
 */

import * as path from 'path';
import * as vscode from 'vscode';
import { kbeanNameMatches, parseSource, selectKBeans } from './core/kbeans';
import { CMD_PREFIX, parsePropertyEntries, PROPERTIES_FILE } from './core/properties';
import { JekaWorkspace } from './workspace';

export const RUN_ARGS_COMMAND = 'jeka.runArgs';

export class JekaCodeLensProvider implements vscode.CodeLensProvider {

    private readonly changeEmitter = new vscode.EventEmitter<void>();
    readonly onDidChangeCodeLenses = this.changeEmitter.event;

    constructor(private readonly workspace: JekaWorkspace) {
        workspace.onDidChange(() => this.changeEmitter.fire());
    }

    provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
        const file = document.uri.fsPath;
        const baseDir = this.workspace.baseDirOf(file);
        if (!baseDir) {
            return [];
        }
        if (path.basename(file) === PROPERTIES_FILE) {
            return this.propertiesLenses(document, baseDir);
        }
        const text = document.getText();
        if (!text.includes('KBean')) {
            return [];
        }
        const kbeans = selectKBeans(parseSource(text, file), this.workspace.cachedKBeanClasses(baseDir));
        const allClassNames = this.workspace.allKBeanClassNames(baseDir);
        const result: vscode.CodeLens[] = [];
        for (const kbean of kbeans) {
            // Use the class name when the short name is ambiguous
            const ambiguous = allClassNames.filter(cls => kbeanNameMatches(cls, kbean.name)).length > 1;
            const beanName = ambiguous ? kbean.className : kbean.name;
            const ownMethods = kbean.methods.filter(m => m.location?.file === file);
            for (const method of ownMethods) {
                const range = new vscode.Range(method.location!.line, 0, method.location!.line, 0);
                const args = [`${beanName}:`, method.name];
                result.push(lens(range, '$(play) Run', baseDir, args, false, `jeka ${beanName}: ${method.name}`));
                result.push(lens(range, '$(debug-alt) Debug', baseDir, args, true, `jeka ${beanName}: ${method.name}`));
            }
        }
        return result;
    }

    private propertiesLenses(document: vscode.TextDocument, baseDir: string): vscode.CodeLens[] {
        const result: vscode.CodeLens[] = [];
        for (const entry of parsePropertyEntries(document.getText())) {
            const key = entry.key.startsWith('_') ? entry.key.substring(1) : entry.key;
            if (!key.startsWith(CMD_PREFIX) || key.startsWith(CMD_PREFIX + '_append')) {
                continue;
            }
            const name = key.substring(CMD_PREFIX.length);
            if (name === '') {
                continue;
            }
            const range = new vscode.Range(entry.line, 0, entry.line, 0);
            result.push(lens(range, '$(play) Run', baseDir, [`::${name}`], false, `jeka ::${name}`));
            result.push(lens(range, '$(debug-alt) Debug', baseDir, [`::${name}`], true, `jeka ::${name}`));
        }
        return result;
    }
}

function lens(range: vscode.Range, title: string, baseDir: string, args: string[], debug: boolean,
              tooltip: string): vscode.CodeLens {
    return new vscode.CodeLens(range, {
        title,
        tooltip: (debug ? 'Debug ' : 'Run ') + tooltip,
        command: RUN_ARGS_COMMAND,
        arguments: [baseDir, args, debug],
    });
}

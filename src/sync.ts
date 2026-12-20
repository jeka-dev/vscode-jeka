/*
 * Synchronization of the IDE with JeKa: runs 'jeka eclipse: sync' (or 'intellij: sync'), so that the
 * Language Support for Java extension sees the dependencies and source folders computed by JeKa.
 * As the IntelliJ plugin does, a failed sync is retried once with '--force'.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { completeJekaSrcEclipseFiles, hasJekaClasspath } from './core/eclipse';
import { JEKA_SRC_DIR, PROJECT_DEPS_FILE } from './core/locations';
import { PROPERTIES_FILE } from './core/properties';
import { JekaRunner } from './runner';
import { JekaWorkspace } from './workspace';

const JAVA_EXTENSION = 'redhat.java';
const SYNC_FILES = new Set([PROPERTIES_FILE, PROJECT_DEPS_FILE]);

export type IdeKind = 'eclipse' | 'intellij' | 'none';

export class SyncService implements vscode.Disposable {

    private readonly statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    private readonly pendingBases = new Set<string>();
    private readonly disposables: vscode.Disposable[] = [];
    private running: Promise<unknown> = Promise.resolve();

    constructor(private readonly workspace: JekaWorkspace, private readonly runner: JekaRunner) {
        this.statusItem.command = 'jeka.syncPending';
        this.disposables.push(
            this.statusItem,
            vscode.commands.registerCommand('jeka.syncPending', () => this.syncPending()),
            vscode.workspace.onDidSaveTextDocument(doc => this.documentSaved(doc)),
        );
    }

    dispose() {
        this.disposables.forEach(d => d.dispose());
    }

    private ide(): IdeKind {
        return vscode.workspace.getConfiguration('jeka').get<IdeKind>('sync.ide', 'eclipse');
    }

    private documentSaved(doc: vscode.TextDocument) {
        if (!vscode.workspace.getConfiguration('jeka').get<boolean>('sync.notifyOnChange', true)) {
            return;
        }
        const file = doc.uri.fsPath;
        const name = path.basename(file);
        const inJekaSrc = file.split(path.sep).includes(JEKA_SRC_DIR) && /\.(java|kt)$/.test(name);
        // In jeka-src, only dependency declarations change what a sync computes
        if (!SYNC_FILES.has(name) && !(inJekaSrc && /@Jk(Dep|InjectClasspath)\b/.test(doc.getText()))) {
            return;
        }
        const baseDir = this.workspace.baseDirOf(file);
        if (baseDir) {
            this.pendingBases.add(baseDir);
            this.updateStatus();
        }
    }

    private updateStatus() {
        const count = this.pendingBases.size;
        void vscode.commands.executeCommand('setContext', 'jeka.syncNeeded', count > 0);
        if (count === 0) {
            this.statusItem.hide();
            return;
        }
        const names = [...this.pendingBases].map(dir => path.basename(dir)).join(', ');
        this.statusItem.text = '$(sync) JeKa sync';
        this.statusItem.tooltip = `JeKa files changed in ${names}. Click to sync.`;
        this.statusItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
        this.statusItem.show();
    }

    private async syncPending() {
        const bases = [...this.pendingBases];
        for (const baseDir of bases) {
            await this.sync(baseDir);
        }
    }

    /** Syncs bases one after the other, as JeKa may share caches between them. */
    sync(baseDir: string, options: { silentSuccess?: boolean } = {}): Promise<boolean> {
        const next = this.running.then(() => this.doSync(baseDir, options));
        this.running = next.catch(() => undefined);
        return next;
    }

    async syncAll(): Promise<void> {
        const bases = this.workspace.baseDirs();
        if (bases.length === 0) {
            void vscode.window.showInformationMessage('No JeKa base found in the workspace.');
            return;
        }
        let failures = 0;
        for (const baseDir of bases) {
            if (!(await this.sync(baseDir, { silentSuccess: true }))) {
                failures++;
            }
        }
        if (failures === 0) {
            void vscode.window.setStatusBarMessage(`$(check) JeKa: ${bases.length} base(s) synchronized`, 5000);
        }
    }

    /** Syncs, on workspace opening, the bases that have never been synchronized. */
    async syncUnsyncedBases() {
        if (!vscode.workspace.getConfiguration('jeka').get<boolean>('sync.onOpen', false)) {
            return;
        }
        const ide = this.ide();
        if (ide === 'none' || !vscode.workspace.isTrusted) {
            return;
        }
        for (const baseDir of this.workspace.baseDirs()) {
            if (this.workspace.properties(baseDir).get('jeka.ide.skip-sync')?.trim() === 'true') {
                continue;
            }
            const marker = ide === 'eclipse' ? '.classpath' : '.idea';
            if (!fs.existsSync(path.join(baseDir, marker)) && !fs.readdirSync(baseDir).some(f => f.endsWith('.iml'))) {
                await this.sync(baseDir, { silentSuccess: true });
            }
        }
    }

    private async doSync(baseDir: string, options: { silentSuccess?: boolean }): Promise<boolean> {
        if (!this.runner.ensureTrusted()) {
            return false;
        }
        const ide = this.ide();
        if (ide === 'none') {
            void vscode.window.showInformationMessage('JeKa: IDE synchronization is disabled (setting jeka.sync.ide).');
            return false;
        }
        await vscode.workspace.saveAll(false);
        const location = this.workspace.location(baseDir);
        const name = path.basename(baseDir);
        const hadDotProject = fs.existsSync(path.join(baseDir, '.project'));
        // By default, JeKa writes Eclipse paths relative to the JEKA_USER_HOME classpath variable, which the
        // Java extension of VS Code doesn't define: absolute paths are required.
        const logDuration = this.workspace.jekaNames(baseDir).logDuration;
        const baseArgs = ide === 'eclipse'
            ? ['eclipse:', 'sync', 'useVarPath=false', logDuration, '--stacktrace']
            : [`${ide}:`, 'sync', logDuration, '--stacktrace'];
        if (location.childRelativePath) {
            baseArgs.push(`-cb=${location.childRelativePath}`);
        }
        const success = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: `JeKa: synchronizing ${name}`,
            cancellable: true,
        }, async (_progress, token) => {
            let result = await this.runner.runCaptured(location.runDir, [...baseArgs, '-cw'], { token });
            if (!result) {
                return false;
            }
            if (result.exitCode !== 0 && !token.isCancellationRequested) {
                this.runner.output.appendLine('\nFirst sync attempt failed: retrying with --force.');
                result = await this.runner.runCaptured(location.runDir, [...baseArgs, '-cw', '--force'], { token });
            }
            return result !== undefined && result.exitCode === 0;
        });
        this.workspace.invalidateBase(baseDir);
        if (!success) {
            const choice = await vscode.window.showErrorMessage(`JeKa sync failed on ${name}.`, 'Show Output');
            if (choice) {
                this.runner.output.show(true);
            }
            return false;
        }
        this.pendingBases.delete(baseDir);
        this.updateStatus();
        if (ide === 'eclipse') {
            if (this.workspace.moduleKind(baseDir) === 'project') {
                // A jeka-src only .classpath would lack the project dependencies: better tell than hide it
                if (!hasJekaClasspath(baseDir)) {
                    this.runner.output.appendLine(`'eclipse: sync' wrote no .classpath for project ${baseDir}`);
                    void vscode.window.showWarningMessage(
                        `JeKa sync of ${name} produced no .classpath: Java code won't see the project dependencies.`,
                        'Show Output').then(choice => choice && this.runner.output.show(true));
                }
            } else if (completeJekaSrcEclipseFiles(baseDir, !hadDotProject)) {
                this.runner.output.appendLine(`Generated .classpath for jeka-src in ${baseDir}`);
            }
            await this.notifyJavaExtension(baseDir, !hadDotProject);
        }
        if (!options.silentSuccess) {
            void vscode.window.setStatusBarMessage(`$(check) JeKa: ${name} synchronized`, 5000);
        }
        return true;
    }

    /**
     * The Java extension watches .classpath files of imported projects. A project whose .project file
     * has just been created needs to be imported.
     */
    private async notifyJavaExtension(baseDir: string, newProject: boolean) {
        const java = vscode.extensions.getExtension(JAVA_EXTENSION);
        if (!java || !java.isActive) {
            return;
        }
        const classpath = vscode.Uri.file(path.join(baseDir, '.classpath'));
        try {
            if (newProject) {
                await vscode.commands.executeCommand('java.project.import');
                void this.offerJavaWorkspaceClean(path.basename(baseDir));
            } else {
                await vscode.commands.executeCommand('java.projectConfiguration.update', classpath);
            }
        } catch {
            // Commands differ between versions of the Java extension: its file watchers do the job anyway
        }
    }

    /**
     * Before its first sync, a base has no .project: the Java extension may then have made an 'invisible project'
     * of it, guessing source folders from the opened files (e.g. jeka-src/app instead of jeka-src). That project
     * survives the import of the Eclipse project and keeps claiming some files, which then miss the classpath.
     * Only a clean of the Java extension workspace removes it.
     */
    private async offerJavaWorkspaceClean(name: string) {
        const clean = 'Clean Java Workspace';
        const choice = await vscode.window.showInformationMessage(
            `JeKa: ${name} is now a Java project. If the Java extension still reports unresolved imports in some ` +
            'files, clean its workspace (VS Code reloads; your files are not touched).', clean);
        if (choice === clean) {
            // 'true' skips the confirmation of the Java extension: the user just confirmed
            await vscode.commands.executeCommand('java.clean.workspace', true);
        }
    }
}

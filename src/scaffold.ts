/*
 * Scaffolding of JeKa bases, with the templates of the IntelliJ plugin, then synchronization.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { isJeka012, jekaNames, parseJekaVersion } from './core/jekaVersions';
import { compareVersions } from './core/maven';
import { PROPERTIES_FILE } from './core/properties';
import { BUILTIN_TEMPLATES, JEKA_VERSION_TOKEN, PROJECT_LAYOUT_TOKEN, resolveTemplateArgs, ScaffoldTemplate } from './core/templates';
import { CoordinateCompleter } from './completion';
import { JekaRunner } from './runner';
import { SyncService } from './sync';
import { JekaWorkspace } from './workspace';

const MIN_VERSION = '0.11.67';

export class ScaffoldService {

    constructor(private readonly workspace: JekaWorkspace,
                private readonly runner: JekaRunner,
                private readonly sync: SyncService,
                private readonly coordinates: CoordinateCompleter) {
    }

    private templates(): ScaffoldTemplate[] {
        const custom = vscode.workspace.getConfiguration('jeka').get<ScaffoldTemplate[]>('scaffold.templates', []);
        return [...BUILTIN_TEMPLATES, ...custom.filter(t => t && t.name && t.args)];
    }

    async scaffold(target?: vscode.Uri | string) {
        const dir = await this.targetDir(target);
        if (!dir) {
            return;
        }
        const template = await vscode.window.showQuickPick(this.templates().map(t => ({
            label: t.name,
            detail: t.description,
            description: t.args.replace(JEKA_VERSION_TOKEN, '<version>').replace(PROJECT_LAYOUT_TOKEN, '').trim(),
            template: t,
        })), { title: `Scaffold a JeKa base in ${path.basename(dir)}`, placeHolder: 'Template', matchOnDetail: true });
        if (!template) {
            return;
        }
        let simpleLayout = false;
        if (template.template.args.includes(PROJECT_LAYOUT_TOKEN)) {
            const layout = await vscode.window.showQuickPick([
                { label: 'Standard layout', detail: 'src/main/java, src/main/resources, src/test/java...', simple: false },
                { label: 'Simple layout', detail: 'src for sources and resources, test for tests', simple: true },
            ], { title: 'Project layout' });
            if (!layout) {
                return;
            }
            simpleLayout = layout.simple;
        }
        const jekaVersion = await this.pickJekaVersion();
        if (jekaVersion === undefined) {
            return;
        }
        // The picked version runs the scaffold, so that the generated code matches it (JeKa 0.12 renamed BaseKBean).
        const versionArgs = jekaVersion !== '' ? [`-Djeka.version=${jekaVersion}`] : [];
        const runningVersion = jekaVersion !== '' ? jekaVersion : await this.scriptVersion(dir);
        const kbean = jekaNames(isJeka012(runningVersion)).jekasrcKBean;
        await this.run(dir, [...versionArgs,
            ...resolveTemplateArgs(template.template.args, jekaVersion, simpleLayout, kbean)]);
    }

    /** Version of JeKa run by the jeka script in the dir, without 'jeka.version'; undefined if unknown. */
    private async scriptVersion(dir: string): Promise<string | undefined> {
        fs.mkdirSync(dir, { recursive: true });
        const result = await this.runner.runCaptured(dir, ['--version'], { silent: true, noExtraOptions: true });
        if (!result || result.exitCode !== 0) {
            return undefined;
        }
        return result.stdout.split(/\r?\n/).map(line => line.trim()).reverse().find(line => parseJekaVersion(line));
    }

    private async targetDir(target?: vscode.Uri | string): Promise<string | undefined> {
        if (typeof target === 'string') {
            return target;
        }
        if (target instanceof vscode.Uri) {
            try {
                const stat = await vscode.workspace.fs.stat(target);
                return stat.type === vscode.FileType.Directory ? target.fsPath : path.dirname(target.fsPath);
            } catch {
                return target.fsPath;
            }
        }
        const folders = vscode.workspace.workspaceFolders ?? [];
        const picked = await vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
            defaultUri: folders[0]?.uri,
            openLabel: 'Scaffold Here',
            title: 'Folder of the JeKa base to scaffold',
        });
        return picked?.[0]?.fsPath;
    }

    /** Returns the picked version, '' for no 'jeka.version', or undefined if cancelled. */
    private async pickJekaVersion(): Promise<string | undefined> {
        const versionsPromise = this.coordinates.versions('dev.jeka:jeka-core', undefined)
            .then(versions => versions.filter(v => compareVersions(v, MIN_VERSION) >= 0 && !/SNAPSHOT/i.test(v)))
            .catch(() => [] as string[]);
        const items = versionsPromise.then(versions => [
            ...versions.map((v, i) => ({ label: v, description: i === 0 ? 'latest' : undefined, version: v })),
            { label: 'None', description: 'Don\'t set jeka.version: use the version of the jeka script', version: '' },
        ]);
        const picked = await vscode.window.showQuickPick(items, {
            title: 'JeKa version to write in jeka.properties',
            placeHolder: 'jeka.version',
        });
        return picked?.version;
    }

    private async run(dir: string, args: string[]) {
        fs.mkdirSync(dir, { recursive: true });
        deleteBlankJekaProperties(dir);
        const result = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: `JeKa: scaffolding ${path.basename(dir)}`,
            cancellable: true,
        }, (_p, token) => this.runner.runCaptured(dir, [...args, '--stacktrace', '--force'], { token }));
        if (!result) {
            return;
        }
        if (result.exitCode !== 0) {
            const choice = await vscode.window.showErrorMessage(`JeKa scaffold failed in ${path.basename(dir)}.`, 'Show Output');
            if (choice) {
                this.runner.output.show(true);
            }
            return;
        }
        this.workspace.invalidateAll();
        const inWorkspace = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(dir));
        if (!inWorkspace) {
            const choice = await vscode.window.showInformationMessage(
                `JeKa base scaffolded in ${dir}.`, 'Open Folder', 'Add to Workspace');
            if (choice === 'Open Folder') {
                await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(dir));
                return;
            }
            if (choice === 'Add to Workspace') {
                vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders?.length ?? 0, 0,
                    { uri: vscode.Uri.file(dir) });
            }
            return;
        }
        await this.sync.sync(dir);
        const props = path.join(dir, PROPERTIES_FILE);
        if (fs.existsSync(props)) {
            await vscode.window.showTextDocument(vscode.Uri.file(props), { preview: true });
        }
    }
}

/*
 * JeKa scaffold keeps an existing jeka.properties untouched, so a blank one would prevent the generated
 * properties from being written.
 */
function deleteBlankJekaProperties(dir: string) {
    const file = path.join(dir, PROPERTIES_FILE);
    try {
        if (fs.statSync(file).isFile() && fs.readFileSync(file, 'utf8').trim() === '') {
            fs.rmSync(file);
        }
    } catch {
        // no file
    }
}

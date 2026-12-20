import * as path from 'path';
import * as vscode from 'vscode';
import { JekaCodeLensProvider, RUN_ARGS_COMMAND } from './codeLens';
import {
    CODE_SELECTOR, CodeDependencyCompletionProvider, CoordinateCompleter, DEPS_SELECTOR, DepsCompletionProvider,
    PropertiesCompletionProvider,
} from './completion';
import { formatCommandLine, parseCommandLine } from './core/cli';
import { kbeanNameMatches } from './core/kbeans';
import { cmdShorthands } from './core/properties';
import { DepsDiagnostics } from './depsDiagnostics';
import { installDistribution } from './distributions';
import { BaseNode, CmdNode, DepNode, JekaExplorer, KBeanNode, MethodNode, openCommand } from './explorer';
import {
    PROPERTIES_SELECTOR, PropertiesCodeActionProvider, PropertiesDefinitionProvider, PropertiesDiagnostics,
    PropertiesHoverProvider,
} from './propertiesFeatures';
import { JekaRunner, TASK_TYPE } from './runner';
import { ScaffoldService } from './scaffold';
import { SyncService } from './sync';
import { JekaWorkspace } from './workspace';

const HISTORY_KEY = 'jeka.commandLineHistory';

export function activate(context: vscode.ExtensionContext) {
    const workspace = new JekaWorkspace(context);
    const runner = new JekaRunner(workspace);
    workspace.setRunner(runner);
    const sync = new SyncService(workspace, runner);
    const explorer = new JekaExplorer(context, workspace, runner);
    const coordinates = new CoordinateCompleter();
    const scaffold = new ScaffoldService(workspace, runner, sync, coordinates);
    const treeView = vscode.window.createTreeView('jekaExplorer', { treeDataProvider: explorer, showCollapseAll: true });

    context.subscriptions.push(workspace, runner, sync, explorer, treeView, new PropertiesDiagnostics(workspace),
        new DepsDiagnostics(workspace, coordinates));

    // Language features
    const codeLensSelector: vscode.DocumentSelector = [
        ...CODE_SELECTOR as vscode.DocumentFilter[],
        ...PROPERTIES_SELECTOR as vscode.DocumentFilter[],
    ];
    context.subscriptions.push(
        vscode.languages.registerCodeLensProvider(codeLensSelector, new JekaCodeLensProvider(workspace)),
        vscode.languages.registerCompletionItemProvider(PROPERTIES_SELECTOR,
            new PropertiesCompletionProvider(workspace, coordinates), '@', '.', '=', ':', ',', ' '),
        vscode.languages.registerCompletionItemProvider(DEPS_SELECTOR,
            new DepsCompletionProvider(workspace, coordinates), ':', '.', '['),
        vscode.languages.registerCompletionItemProvider(CODE_SELECTOR,
            new CodeDependencyCompletionProvider(workspace, coordinates), '"', ':', '.'),
        vscode.languages.registerHoverProvider(PROPERTIES_SELECTOR, new PropertiesHoverProvider(workspace)),
        vscode.languages.registerDefinitionProvider(PROPERTIES_SELECTOR, new PropertiesDefinitionProvider(workspace)),
        vscode.languages.registerCodeActionsProvider(PROPERTIES_SELECTOR, new PropertiesCodeActionProvider(),
            PropertiesCodeActionProvider.metadata),
    );

    // Tasks
    context.subscriptions.push(vscode.tasks.registerTaskProvider(TASK_TYPE, {
        provideTasks: () => {
            const tasks: vscode.Task[] = [];
            for (const baseDir of workspace.baseDirs()) {
                for (const name of cmdShorthands(workspace.properties(baseDir)).keys()) {
                    const task = runner.createTask({ baseDir, args: [`::${name}`], name: `${path.basename(baseDir)}: ${name}` });
                    if (task) {
                        tasks.push(task);
                    }
                }
                if (workspace.moduleKind(baseDir) === 'project') {
                    for (const method of ['build', 'pack', 'test']) {
                        const task = runner.createTask({ baseDir, args: ['project:', method],
                            name: `${path.basename(baseDir)}: project: ${method}` });
                        if (task) {
                            task.group = method === 'test' ? vscode.TaskGroup.Test : vscode.TaskGroup.Build;
                            tasks.push(task);
                        }
                    }
                }
            }
            return tasks;
        },
        resolveTask: task => runner.resolveTaskDefinition(task),
    }));

    // Commands
    const resolveBase = async (arg?: unknown): Promise<string | undefined> => {
        if (arg instanceof BaseNode || arg instanceof KBeanNode || arg instanceof CmdNode || arg instanceof MethodNode) {
            return arg.baseDir;
        }
        if (arg instanceof vscode.Uri) {
            return workspace.baseDirOf(arg.fsPath);
        }
        if (typeof arg === 'string') {
            return arg;
        }
        const active = vscode.window.activeTextEditor?.document.uri;
        if (active?.scheme === 'file') {
            const fromEditor = workspace.baseDirOf(active.fsPath);
            if (fromEditor) {
                return fromEditor;
            }
        }
        return pickBase(workspace);
    };

    const runNode = async (node: unknown, debug: boolean, askArgs: boolean) => {
        if (!(node instanceof CmdNode || node instanceof MethodNode)) {
            return;
        }
        const runnable = node.runnable();
        let args = runnable.args;
        if (askArgs) {
            const extra = await vscode.window.showInputBox({
                title: `${debug ? 'Debug' : 'Run'} jeka ${runnable.label}`,
                prompt: 'Extra arguments, for example: --verbose or project: test.skip=true',
                placeHolder: '--verbose',
            });
            if (extra === undefined) {
                return;
            }
            args = [...args, ...parseCommandLine(extra)];
        }
        await runner.runInTerminal({ baseDir: runnable.baseDir, args, debug, name: `jeka ${formatCommandLine(args)}` });
    };

    const register = (id: string, handler: (...args: any[]) => unknown) =>
        context.subscriptions.push(vscode.commands.registerCommand(id, handler));

    register('jeka.sync', async (arg?: unknown) => {
        const baseDir = await resolveBase(arg);
        if (!baseDir && arg instanceof vscode.Uri) {
            void vscode.window.showInformationMessage(`${path.basename(arg.fsPath)} is not part of a JeKa base.`);
        }
        if (baseDir) {
            await sync.sync(baseDir);
            explorer.invalidateDeps(baseDir);
        }
    });
    register('jeka.syncAll', async () => {
        await sync.syncAll();
        explorer.invalidateDeps();
    });
    register('jeka.scaffold', (arg?: unknown) =>
        scaffold.scaffold(arg instanceof BaseNode ? arg.baseDir : arg instanceof vscode.Uri ? arg : undefined));
    register('jeka.refreshExplorer', () => {
        workspace.invalidateAll();
        explorer.invalidateDeps();
    });
    register('jeka.showOutput', () => runner.output.show(true));
    register('jeka.installDistribution', () => installDistribution(coordinates));
    register('jeka.showRuntimeInformation', async (arg?: unknown) => {
        const baseDir = await resolveBase(arg);
        if (baseDir) {
            await runner.runInTerminal({ baseDir, args: ['--inspect', '--stacktrace'], asChild: false,
                name: `jeka --inspect (${path.basename(baseDir)})` });
        }
    });
    register('jeka.openKBeanSource', async (arg?: unknown) => {
        const baseDir = await resolveBase(arg);
        if (!baseDir) {
            return;
        }
        const kbeans = workspace.localKBeans(baseDir).filter(bean => bean.location);
        if (kbeans.length === 0) {
            void vscode.window.showInformationMessage(`No KBean source found in ${path.basename(baseDir)}.`);
            return;
        }
        const picked = kbeans.length === 1 ? kbeans[0] : (await vscode.window.showQuickPick(
            kbeans.map(bean => ({ label: bean.name, description: bean.className, bean })),
            { title: 'KBean source to open' }))?.bean;
        if (picked?.location) {
            const command = openCommand(picked.location);
            await vscode.commands.executeCommand(command.command, ...(command.arguments ?? []));
        }
    });
    register('jeka.runCommandLine', async (arg?: unknown) => {
        const baseDir = await resolveBase(arg);
        if (baseDir) {
            await runCommandLine(context, workspace, runner, baseDir);
        }
    });
    register(RUN_ARGS_COMMAND, (baseDir: string, args: string[], debug: boolean) =>
        runner.runInTerminal({ baseDir, args, debug, name: `jeka ${formatCommandLine(args)}` }));
    register('jeka.node.run', (node: unknown) => runNode(node, false, false));
    register('jeka.node.debug', (node: unknown) => runNode(node, true, false));
    register('jeka.node.runWithArgs', (node: unknown) => runNode(node, false, true));
    register('jeka.node.debugWithArgs', (node: unknown) => runNode(node, true, true));
    register('jeka.node.open', async (node: unknown) => {
        if (node && typeof node === 'object' && 'kind' in node) {
            await explorer.open(node as never);
        }
    });
    register('jeka.node.copyCoordinate', async (node: unknown) => {
        if (node instanceof DepNode) {
            const dep = node.dependency;
            const version = dep.resolvedVersion ?? dep.declaredVersion;
            await vscode.env.clipboard.writeText(version ? `${dep.moduleId}:${version}` : dep.moduleId);
        }
    });

    // In Restricted Mode, nothing that runs JeKa happens (see JekaRunner#ensureTrusted): catch up once trusted
    context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => {
        workspace.invalidateAll();
        explorer.invalidateDeps();
        void sync.syncUnsyncedBases();
    }));

    // Initial state
    const bases = workspace.baseDirs();
    void vscode.commands.executeCommand('setContext', 'jeka.active', bases.length > 0);
    void sync.syncUnsyncedBases();
}

export function deactivate() {
    // Disposables are released by VS Code
}

async function pickBase(workspace: JekaWorkspace): Promise<string | undefined> {
    const bases = workspace.baseDirs();
    if (bases.length === 0) {
        void vscode.window.showInformationMessage('No JeKa base found in the workspace.', 'Scaffold...')
            .then(choice => choice && vscode.commands.executeCommand('jeka.scaffold'));
        return undefined;
    }
    if (bases.length === 1) {
        return bases[0];
    }
    const picked = await vscode.window.showQuickPick(bases.map(dir => ({
        label: path.basename(dir),
        description: vscode.workspace.asRelativePath(dir),
        dir,
    })), { title: 'JeKa base' });
    return picked?.dir;
}

/**
 * Asks for a command line, suggesting the history, the command shorthands and the KBean methods of the base.
 */
async function runCommandLine(context: vscode.ExtensionContext, workspace: JekaWorkspace, runner: JekaRunner,
                              baseDir: string) {
    const history = context.workspaceState.get<string[]>(HISTORY_KEY, []);
    type Item = vscode.QuickPickItem & { commandLine?: string; debug?: boolean };
    const suggestions: Item[] = [];
    if (history.length) {
        suggestions.push({ label: 'Recent', kind: vscode.QuickPickItemKind.Separator });
        history.forEach(line => suggestions.push({ label: line, commandLine: line, iconPath: new vscode.ThemeIcon('history') }));
    }
    const cmds = cmdShorthands(workspace.properties(baseDir));
    if (cmds.size) {
        suggestions.push({ label: 'Commands', kind: vscode.QuickPickItemKind.Separator });
        for (const [name, cmd] of cmds) {
            suggestions.push({ label: `::${name}`, description: cmd, commandLine: `::${name}`, iconPath: new vscode.ThemeIcon('terminal') });
        }
    }
    const kbeanItems: Item[] = [];
    for (const className of workspace.allKBeanClassNames(baseDir)) {
        const info = workspace.cachedKBeanInfo(baseDir, className);
        if (!info) {
            continue;
        }
        const ambiguous = workspace.allKBeanClassNames(baseDir).filter(cls => kbeanNameMatches(cls, info.name)).length > 1;
        const name = ambiguous ? className : info.name;
        for (const method of info.methods) {
            kbeanItems.push({ label: `${name}: ${method.name}`, description: method.doc?.split('\n')[0],
                commandLine: `${name}: ${method.name}`, iconPath: new vscode.ThemeIcon('symbol-method') });
        }
    }
    if (kbeanItems.length) {
        suggestions.push({ label: 'KBean methods', kind: vscode.QuickPickItemKind.Separator }, ...kbeanItems);
    }

    const quickPick = vscode.window.createQuickPick<Item>();
    quickPick.title = `Run JeKa in ${path.basename(baseDir)}`;
    quickPick.placeholder = 'Type a command line, for example: project: build --verbose, or pick a suggestion';
    quickPick.matchOnDescription = true;
    quickPick.items = suggestions;
    quickPick.buttons = [{ iconPath: new vscode.ThemeIcon('debug-alt'), tooltip: 'Debug the typed command line' }];
    const typedItem = (value: string): Item => ({ label: value, description: 'Run this command line', commandLine: value,
        alwaysShow: true, iconPath: new vscode.ThemeIcon('play') });
    quickPick.onDidChangeValue(value => {
        quickPick.items = value.trim() === '' ? suggestions : [typedItem(value), ...suggestions];
    });
    const result = await new Promise<{ line: string; debug: boolean } | undefined>(resolve => {
        quickPick.onDidAccept(() => {
            const selected = quickPick.selectedItems[0];
            const line = selected?.commandLine ?? quickPick.value;
            resolve(line && line.trim() !== '' ? { line, debug: false } : undefined);
            quickPick.hide();
        });
        quickPick.onDidTriggerButton(() => {
            const line = quickPick.value || quickPick.activeItems[0]?.commandLine;
            resolve(line && line.trim() !== '' ? { line, debug: true } : undefined);
            quickPick.hide();
        });
        quickPick.onDidHide(() => resolve(undefined));
        quickPick.show();
    });
    quickPick.dispose();
    if (!result) {
        return;
    }
    const line = result.line.trim();
    await context.workspaceState.update(HISTORY_KEY, [line, ...history.filter(h => h !== line)].slice(0, 15));
    await runner.runInTerminal({ baseDir, args: parseCommandLine(line), debug: result.debug, name: `jeka ${line}` });
}

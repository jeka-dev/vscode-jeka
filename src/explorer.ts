/*
 * The JeKa explorer view: each base with its commands ('jeka.cmd.*'), its KBeans with their methods and
 * fields, and its dependency trees. Mirrors the Jeka tool window of the IntelliJ plugin.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
    dependenciesFromClasspath, dependenciesTooltip, dependencyDescription, DependencyTrees, dependencyLabel,
    hasBaseDepTreeAsXml, parseDependencyTrees, purposeDisplay, ResolvedDependency, withJekaSrcPurpose,
} from './core/depTree';
import { ClassFinder, kbeanClasspath } from './core/bytecode';
import { readJekaSrcClasspath } from './core/eclipse';
import {
    KBeanField, KBeanInfo, KBeanMember, kbeanName, kbeanNameMatches, kbeanNameOrFormerNameMatches, Location, simpleName,
} from './core/kbeans';
import { cmdShorthands, CMD_PREFIX, kbeansDeclaredInProperties, parsePropertyEntries, PROPERTIES_FILE } from './core/properties';
import { locateInClasspath, locateMethodInClasspath } from './javaNavigation';
import { JekaRunner } from './runner';
import { JekaWorkspace, ModuleKind, UNPRIORITIZED } from './workspace';

type Node = BaseNode | CmdNode | KBeanNode | KBeanBoxNode | MethodNode | FieldNode | DepsNode | PurposeNode
    | DepNode | MessageNode;

export interface RunnableNode {
    baseDir: string;
    args: string[];
    label: string;
}

export class BaseNode {
    readonly kind = 'base';
    constructor(readonly baseDir: string, readonly isChild: boolean) {
    }
}

export class CmdNode {
    readonly kind = 'cmd';
    constructor(readonly baseDir: string, readonly name: string, readonly cmd: string) {
    }
    runnable(): RunnableNode {
        return { baseDir: this.baseDir, args: [`::${this.name}`], label: `::${this.name}` };
    }
}

export class KBeanNode {
    readonly kind = 'kbean';
    constructor(readonly baseDir: string, readonly className: string, readonly isDefault: boolean,
                readonly involved: boolean, readonly info?: KBeanInfo) {
    }
    get name() {
        return kbeanName(this.className);
    }
}

export class KBeanBoxNode {
    readonly kind = 'kbeanBox';
    constructor(readonly baseDir: string, readonly classNames: string[]) {
    }
}

export class MethodNode {
    readonly kind = 'method';
    constructor(readonly baseDir: string, readonly className: string, readonly beanName: string,
                readonly method: KBeanMember) {
    }
    runnable(): RunnableNode {
        const label = `${this.beanName}: ${this.method.name}`;
        return { baseDir: this.baseDir, args: [`${this.beanName}:`, this.method.name], label };
    }
}

export class FieldNode {
    readonly kind = 'field';
    constructor(readonly baseDir: string, readonly className: string, readonly beanName: string,
                readonly field: KBeanField, readonly value: string | undefined) {
    }
}

export class DepsNode {
    readonly kind = 'deps';
    constructor(readonly baseDir: string, readonly moduleKind: ModuleKind) {
    }
}

export class PurposeNode {
    readonly kind = 'purpose';
    constructor(readonly purpose: string, readonly dependencies: ResolvedDependency[], readonly error?: string) {
    }
}

export class DepNode {
    readonly kind = 'dep';
    constructor(readonly dependency: ResolvedDependency) {
    }
}

export class MessageNode {
    readonly kind = 'message';
    constructor(readonly message: string, readonly error = false, readonly detail?: string) {
    }
}

export class JekaExplorer implements vscode.TreeDataProvider<Node>, vscode.Disposable {

    private readonly changeEmitter = new vscode.EventEmitter<Node | undefined | void>();
    readonly onDidChangeTreeData = this.changeEmitter.event;
    private readonly depsCache = new Map<string, DependencyTrees | Error>();
    private readonly disposables: vscode.Disposable[] = [];

    constructor(private readonly context: vscode.ExtensionContext,
                private readonly workspace: JekaWorkspace,
                private readonly runner: JekaRunner) {
        this.disposables.push(workspace.onDidChange(() => this.refresh()));
        this.disposables.push(vscode.workspace.onDidSaveTextDocument(doc => {
            const name = path.basename(doc.uri.fsPath);
            if (name === 'jeka.project.deps' || name === PROPERTIES_FILE) {
                this.invalidateDeps(doc.uri.fsPath);
            }
        }));
    }

    dispose() {
        this.disposables.forEach(d => d.dispose());
        this.changeEmitter.dispose();
    }

    refresh() {
        this.changeEmitter.fire();
    }

    /** Forgets the dependency trees of the bases containing the file (or base dir). */
    invalidateDeps(file?: string) {
        if (!file) {
            this.depsCache.clear();
        } else {
            for (const key of [...this.depsCache.keys()]) {
                if (file.startsWith(key)) {
                    this.depsCache.delete(key);
                }
            }
        }
        this.refresh();
    }

    private icon(name: string): { light: vscode.Uri; dark: vscode.Uri } {
        const uri = vscode.Uri.joinPath(this.context.extensionUri, 'media', name);
        return { light: uri, dark: uri };
    }

    getTreeItem(node: Node): vscode.TreeItem {
        switch (node.kind) {
            case 'base': {
                const children = this.workspace.childBases(node.baseDir);
                const item = new vscode.TreeItem(path.basename(node.baseDir) + (children.length ? ' (parent)' : ''),
                    vscode.TreeItemCollapsibleState.Expanded);
                const folder = this.workspace.workspaceFolderOf(node.baseDir);
                if (folder) {
                    const relative = path.relative(folder.uri.fsPath, node.baseDir);
                    item.description = relative === '' ? undefined : relative.split(path.sep).join('/');
                }
                item.tooltip = node.baseDir;
                item.iconPath = new vscode.ThemeIcon('folder-library');
                item.contextValue = 'module';
                item.resourceUri = vscode.Uri.file(node.baseDir);
                item.collapsibleState = node.isChild ? vscode.TreeItemCollapsibleState.Collapsed
                    : vscode.TreeItemCollapsibleState.Expanded;
                return item;
            }
            case 'cmd': {
                const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.None);
                item.description = node.cmd;
                item.tooltip = new vscode.MarkdownString(`Command \`jeka ::${node.name}\`\n\n\`\`\`\n${node.cmd}\n\`\`\``);
                item.iconPath = this.icon('cmd.svg');
                item.contextValue = 'runnable navigable';
                const location = this.cmdLocation(node);
                if (location) {
                    item.command = openCommand(location);
                }
                return item;
            }
            case 'kbean': {
                const item = new vscode.TreeItem(node.name + (node.isDefault ? ' (default)' : ''),
                    vscode.TreeItemCollapsibleState.Collapsed);
                item.description = simpleName(node.className);
                const tooltip = new vscode.MarkdownString(`**${node.name}** — \`${node.className}\``);
                if (node.info?.doc) {
                    tooltip.appendMarkdown('\n\n' + node.info.doc);
                }
                if (node.involved) {
                    tooltip.appendMarkdown('\n\n_Initialized at the last run_');
                }
                item.tooltip = tooltip;
                item.iconPath = this.icon(node.involved ? 'kbean-init.svg' : 'kbean.svg');
                item.contextValue = 'kbean navigable';
                item.command = this.navigationCommand(node);
                return item;
            }
            case 'kbeanBox': {
                const item = new vscode.TreeItem('Other KBeans', vscode.TreeItemCollapsibleState.Collapsed);
                item.description = `${node.classNames.length}`;
                item.tooltip = 'KBeans available in the classpath of this base, at its last run';
                item.iconPath = new vscode.ThemeIcon('library');
                return item;
            }
            case 'method': {
                const item = new vscode.TreeItem(node.method.name, vscode.TreeItemCollapsibleState.None);
                item.description = firstLine(node.method.doc);
                item.tooltip = new vscode.MarkdownString(`\`jeka ${node.beanName}: ${node.method.name}\`` +
                    (node.method.doc ? '\n\n' + node.method.doc : ''));
                item.iconPath = new vscode.ThemeIcon('symbol-method');
                item.contextValue = 'runnable navigable';
                item.command = this.navigationCommand(node);
                return item;
            }
            case 'field': {
                const item = new vscode.TreeItem(node.field.name, vscode.TreeItemCollapsibleState.None);
                item.description = node.value !== undefined ? `= ${node.value}` : node.field.type;
                const tooltip = new vscode.MarkdownString(`\`@${node.beanName}.${node.field.name}\``);
                if (node.field.type) {
                    tooltip.appendMarkdown(` _${node.field.type}_`);
                }
                if (node.value !== undefined) {
                    tooltip.appendMarkdown(`\n\nValue: \`${node.value}\``);
                }
                if (node.field.doc) {
                    tooltip.appendMarkdown('\n\n' + node.field.doc);
                }
                item.tooltip = tooltip;
                item.iconPath = new vscode.ThemeIcon('symbol-field');
                item.contextValue = 'navigable';
                item.command = this.navigationCommand(node);
                return item;
            }
            case 'deps': {
                const item = new vscode.TreeItem('Dependencies', vscode.TreeItemCollapsibleState.Collapsed);
                item.iconPath = this.icon('dependencies.svg');
                item.tooltip = dependenciesTooltip(node.moduleKind);
                item.contextValue = 'deps';
                return item;
            }
            case 'purpose': {
                const display = purposeDisplay(node.purpose);
                const item = new vscode.TreeItem(display.label, node.dependencies.length || node.error
                    ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
                item.description = node.error ? '(failed)' : `(${node.dependencies.length})`;
                item.tooltip = display.tooltip;
                // IntelliJ displays '(failed)' in red: tree item descriptions can't be colored, icons can
                item.iconPath = node.error
                    ? new vscode.ThemeIcon('folder', new vscode.ThemeColor('errorForeground'))
                    : new vscode.ThemeIcon('folder');
                return item;
            }
            case 'dep': {
                const dep = node.dependency;
                const item = new vscode.TreeItem(dependencyLabel(dep), dep.children.length
                    ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
                item.description = dependencyDescription(dep);
                item.iconPath = new vscode.ThemeIcon(dep.evicted ? 'circle-slash' : 'package');
                item.contextValue = 'dependency';
                return item;
            }
            case 'message': {
                const item = new vscode.TreeItem(node.message, vscode.TreeItemCollapsibleState.None);
                item.iconPath = new vscode.ThemeIcon(node.error ? 'error' : 'info');
                if (node.detail) {
                    item.tooltip = node.detail;
                }
                if (node.error) {
                    item.command = { command: 'jeka.showOutput', title: 'Show Output' };
                }
                return item;
            }
        }
    }

    async getChildren(node?: Node): Promise<Node[]> {
        if (!node) {
            return this.workspace.rootBaseDirs().map(dir => new BaseNode(dir, false));
        }
        switch (node.kind) {
            case 'base':
                return this.baseChildren(node);
            case 'kbean':
                return this.kbeanChildren(node);
            case 'kbeanBox':
                return node.classNames.map(cls => {
                    const init = this.workspace.initKBeans(node.baseDir);
                    return new KBeanNode(node.baseDir, cls, false, init.involvedClassNames.includes(cls),
                        this.workspace.cachedKBeanInfo(node.baseDir, cls));
                });
            case 'deps':
                return this.dependencyChildren(node);
            case 'purpose':
                // One node per line, as tree items display a single line
                return node.error
                    ? node.error.split(/\r?\n/).filter(line => line.trim() !== '').map(line => new MessageNode(line, true))
                    : node.dependencies.map(dep => new DepNode(dep));
            case 'dep':
                return node.dependency.children.map(dep => new DepNode(dep));
            default:
                return [];
        }
    }

    private baseChildren(node: BaseNode): Node[] {
        const baseDir = node.baseDir;
        const result: Node[] = [];
        for (const [name, cmd] of cmdShorthands(this.workspace.properties(baseDir))) {
            result.push(new CmdNode(baseDir, name, cmd));
        }
        const init = this.workspace.initKBeans(baseDir);
        const declared = kbeansDeclaredInProperties(this.workspace.properties(baseDir));
        const local = this.workspace.localKBeans(baseDir);
        const cached = this.workspace.cachedKBeanClasses(baseDir);
        const shown: string[] = [];
        const add = (className: string) => {
            if (shown.includes(className)) {
                return;
            }
            shown.push(className);
            result.push(new KBeanNode(baseDir, className, className === init.defaultClassName,
                init.involvedClassNames.includes(className), this.workspace.cachedKBeanInfo(baseDir, className)));
        };
        if (init.defaultClassName) {
            add(init.defaultClassName);
        }
        local.forEach(bean => add(bean.className));
        for (const className of cached) {
            if (declared.some(name => kbeanNameOrFormerNameMatches(className, name))) {
                add(className);
            }
        }
        for (const className of init.involvedClassNames) {
            if (!UNPRIORITIZED.includes(kbeanName(className))) {
                add(className);
            }
        }
        const others = cached.filter(cls => !shown.includes(cls))
            .sort((a, b) => kbeanName(a).localeCompare(kbeanName(b)));
        if (others.length) {
            result.push(new KBeanBoxNode(baseDir, others));
        }
        if (cached.length === 0 && local.length === 0) {
            result.push(new MessageNode('Run or sync to discover KBeans', false,
                'JeKa lists the KBeans of the classpath in .jeka-work when it runs.'));
        }
        const kind = this.workspace.moduleKind(baseDir);
        if (kind) {
            result.push(new DepsNode(baseDir, kind));
        }
        for (const child of this.workspace.childBases(baseDir)) {
            result.push(new BaseNode(child, true));
        }
        return result;
    }

    private async kbeanChildren(node: KBeanNode): Promise<Node[]> {
        const info = node.info ?? await this.workspace.kbeanInfo(node.baseDir, node.className);
        if (!info) {
            return [new MessageNode('Cannot read the KBean documentation', true,
                `'jeka ${node.className}: --doc-md' failed`)];
        }
        const props = this.workspace.properties(node.baseDir);
        const beanName = this.invocationName(node.baseDir, node.className);
        const methods = [...info.methods].sort((a, b) => a.name.localeCompare(b.name))
            .map(method => new MethodNode(node.baseDir, node.className, beanName, method));
        const fields = info.fields.map(field => new FieldNode(node.baseDir, node.className, beanName, field,
            props.get(`@${beanName}.${field.name}`) ?? props.get(`@${info.name}.${field.name}`)));
        return [...methods, ...fields];
    }

    /** Short name of the KBean if no other KBean of the base matches it, else its class name. */
    private invocationName(baseDir: string, className: string): string {
        const name = kbeanName(className);
        const matching = this.workspace.allKBeanClassNames(baseDir).filter(cls => kbeanNameMatches(cls, name));
        return matching.length > 1 ? className : name;
    }

    private async dependencyChildren(node: DepsNode): Promise<Node[]> {
        let trees = this.depsCache.get(node.baseDir);
        if (!trees) {
            trees = await this.resolveDependencies(node);
            this.depsCache.set(node.baseDir, trees);
        }
        if (trees instanceof Error) {
            return [new MessageNode('Dependency resolution failed', true, trees.message)];
        }
        if (trees.byPurpose.size === 0) {
            return [new MessageNode('No dependencies')];
        }
        const errors = trees.errorByPurpose;
        return [...trees.byPurpose.entries()].map(([purpose, deps]) => new PurposeNode(purpose, deps, errors?.get(purpose)));
    }

    /**
     * Base dependencies come from 'jekasrc: depTreeAsXml' ('base:' before JeKa 0.12). Project ones come from
     * 'project: depTreeAsXml', plus the classpath of jeka-src: the 'full' purpose of 'jekasrc: depTreeAsXml', as the
     * IntelliJ plugin displays it.
     */
    private resolveDependencies(node: DepsNode): Thenable<DependencyTrees | Error> {
        return vscode.window.withProgress({
            location: { viewId: 'jekaExplorer' },
            title: `Resolving dependencies of ${path.basename(node.baseDir)}`,
        }, async () => {
            if (node.moduleKind !== 'project') {
                return this.baseTrees(node.baseDir);
            }
            const projectTrees = await this.runDepTree(node.baseDir, 'project:');
            if (projectTrees instanceof Error) {
                return projectTrees;
            }
            return withJekaSrcPurpose(projectTrees, await this.baseTrees(node.baseDir));
        });
    }

    /**
     * Trees of 'jekasrc: depTreeAsXml' ('base:' before JeKa 0.12). This command appeared in JeKa 0.11.73: before,
     * and when it fails, the classpath of the last jeka-src compilation is used as 'full' purpose, flat. As this
     * fallback is expected, the command runs silently and its error is only reported if there is no fallback.
     */
    private async baseTrees(baseDir: string): Promise<DependencyTrees | Error> {
        const supported = hasBaseDepTreeAsXml(this.workspace.properties(baseDir).get('jeka.version'));
        const kbean = this.workspace.jekaNames(baseDir).jekasrcKBean;
        const trees = supported ? await this.runDepTree(baseDir, `${kbean}:`, true) : undefined;
        if (trees && !(trees instanceof Error)) {
            return trees;
        }
        const fromCache = dependenciesFromClasspath(readJekaSrcClasspath(baseDir));
        if (fromCache.length > 0) {
            return { byPurpose: new Map([['full', fromCache]]) };
        }
        return trees ?? new Error('This JeKa version has no \'base: depTreeAsXml\' (0.11.73+), and JeKa has not '
            + 'compiled jeka-src yet: run JeKa once to list the jeka-src classpath.');
    }

    private async runDepTree(baseDir: string, kbean: string, silent = false): Promise<DependencyTrees | Error> {
        const outputFile = path.join(os.tmpdir(), `jeka-dep-tree-${process.pid}-${Date.now()}.xml`);
        try {
            const result = await this.runner.runCaptured(baseDir, [kbean, 'depTreeAsXml', `outputFile=${outputFile}`],
                { silent });
            if (!result) {
                return new Error('No jeka script found');
            }
            if (result.exitCode !== 0 || !fs.existsSync(outputFile)) {
                const lines = (result.stdout + '\n' + result.stderr).trim().split(/\r?\n/);
                return new Error(lines.slice(-5).join('\n'));
            }
            return parseDependencyTrees(fs.readFileSync(outputFile, 'utf8'));
        } catch (e) {
            return e instanceof Error ? e : new Error(String(e));
        } finally {
            fs.rm(outputFile, { force: true }, () => undefined);
        }
    }

    private cmdLocation(node: CmdNode): Location | undefined {
        // The command may be declared in the base or inherited from a parent dir
        let dir = node.baseDir;
        while (true) {
            const file = path.join(dir, PROPERTIES_FILE);
            if (fs.existsSync(file)) {
                try {
                    const entry = parsePropertyEntries(fs.readFileSync(file, 'utf8'))
                        .find(e => e.key === CMD_PREFIX + node.name || e.key === '_' + CMD_PREFIX + node.name);
                    if (entry) {
                        return { file, line: entry.line };
                    }
                } catch {
                    // ignore
                }
            }
            const parent = path.dirname(dir);
            if (parent === dir) {
                return undefined;
            }
            dir = parent;
        }
    }

    /** Location of a node, for the 'Open Source' action. */
    /** Opens the source of the node: in the workspace, or in the classpath through the Java extension. */
    async open(node: Node): Promise<void> {
        const local = this.locationOf(node);
        if (local) {
            const command = openCommand(local);
            await vscode.commands.executeCommand(command.command, ...(command.arguments ?? []));
            return;
        }
        if (node.kind !== 'kbean' && node.kind !== 'method' && node.kind !== 'field') {
            return;
        }
        if (!vscode.extensions.getExtension('redhat.java')) {
            void vscode.window.showInformationMessage(
                'Opening sources of classpath KBeans needs the Language Support for Java extension (redhat.java).');
            return;
        }
        const location = await vscode.window.withProgress(
            { location: { viewId: 'jekaExplorer' }, title: 'Locating source' }, async () => {
                await vscode.extensions.getExtension('redhat.java')?.activate();
                const classes = new ClassFinder(kbeanClasspath(node.baseDir)).superClasses(node.className);
                return node.kind === 'method' ? locateMethodInClasspath(classes, node.method.name)
                    : locateInClasspath(classes, node.kind === 'field' ? node.field.name : undefined);
            });
        if (location) {
            await vscode.window.showTextDocument(location.uri, { selection: location.range, preview: true });
        } else {
            void vscode.window.showInformationMessage(`Source of ${node.className} not found. The Java extension ` +
                'knows the classes of synced bases: sync this base, then wait for the Java projects to be imported.');
        }
    }

    private navigationCommand(node: KBeanNode | MethodNode | FieldNode): vscode.Command {
        const local = this.locationOf(node);
        return local ? openCommand(local) : { command: 'jeka.node.open', title: 'Open Source', arguments: [node] };
    }

    locationOf(node: Node): Location | undefined {
        switch (node.kind) {
            case 'cmd': return this.cmdLocation(node);
            case 'kbean': return node.info?.location;
            case 'method': return node.method.location;
            case 'field': return node.field.location;
            default: return undefined;
        }
    }
}

function firstLine(text: string | undefined): string | undefined {
    if (!text) {
        return undefined;
    }
    const line = text.split(/\r?\n/)[0];
    return line.length > 80 ? line.substring(0, 77) + '...' : line;
}

export function openCommand(location: Location): vscode.Command {
    return {
        command: 'vscode.open',
        title: 'Open',
        arguments: [vscode.Uri.file(location.file), {
            selection: new vscode.Range(location.line, 0, location.line, 0),
            preview: true,
        } as vscode.TextDocumentShowOptions],
    };
}

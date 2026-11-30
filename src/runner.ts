/*
 * Runs JeKa: in background with output captured in the 'JeKa' output channel, or as a task in a terminal,
 * possibly attaching the Java debugger.
 */

import * as cp from 'child_process';
import * as net from 'net';
import * as path from 'path';
import * as vscode from 'vscode';
import {
    debugAgentOption, formatCommandLine, IS_WINDOWS, resolveScript, ResolvedScript, spawnSpec,
} from './core/cli';
import { parseCommandLine } from './core/cli';
import type { JekaWorkspace } from './workspace';

export const TASK_TYPE = 'jeka';
const JAVA_DEBUG_EXTENSION = 'vscjava.vscode-java-debug';

export interface CapturedResult {
    exitCode: number;
    stdout: string;
    stderr: string;
}

export interface RunOptions {
    /** Don't write in the output channel. */
    silent?: boolean;
    token?: vscode.CancellationToken;
    /** Don't append the 'jeka.extraOptions' setting. */
    noExtraOptions?: boolean;
}

export interface TerminalRunRequest {
    baseDir: string;
    args: string[];
    debug?: boolean;
    /** Name of the task. Defaults to the command line. */
    name?: string;
    /** Runs from the parent base, with -cb, for declared child bases. Defaults to true. */
    asChild?: boolean;
}

// eslint-disable-next-line no-control-regex
const ANSI_REGEX = /\u001b\[[0-9;?]*[A-Za-z]/g;

export function stripAnsi(text: string): string {
    return text.replace(ANSI_REGEX, '');
}

export class JekaRunner implements vscode.Disposable {

    readonly output = vscode.window.createOutputChannel('JeKa');
    private missingScriptNotified = false;
    private untrustedNotified = false;

    constructor(private readonly workspace: JekaWorkspace) {
    }

    dispose() {
        this.output.dispose();
    }

    private config() {
        return vscode.workspace.getConfiguration('jeka');
    }

    /**
     * Running JeKa executes the code of the workspace (jeka-src, plugins declared in jeka.properties), so it is only
     * allowed in trusted workspaces. Returns false, after notifying the user if asked, in Restricted Mode.
     */
    ensureTrusted(notify = true): boolean {
        if (vscode.workspace.isTrusted) {
            return true;
        }
        if (notify && !this.untrustedNotified) {
            this.untrustedNotified = true;
            void vscode.window.showWarningMessage(
                'JeKa does not run in Restricted Mode, as running JeKa executes the build code of the workspace. ' +
                'Trust the workspace to run, sync or document KBeans.', 'Manage Workspace Trust')
                .then(choice => {
                    this.untrustedNotified = false;
                    if (choice) {
                        void vscode.commands.executeCommand('workbench.trust.manage');
                    }
                });
        }
        return false;
    }

    /** The jeka script to run in the base dir, or undefined (after notifying the user) if none is found. */
    script(baseDir: string | undefined, notify = true): ResolvedScript | undefined {
        if (!this.ensureTrusted(notify)) {
            return undefined;
        }
        const props = baseDir ? this.workspace.properties(baseDir) : undefined;
        const result = resolveScript({
            configuredPath: this.config().get<string>('executablePath'),
            distributionVersion: this.config().get<string>('distributionVersion'),
            distribLocation: props?.get('jeka.distrib.location'),
        });
        if (!result && notify && !this.missingScriptNotified) {
            this.missingScriptNotified = true;
            void vscode.window.showErrorMessage(
                'JeKa: no jeka script found on PATH, in ~/.jeka/bin, nor among the distributions installed by the extension.',
                'Install a Distribution', 'Open Settings', 'Install JeKa (jeka.dev)')
                .then(choice => {
                    this.missingScriptNotified = false;
                    if (choice === 'Install a Distribution') {
                        void vscode.commands.executeCommand('jeka.installDistribution');
                    } else if (choice === 'Open Settings') {
                        void vscode.commands.executeCommand('workbench.action.openSettings', 'jeka.executablePath');
                    } else if (choice) {
                        void vscode.env.openExternal(vscode.Uri.parse('https://jeka-dev.github.io/jeka/installation/'));
                    }
                });
        }
        return result;
    }

    env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
        const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
        const jdk = this.config().get<string>('jdkHome');
        if (jdk && jdk.trim() !== '') {
            env.JEKA_JDK_HOME = jdk.trim();
        }
        return env;
    }

    private withExtraOptions(args: string[], noExtra?: boolean): string[] {
        const extra = noExtra ? '' : this.config().get<string>('extraOptions') ?? '';
        return extra.trim() === '' ? args : [...args, ...parseCommandLine(extra)];
    }

    /**
     * Runs JeKa in the dir, capturing its output. Output is copied to the output channel unless silent.
     * Returns undefined if no jeka script is available.
     */
    runCaptured(dir: string, args: string[], options: RunOptions = {}): Promise<CapturedResult | undefined> {
        const script = this.script(dir, !options.silent);
        if (!script) {
            return Promise.resolve(undefined);
        }
        // No '--no-ansi': older JeKa versions reject it, and ANSI codes are stripped from the output anyway.
        const allArgs = this.withExtraOptions(args, options.noExtraOptions);
        const spec = spawnSpec(script.path, allArgs);
        if (!options.silent) {
            this.output.appendLine('');
            this.output.appendLine(`> jeka ${formatCommandLine(allArgs)}`);
            this.output.appendLine(`  (in ${dir})`);
        }
        return new Promise(resolve => {
            let stdout = '';
            let stderr = '';
            let proc: cp.ChildProcess;
            try {
                proc = cp.spawn(spec.command, spec.args, { cwd: dir, env: this.env(), windowsHide: true });
            } catch (e) {
                this.output.appendLine(`Cannot run JeKa: ${e}`);
                resolve({ exitCode: -1, stdout, stderr: String(e) });
                return;
            }
            const cancel = options.token?.onCancellationRequested(() => killTree(proc));
            proc.stdout?.on('data', (data: Buffer) => {
                const text = stripAnsi(data.toString());
                stdout += text;
                if (!options.silent) {
                    this.output.append(text);
                }
            });
            proc.stderr?.on('data', (data: Buffer) => {
                const text = stripAnsi(data.toString());
                stderr += text;
                if (!options.silent) {
                    this.output.append(text);
                }
            });
            proc.on('error', error => {
                if (!options.silent) {
                    this.output.appendLine(`Cannot run JeKa: ${error.message}`);
                }
                cancel?.dispose();
                resolve({ exitCode: -1, stdout, stderr: stderr + error.message });
            });
            proc.on('close', code => {
                cancel?.dispose();
                resolve({ exitCode: code ?? -1, stdout, stderr });
            });
        });
    }

    /** Builds the task running JeKa in a terminal. */
    createTask(request: TerminalRunRequest): vscode.Task | undefined {
        const location = request.asChild === false
            ? { baseDir: request.baseDir, runDir: request.baseDir, childRelativePath: undefined }
            : this.workspace.location(request.baseDir);
        const script = this.script(location.runDir);
        if (!script) {
            return undefined;
        }
        let args = [...request.args];
        if (location.childRelativePath && !args.some(arg => arg.startsWith('-cb=') || arg.startsWith('--child-base='))) {
            args.push(`-cb=${location.childRelativePath}`);
        }
        args = this.withExtraOptions(args);
        const commandLine = formatCommandLine(args);
        const folder = this.workspace.workspaceFolderOf(location.runDir);
        const definition: vscode.TaskDefinition = { type: TASK_TYPE, command: commandLine, cwd: location.runDir };
        const name = (request.debug ? 'Debug ' : '') + (request.name ?? commandLine);
        const runner = this;
        const execution = new vscode.CustomExecution(async () =>
            new JekaPseudoterminal(runner, script, args, location.runDir, request.debug === true, folder));
        const task = new vscode.Task(definition, folder ?? vscode.TaskScope.Workspace, name, 'jeka', execution, []);
        task.presentationOptions = {
            reveal: vscode.TaskRevealKind.Always,
            panel: vscode.TaskPanelKind.Dedicated,
            clear: true,
            focus: false,
            showReuseMessage: false,
        };
        task.detail = `jeka ${commandLine}  (${path.basename(location.runDir)})`;
        return task;
    }

    async runInTerminal(request: TerminalRunRequest): Promise<void> {
        if (request.debug && !(await ensureJavaDebugger())) {
            return;
        }
        const task = this.createTask(request);
        if (task) {
            await vscode.tasks.executeTask(task);
        }
    }

    /** Resolves a task defined in tasks.json. */
    resolveTaskDefinition(task: vscode.Task): vscode.Task | undefined {
        const definition = task.definition as { command?: string; cwd?: string };
        if (!definition.command) {
            return undefined;
        }
        const folder = task.scope && typeof task.scope === 'object' ? task.scope as vscode.WorkspaceFolder : undefined;
        let cwd = definition.cwd ?? folder?.uri.fsPath ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!cwd) {
            return undefined;
        }
        if (folder) {
            cwd = cwd.replace('${workspaceFolder}', folder.uri.fsPath);
        }
        if (!path.isAbsolute(cwd) && folder) {
            cwd = path.join(folder.uri.fsPath, cwd);
        }
        const script = this.script(cwd);
        if (!script) {
            return undefined;
        }
        const args = this.withExtraOptions(parseCommandLine(definition.command));
        const runner = this;
        const resolvedCwd = cwd;
        const execution = new vscode.CustomExecution(async () =>
            new JekaPseudoterminal(runner, script, args, resolvedCwd, false, folder));
        return new vscode.Task(task.definition, task.scope ?? vscode.TaskScope.Workspace, task.name, 'jeka', execution, []);
    }
}

async function ensureJavaDebugger(): Promise<boolean> {
    if (vscode.extensions.getExtension(JAVA_DEBUG_EXTENSION)) {
        return true;
    }
    const choice = await vscode.window.showWarningMessage(
        'Debugging JeKa requires the "Debugger for Java" extension.', 'Install');
    if (choice === 'Install') {
        await vscode.commands.executeCommand('workbench.extensions.installExtension', JAVA_DEBUG_EXTENSION);
    }
    return false;
}

function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            const port = typeof address === 'object' && address ? address.port : 0;
            server.close(() => resolve(port));
        });
    });
}

export function killTree(proc: cp.ChildProcess) {
    if (proc.exitCode !== null || proc.pid === undefined) {
        return;
    }
    if (IS_WINDOWS) {
        cp.spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true });
    } else {
        proc.kill('SIGTERM');
    }
}

/**
 * Terminal running a JeKa process. When debugging, the process waits for a debugger, and the Java debugger
 * is attached as soon as the JVM listens.
 */
class JekaPseudoterminal implements vscode.Pseudoterminal {

    private readonly writeEmitter = new vscode.EventEmitter<string>();
    private readonly closeEmitter = new vscode.EventEmitter<number>();
    readonly onDidWrite = this.writeEmitter.event;
    readonly onDidClose = this.closeEmitter.event;
    private proc: cp.ChildProcess | undefined;
    private debugStarted = false;
    private outputTail = '';

    constructor(private readonly runner: JekaRunner,
                private readonly script: ResolvedScript,
                private readonly args: string[],
                private readonly cwd: string,
                private readonly debug: boolean,
                private readonly folder: vscode.WorkspaceFolder | undefined) {
    }

    async open(): Promise<void> {
        const extraEnv: Record<string, string> = {};
        let port = 0;
        if (this.debug) {
            port = await freePort();
            extraEnv.JEKA_OPTS = debugAgentOption(port);
        }
        this.write(`\x1b[2m> jeka ${formatCommandLine(this.args)}\r\n  in ${this.cwd}\x1b[0m\r\n\r\n`);
        const spec = spawnSpec(this.script.path, this.args);
        try {
            this.proc = cp.spawn(spec.command, spec.args, {
                cwd: this.cwd,
                env: this.runner.env(extraEnv),
                windowsHide: true,
            });
        } catch (e) {
            this.write(`\x1b[31mCannot run JeKa: ${e}\x1b[0m\r\n`);
            this.closeEmitter.fire(1);
            return;
        }
        const onData = (data: Buffer) => {
            const text = data.toString();
            this.write(text.replace(/\r?\n/g, '\r\n'));
            if (this.debug && !this.debugStarted) {
                this.outputTail = (this.outputTail + text).slice(-500);
                if (this.outputTail.includes('Listening for transport')) {
                    this.debugStarted = true;
                    void this.attachDebugger(port);
                }
            }
        };
        this.proc.stdout?.on('data', onData);
        this.proc.stderr?.on('data', onData);
        this.proc.on('error', error => {
            this.write(`\x1b[31mCannot run JeKa: ${error.message}\x1b[0m\r\n`);
            this.closeEmitter.fire(1);
        });
        this.proc.on('close', code => {
            const exitCode = code ?? 0;
            const color = exitCode === 0 ? '32' : '31';
            this.write(`\r\n\x1b[${color}mProcess finished with exit code ${exitCode}\x1b[0m\r\n`);
            this.closeEmitter.fire(exitCode);
        });
    }

    private async attachDebugger(port: number) {
        const started = await vscode.debug.startDebugging(this.folder, {
            type: 'java',
            name: `Debug JeKa (${port})`,
            request: 'attach',
            hostName: '127.0.0.1',
            port,
        });
        if (!started) {
            this.write('\r\n\x1b[31mCould not attach the Java debugger.\x1b[0m\r\n');
        }
    }

    private write(text: string) {
        this.writeEmitter.fire(text);
    }

    handleInput(data: string) {
        if (!this.proc || this.proc.exitCode !== null) {
            return;
        }
        if (data === '\x03') {
            this.write('^C\r\n');
            killTree(this.proc);
            return;
        }
        this.write(data.replace(/\r/g, '\r\n'));
        this.proc.stdin?.write(data.replace(/\r/g, '\n'));
    }

    close() {
        if (this.proc) {
            killTree(this.proc);
        }
    }
}

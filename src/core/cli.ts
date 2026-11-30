/*
 * Builds the command lines running the 'jeka' script, as CmdHelper of the IntelliJ plugin does.
 * The script is the one configured, else the one found on PATH or in ~/.jeka/bin, else a distribution
 * managed by the extension (in JeKa's cache dir, 'distributions/<version>').
 */

import * as fs from 'fs';
import * as path from 'path';
import { compareVersions } from './maven';
import { distributionsDir, jekaUserHome } from './locations';

export const IS_WINDOWS = process.platform === 'win32';
export const SCRIPT_NAME = IS_WINDOWS ? 'jeka.ps1' : 'jeka';
export const LOWEST_DISTRIBUTION_VERSION = '0.11.67';

export interface ScriptLookup {
    configuredPath?: string;
    distributionVersion?: string;
    /** 'jeka.distrib.location' of the base, if any. */
    distribLocation?: string;
    env?: NodeJS.ProcessEnv;
}

export interface ResolvedScript {
    path: string;
    origin: 'settings' | 'base' | 'path' | 'user-home' | 'distribution';
}

function exists(file: string): boolean {
    try {
        return fs.statSync(file).isFile();
    } catch {
        return false;
    }
}

export function findOnPath(names: string[], env: NodeJS.ProcessEnv = process.env): string | undefined {
    const pathValue = env.PATH ?? env.Path ?? '';
    for (const dir of pathValue.split(path.delimiter).filter(d => d.trim() !== '')) {
        for (const name of names) {
            const candidate = path.join(dir.replace(/^"|"$/g, ''), name);
            if (exists(candidate)) {
                return candidate;
            }
        }
    }
    return undefined;
}

/** Versions of the distributions installed in the distributions dir, newest first. */
export function installedDistributions(env: NodeJS.ProcessEnv = process.env): string[] {
    const dir = distributionsDir(env);
    let names: string[] = [];
    try {
        names = fs.readdirSync(dir).filter(name => exists(path.join(dir, name, 'bin', 'jeka')));
    } catch {
        // none
    }
    return names.sort((a, b) => compareVersions(b, a));
}

export function distributionScript(version: string, env: NodeJS.ProcessEnv = process.env): string {
    return path.join(distributionsDir(env), version, 'bin', SCRIPT_NAME);
}

export function resolveScript(lookup: ScriptLookup): ResolvedScript | undefined {
    const env = lookup.env ?? process.env;
    if (lookup.configuredPath && lookup.configuredPath.trim() !== '') {
        return { path: lookup.configuredPath.trim(), origin: 'settings' };
    }
    if (lookup.distribLocation && lookup.distribLocation.trim() !== '') {
        const candidate = path.join(lookup.distribLocation.trim(), 'bin', SCRIPT_NAME);
        if (exists(candidate)) {
            return { path: candidate, origin: 'base' };
        }
    }
    const onPath = findOnPath(IS_WINDOWS ? ['jeka.ps1', 'jeka.bat'] : ['jeka'], env);
    if (onPath) {
        return { path: onPath, origin: 'path' };
    }
    const inUserHome = path.join(jekaUserHome(env), 'bin', SCRIPT_NAME);
    if (exists(inUserHome)) {
        return { path: inUserHome, origin: 'user-home' };
    }
    const versions = lookup.distributionVersion && lookup.distributionVersion.trim() !== ''
        ? [lookup.distributionVersion.trim()]
        : installedDistributions(env);
    for (const version of versions) {
        const script = distributionScript(version, env);
        if (exists(script)) {
            return { path: script, origin: 'distribution' };
        }
    }
    return undefined;
}

export interface SpawnSpec {
    command: string;
    args: string[];
}

/** The process to spawn to run the script with the arguments. PowerShell scripts run through PowerShell. */
export function spawnSpec(scriptPath: string, args: string[]): SpawnSpec {
    const lower = scriptPath.toLowerCase();
    if (lower.endsWith('.ps1')) {
        return {
            command: 'powershell.exe',
            args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, ...args],
        };
    }
    if (lower.endsWith('.bat') || lower.endsWith('.cmd')) {
        return { command: 'cmd.exe', args: ['/d', '/s', '/c', [quoteCmd(scriptPath), ...args.map(quoteCmd)].join(' ')] };
    }
    return { command: scriptPath, args };
}

function quoteCmd(arg: string): string {
    return /[\s"&|<>^]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg;
}

/**
 * Splits a command line into arguments, honoring single and double quotes, as
 * JkUtilsString#parseCommandline does.
 */
export function parseCommandLine(line: string): string[] {
    const result: string[] = [];
    let current = '';
    let quote: string | undefined;
    let pending = false;
    for (const c of line) {
        if (quote) {
            if (c === quote) {
                quote = undefined;
            } else {
                current += c;
            }
        } else if (c === '"' || c === '\'') {
            quote = c;
            pending = true;
        } else if (/\s/.test(c)) {
            if (pending || current !== '') {
                result.push(current);
                current = '';
                pending = false;
            }
        } else {
            current += c;
        }
    }
    if (pending || current !== '') {
        result.push(current);
    }
    return result;
}

/** Formats arguments as a command line to display, quoting the ones that need it. */
export function formatCommandLine(args: string[]): string {
    return args.map(arg => (arg === '' || /[\s"']/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg)).join(' ');
}

/** The JVM option making JeKa wait for a debugger on the port. */
export function debugAgentOption(port: number): string {
    return `-agentlib:jdwp=transport=dt_socket,server=y,suspend=y,address=127.0.0.1:${port}`;
}

/** URL of the distribution zip of the JeKa version. */
export function distributionUrl(version: string, repoUrl = 'https://repo.maven.apache.org/maven2'): string {
    return `${repoUrl}/dev/jeka/jeka-core/${version}/jeka-core-${version}-distrib.zip`;
}

/*
 * Reading of JeKa properties files, mirroring dev.jeka.core.tool.PropertiesHandler:
 * - a jeka.properties inherits the properties of the jeka.properties of its parent dirs, as long as each parent
 *   dir has one, and up to a dir declaring 'jeka.root=true' (JeKa 0.12+),
 * - the jeka.local.properties of the build root (the topmost dir of this chain) overrides them,
 * - keys starting with '_' apply to the base dir declaring them only (the '_' is removed),
 * - keys starting with '+' append their value to the one of the parent,
 * - values are interpolated with '${xxx}', against env vars, then the properties, then the global properties.
 */

import * as fs from 'fs';
import * as path from 'path';
import { globalPropertiesFile } from './locations';

export const PROPERTIES_FILE = 'jeka.properties';
export const CMD_PREFIX = 'jeka.cmd.';
export const CMD_APPEND = 'jeka.cmd._append';
export const CHILD_BASES_PROP = 'jeka.child-bases';
/** Uncommitted properties, read at the root of the build only. */
export const LOCAL_PROPERTIES_FILE = 'jeka.local.properties';
export const ROOT_PROP = 'jeka.root';

/** A key/value entry of a properties file, with its position in the text. */
export interface PropertyEntry {
    key: string;
    value: string;
    /** 0-based line of the key. */
    line: number;
    /** Offsets, in the line, of the key, as written in the file. */
    keyStart: number;
    keyEnd: number;
    /** Offset, in the line, of the start of the value. */
    valueStart: number;
    /** Last line of the entry (differs from line if the value is continued with '\'). */
    endLine: number;
}

const WHITESPACES = ' \t\f';

/**
 * Parses a properties text, as java.util.Properties#load does.
 */
export function parsePropertyEntries(text: string): PropertyEntry[] {
    const lines = text.split(/\r\n|\r|\n/);
    const result: PropertyEntry[] = [];
    let i = 0;
    while (i < lines.length) {
        const startLine = i;
        let line = lines[i];
        let start = 0;
        while (start < line.length && WHITESPACES.includes(line[start])) {
            start++;
        }
        if (start >= line.length || line[start] === '#' || line[start] === '!') {
            i++;
            continue;
        }
        // Gather the logical line
        let logical = line.substring(start);
        while (endsWithContinuation(logical) && i + 1 < lines.length) {
            logical = logical.substring(0, logical.length - 1);
            i++;
            logical += lines[i].replace(/^[ \t\f]+/, '');
        }
        if (endsWithContinuation(logical)) {
            logical = logical.substring(0, logical.length - 1);
        }
        i++;

        // Split key and value
        let k = 0;
        let rawKey = '';
        while (k < logical.length) {
            const c = logical[k];
            if (c === '\\' && k + 1 < logical.length) {
                rawKey += c + logical[k + 1];
                k += 2;
                continue;
            }
            if (c === '=' || c === ':' || WHITESPACES.includes(c)) {
                break;
            }
            rawKey += c;
            k++;
        }
        const keyEndInLogical = k;
        while (k < logical.length && WHITESPACES.includes(logical[k])) {
            k++;
        }
        if (k < logical.length && (logical[k] === '=' || logical[k] === ':')) {
            k++;
        }
        while (k < logical.length && WHITESPACES.includes(logical[k])) {
            k++;
        }
        result.push({
            key: unescape(rawKey),
            value: unescape(logical.substring(k)),
            line: startLine,
            keyStart: start,
            keyEnd: start + keyEndInLogical,
            valueStart: Math.min(start + k, lines[startLine].length),
            endLine: i - 1,
        });
    }
    return result;
}

function endsWithContinuation(text: string): boolean {
    let count = 0;
    for (let j = text.length - 1; j >= 0 && text[j] === '\\'; j--) {
        count++;
    }
    return count % 2 === 1;
}

function unescape(text: string): string {
    let result = '';
    for (let j = 0; j < text.length; j++) {
        const c = text[j];
        if (c !== '\\' || j + 1 >= text.length) {
            result += c;
            continue;
        }
        const next = text[++j];
        switch (next) {
            case 't': result += '\t'; break;
            case 'n': result += '\n'; break;
            case 'r': result += '\r'; break;
            case 'f': result += '\f'; break;
            case 'u': {
                const hex = text.substring(j + 1, j + 5);
                if (/^[0-9a-fA-F]{4}$/.test(hex)) {
                    result += String.fromCharCode(parseInt(hex, 16));
                    j += 4;
                } else {
                    result += 'u';
                }
                break;
            }
            default: result += next;
        }
    }
    return result;
}

export function parseProperties(text: string): Map<string, string> {
    const result = new Map<string, string>();
    for (const entry of parsePropertyEntries(text)) {
        result.set(entry.key, entry.value);
    }
    return result;
}

export function readPropertiesFile(file: string): Map<string, string> {
    try {
        return parseProperties(fs.readFileSync(file, 'utf8'));
    } catch {
        return new Map();
    }
}

/**
 * Properties of a base dir, along the files they come from.
 */
export class JekaProperties {

    /**
     * @param fileKeys keys coming from jeka.properties files, as opposed to global properties.
     */
    constructor(private readonly values: Map<string, string>, private readonly fileKeys?: Set<string>) {
    }

    /** True if the key is defined in a jeka.properties file (of the base or of a parent dir). */
    isFromBaseFiles(key: string): boolean {
        return this.fileKeys ? this.fileKeys.has(key) : this.values.has(key);
    }

    get(key: string): string | undefined {
        return this.values.get(key);
    }

    keys(): string[] {
        return [...this.values.keys()];
    }

    entries(): [string, string][] {
        return [...this.values.entries()];
    }

    /** Returns the properties whose keys start with the prefix, keyed without the prefix. */
    allStartingWith(prefix: string): Map<string, string> {
        const result = new Map<string, string>();
        for (const [key, value] of this.values) {
            if (key.startsWith(prefix)) {
                result.set(key.substring(prefix.length), value);
            }
        }
        return result;
    }
}

export interface PropertiesReadOptions {
    /** Overrides the content of files, typically for documents being edited. */
    contentOf?: (file: string) => string | undefined;
    env?: NodeJS.ProcessEnv;
    globalFile?: string;
}

/**
 * Returns the properties applying to the base dir: its own and the inherited ones, interpolated, with the
 * global properties as fallback.
 */
export function readBaseProperties(baseDir: string, options: PropertiesReadOptions = {}): JekaProperties {
    const global = readGlobal(options);
    const merged = new Map<string, string>(global);
    const dir = path.resolve(baseDir);
    const localProps = readLocalProperties(dir, options, global);
    const fileProps = readRecursively(dir, true, options, global, localProps);
    for (const [key, value] of localProps) {
        fileProps.set(key, value);
    }
    for (const [key, value] of fileProps) {
        merged.set(key, value);
    }
    return new JekaProperties(merged, new Set(fileProps.keys()));
}

/**
 * The root of the build containing the dir: the topmost dir of the chain of jeka.properties files, stopping at a dir
 * declaring 'jeka.root=true', as PropertiesHandler#buildRoot.
 */
export function buildRoot(baseDir: string, options: PropertiesReadOptions = {}): string {
    let result = path.resolve(baseDir);
    let parent = path.dirname(result);
    while (!isDeclaredRoot(readFile(path.join(result, PROPERTIES_FILE), options)) && parent !== result
            && fileExists(path.join(parent, PROPERTIES_FILE), options)) {
        result = parent;
        parent = path.dirname(result);
    }
    return result;
}

/** Whether the raw properties of a jeka.properties declare 'jeka.root=true', with or without '_'. */
function isDeclaredRoot(rawProps: Map<string, string>): boolean {
    const value = rawProps.get(ROOT_PROP) ?? rawProps.get('_' + ROOT_PROP);
    return value !== undefined && value.trim().toLowerCase() === 'true';
}

/** The jeka.local.properties of the build root, interpolated against env vars, itself and global properties. */
function readLocalProperties(baseDir: string, options: PropertiesReadOptions,
                             global: Map<string, string>): Map<string, string> {
    const root = buildRoot(baseDir, options);
    let raw = readFile(path.join(root, LOCAL_PROPERTIES_FILE), options);
    raw = root === baseDir ? mergeUnderscore(raw) : withoutUnderscore(raw);
    raw = resolvePlus(raw, new Map());
    return interpolateAll(raw, new Map(), new Map(), global, options.env ?? process.env);
}

function readGlobal(options: PropertiesReadOptions): Map<string, string> {
    const file = options.globalFile ?? globalPropertiesFile(options.env);
    return readFile(file, options);
}

function readFile(file: string, options: PropertiesReadOptions): Map<string, string> {
    const content = options.contentOf?.(file);
    if (content !== undefined) {
        return parseProperties(content);
    }
    if (!fs.existsSync(file)) {
        return new Map();
    }
    return readPropertiesFile(file);
}

function fileExists(file: string, options: PropertiesReadOptions): boolean {
    return options.contentOf?.(file) !== undefined || fs.existsSync(file);
}

function readRecursively(baseDir: string, origin: boolean, options: PropertiesReadOptions,
                         global: Map<string, string>, localProps: Map<string, string>): Map<string, string> {
    const file = path.join(baseDir, PROPERTIES_FILE);
    let raw = readFile(file, options);
    const declaredRoot = isDeclaredRoot(raw);
    raw = origin ? mergeUnderscore(raw) : withoutUnderscore(raw);
    let parentProps = new Map<string, string>();
    const parentDir = path.dirname(baseDir);
    if (!declaredRoot && parentDir !== baseDir && fileExists(path.join(parentDir, PROPERTIES_FILE), options)) {
        parentProps = readRecursively(parentDir, false, options, global, localProps);
    }
    raw = resolvePlus(raw, parentProps);  // with no parent, '+my.prop' is read as 'my.prop'
    const interpolated = interpolateAll(raw, localProps, parentProps, global, options.env ?? process.env);
    const result = new Map(parentProps);
    for (const [key, value] of interpolated) {
        result.set(key, value);
    }
    return result;
}

function mergeUnderscore(props: Map<string, string>): Map<string, string> {
    const result = withoutUnderscore(props);
    for (const [key, value] of props) {
        if (key.startsWith('_') && key.substring(1).trim() !== '') {
            result.set(key.substring(1), value);
        }
    }
    return result;
}

function withoutUnderscore(props: Map<string, string>): Map<string, string> {
    const result = new Map<string, string>();
    for (const [key, value] of props) {
        if (!key.startsWith('_')) {
            result.set(key, value);
        }
    }
    return result;
}

function resolvePlus(props: Map<string, string>, parentProps: Map<string, string>): Map<string, string> {
    const result = new Map<string, string>();
    for (const [key, value] of props) {
        if (!key.startsWith('+')) {
            if (!result.has(key)) {
                result.set(key, value);
            }
        } else {
            const name = key.substring(1);
            const parentValue = parentProps.get(name);
            result.set(name, !parentValue || parentValue.trim() === '' ? value : parentValue + ' ' + value);
        }
    }
    return result;
}

/** References are resolved from env vars, the local properties, the file's own properties, its parents', then global ones. */
function interpolateAll(raw: Map<string, string>, localProps: Map<string, string>, parentProps: Map<string, string>,
                        global: Map<string, string>, env: NodeJS.ProcessEnv): Map<string, string> {
    const lookup = (token: string): string | undefined =>
        env[token] ?? localProps.get(token) ?? raw.get(token) ?? parentProps.get(token) ?? global.get(token);
    const result = new Map<string, string>();
    for (const [key, value] of raw) {
        result.set(key, interpolate(value, lookup));
    }
    return result;
}

/**
 * Replaces '${xxx}' tokens. Unresolved tokens are left as is: JeKa fails on them, but the IDE
 * should still display something.
 */
export function interpolate(value: string, lookup: (token: string) => string | undefined, depth = 0): string {
    if (depth > 10) {
        return value;
    }
    return value.replace(/\$\{([^}]+)\}/g, (match, token: string) => {
        const resolved = lookup(token);
        return resolved === undefined ? match : interpolate(resolved, lookup, depth + 1);
    });
}

/**
 * Command shorthands ('jeka.cmd.xxx') declared in jeka.properties files, sorted by name, without the
 * '_append' one. As JkExternalToolApi#getCmdShorthandsProperties, global ones are not listed.
 */
export function cmdShorthands(props: JekaProperties): Map<string, string> {
    const all = props.allStartingWith(CMD_PREFIX);
    const names = [...all.keys()]
        .filter(name => !name.startsWith('_append') && props.isFromBaseFiles(CMD_PREFIX + name))
        .sort();
    return new Map(names.map(name => [name, all.get(name)!]));
}

/**
 * Names of the KBeans activated in properties, with '@xxx=' (and not '@xxx=off').
 */
export function kbeansDeclaredInProperties(props: JekaProperties): string[] {
    const result: string[] = [];
    for (const [key, value] of props.allStartingWith('@')) {
        if (key.includes('.') || key === '') {
            continue;
        }
        if (value.trim() !== 'off') {
            result.push(key);
        }
    }
    return result;
}

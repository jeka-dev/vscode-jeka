/*
 * KBean model: naming rules (mirroring dev.jeka.core.tool.KBean), reading of the KBean caches written by JeKa
 * in .jeka-work, parsing of KBean sources (Java and Kotlin) and of 'jeka xxx: --doc-md' output.
 */

import * as fs from 'fs';
import * as path from 'path';
import { kbeanFormerNames } from './jekaVersions';
import { JEKA_WORK_DIR, KBEAN_CLASSES_CACHE_FILE, KBEAN_INIT_STORE_FILE } from './locations';
import { parseProperties } from './properties';

const SUFFIX = 'KBean';

export interface Location {
    file: string;
    /** 0-based line. */
    line: number;
}

export interface KBeanMember {
    name: string;
    doc?: string;
    location?: Location;
}

export interface KBeanField extends KBeanMember {
    type?: string;
}

export interface KBeanInfo {
    className: string;
    name: string;
    doc?: string;
    methods: KBeanMember[];
    fields: KBeanField[];
    /** Source location, for KBeans whose source is in the workspace. */
    location?: Location;
    local: boolean;
}

export function simpleName(className: string): string {
    const i = className.lastIndexOf('.');
    return i >= 0 ? className.substring(i + 1) : className;
}

/** Package and simple name of a class name, possibly of a nested class ('a.b.Outer$Inner'). */
export function splitClassName(className: string): { pkg: string; simple: string } {
    const dot = className.lastIndexOf('.');
    const pkg = dot >= 0 ? className.substring(0, dot) : '';
    const binarySimple = className.substring(dot + 1);
    return { pkg, simple: binarySimple.substring(binarySimple.lastIndexOf('$') + 1) };
}

function uncapitalize(text: string): string {
    return text.length === 0 ? text : text[0].toLowerCase() + text.substring(1);
}

/** Mirrors KBean#name. */
export function kbeanName(className: string): string {
    const simple = simpleName(className);
    if (!simple.endsWith(SUFFIX) || simple === SUFFIX) {
        return uncapitalize(simple);
    }
    return uncapitalize(simple.substring(0, simple.length - SUFFIX.length));
}

/** Mirrors KBean#nameMatches. */
export function kbeanNameMatches(className: string, candidate: string | undefined): boolean {
    if (!candidate) {
        return false;
    }
    if (candidate === className) {
        return true;
    }
    const uncapitalizedSimple = uncapitalize(simpleName(className));
    if (uncapitalize(candidate) === uncapitalizedSimple) {
        return true;
    }
    if (className.endsWith(SUFFIX)) {
        return uncapitalizedSimple === candidate + SUFFIX;
    }
    return false;
}

/** Whether the candidate is a name of the KBean class, or one of its former names (@JkFormerNames, JeKa 0.12+). */
export function kbeanNameOrFormerNameMatches(className: string, candidate: string | undefined): boolean {
    return kbeanNameMatches(className, candidate) || (!!candidate && kbeanFormerNames(className).includes(candidate));
}

/**
 * The KBean class of the name, among the class names: one whose name matches, else one having it as former name,
 * as KBeanFormerNames#findClassName does.
 */
export function findKBeanClass<T>(candidates: T[], name: string, className: (candidate: T) => string): T | undefined {
    return candidates.find(c => kbeanNameMatches(className(c), name))
        ?? candidates.find(c => kbeanFormerNames(className(c)).includes(name));
}

/** Fully qualified names of the KBeans found in the classpath of the base, at its last run. */
export function readCachedKBeanClasses(baseDir: string): string[] {
    const file = path.join(baseDir, JEKA_WORK_DIR, KBEAN_CLASSES_CACHE_FILE);
    try {
        return fs.readFileSync(file, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(s => s !== '');
    } catch {
        return [];
    }
}

export interface InitKBeans {
    defaultClassName?: string;
    involvedClassNames: string[];
}

/** Default and initialized KBeans of the base, at its last run. Mirrors KBeanInitStore#read. */
export function readInitKBeans(baseDir: string): InitKBeans {
    const file = path.join(baseDir, JEKA_WORK_DIR, KBEAN_INIT_STORE_FILE);
    let content: string;
    try {
        content = fs.readFileSync(file, 'utf8');
    } catch {
        return { involvedClassNames: [] };
    }
    const props = parseProperties(content);
    const defaultClassName = props.get('default')?.trim();
    return {
        defaultClassName: defaultClassName ? defaultClassName : undefined,
        involvedClassNames: (props.get('involved') ?? '').split(',').map(s => s.trim()).filter(s => s !== ''),
    };
}

// ------------------------------------------------------------------------------------------------------------
// Source parsing
// ------------------------------------------------------------------------------------------------------------

/**
 * Replaces comments and the content of string/char literals with spaces, keeping offsets (and line breaks),
 * so that regular expressions and brace counting can work on code only.
 */
export function maskSource(text: string): string {
    const out = text.split('');
    const blank = (from: number, to: number) => {
        for (let k = from; k < to && k < out.length; k++) {
            if (out[k] !== '\n' && out[k] !== '\r') {
                out[k] = ' ';
            }
        }
    };
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        const next = text[i + 1];
        if (c === '/' && next === '/') {
            const end = text.indexOf('\n', i);
            const stop = end < 0 ? text.length : end;
            blank(i, stop);
            i = stop;
        } else if (c === '/' && next === '*') {
            const end = text.indexOf('*/', i + 2);
            const stop = end < 0 ? text.length : end + 2;
            blank(i, stop);
            i = stop;
        } else if (c === '"' && text.startsWith('"""', i)) {
            const end = text.indexOf('"""', i + 3);
            const stop = end < 0 ? text.length : end;
            blank(i + 3, stop);
            i = stop + 3;
        } else if (c === '"' || c === '\'') {
            let j = i + 1;
            while (j < text.length && text[j] !== c && text[j] !== '\n') {
                j += text[j] === '\\' ? 2 : 1;
            }
            blank(i + 1, j);
            i = j + 1;
        } else {
            i++;
        }
    }
    return out.join('');
}

/** Returns the offset of the brace closing the one at the specified offset, in masked text. */
function matchingBrace(masked: string, openOffset: number): number {
    let depth = 0;
    for (let i = openOffset; i < masked.length; i++) {
        if (masked[i] === '{') {
            depth++;
        } else if (masked[i] === '}') {
            depth--;
            if (depth === 0) {
                return i;
            }
        }
    }
    return masked.length;
}

/** For each offset of the text, its brace depth, relative to the start. */
function depths(masked: string, from: number, to: number): Int32Array {
    const result = new Int32Array(to - from + 1);
    let depth = 0;
    for (let i = from; i < to; i++) {
        result[i - from] = depth;
        if (masked[i] === '{' || masked[i] === '(') {
            depth++;
        } else if (masked[i] === '}' || masked[i] === ')') {
            depth--;
        }
    }
    return result;
}

function lineOf(text: string, offset: number): number {
    let line = 0;
    for (let i = 0; i < offset && i < text.length; i++) {
        if (text[i] === '\n') {
            line++;
        }
    }
    return line;
}

/**
 * Extracts the text of the string literals of the '@JkDoc(...)' annotation found in the annotation text,
 * concatenated.
 */
export function extractJkDoc(annotations: string): string | undefined {
    const start = annotations.search(/@JkDoc\s*\(/);
    if (start < 0) {
        return undefined;
    }
    let i = annotations.indexOf('(', start) + 1;
    let depth = 1;
    let result = '';
    let found = false;
    while (i < annotations.length && depth > 0) {
        const c = annotations[i];
        if (annotations.startsWith('"""', i)) {
            const end = annotations.indexOf('"""', i + 3);
            const stop = end < 0 ? annotations.length : end;
            result += stripTextBlock(annotations.substring(i + 3, stop));
            found = true;
            i = stop + 3;
            continue;
        }
        if (c === '"') {
            let j = i + 1;
            let literal = '';
            while (j < annotations.length && annotations[j] !== '"') {
                if (annotations[j] === '\\' && j + 1 < annotations.length) {
                    const e = annotations[j + 1];
                    literal += e === 'n' ? '\n' : e === 't' ? '\t' : e;
                    j += 2;
                } else {
                    literal += annotations[j];
                    j++;
                }
            }
            result += literal;
            found = true;
            i = j + 1;
            continue;
        }
        if (c === '(') {
            depth++;
        } else if (c === ')') {
            depth--;
        } else if (c === ',' && depth === 1 && found) {
            break;  // other annotation attributes
        }
        i++;
    }
    return found ? result.trim() : undefined;
}

function stripTextBlock(text: string): string {
    const lines = text.replace(/^[ \t]*\r?\n/, '').split(/\r?\n/);
    const indents = lines.filter(l => l.trim() !== '').map(l => l.match(/^[ \t]*/)![0].length);
    const indent = indents.length ? Math.min(...indents) : 0;
    return lines.map(l => l.substring(indent)).join('\n');
}

/** A class declaration found in a source file, possibly a KBean. */
export interface ParsedClass {
    className: string;
    superClass?: string;
    doc?: string;
    methods: KBeanMember[];
    fields: KBeanField[];
    location: Location;
    deprecated: boolean;
}

const ANNOTATIONS = String.raw`((?:@[\w.]+(?:\s*\([^)]*(?:\([^)]*\)[^)]*)*\))?\s*)*)`;

/**
 * Parses the top-level and nested classes of a Java source, with their public no-arg void methods and their
 * public (or @JkDoc annotated) non-static fields.
 */
export function parseJavaSource(text: string, file: string): ParsedClass[] {
    const masked = maskSource(text);
    const pkgMatch = /^\s*package\s+([\w.]+)\s*;/m.exec(masked);
    const pkg = pkgMatch ? pkgMatch[1] : '';
    const result: ParsedClass[] = [];
    const classRegex = new RegExp(ANNOTATIONS + String.raw`((?:public|protected|private|abstract|static|final|\s)*)\bclass\s+(\w+)(?:\s*<[^{]*?>)?(?:\s+extends\s+([\w.]+))?[^{;]*\{`, 'g');
    let m: RegExpExecArray | null;
    while ((m = classRegex.exec(masked)) !== null) {
        const annotationsText = text.substring(m.index, m.index + m[1].length);
        const simple = m[3];
        const open = m.index + m[0].length - 1;
        const close = matchingBrace(masked, open);
        const bodyStart = open + 1;
        const nameOffset = m.index + m[0].indexOf(simple, m[1].length + m[2].length);
        result.push({
            className: pkg ? `${pkg}.${outerPrefix(result, m.index)}${simple}` : `${outerPrefix(result, m.index)}${simple}`,
            superClass: m[4],
            doc: extractJkDoc(annotationsText),
            methods: parseJavaMethods(text, masked, file, bodyStart, close),
            fields: parseJavaFields(text, masked, file, bodyStart, close),
            location: { file, line: lineOf(text, nameOffset) },
            deprecated: /@Deprecated\b/.test(annotationsText),
        });
        (result[result.length - 1] as ParsedClassWithRange).range = [open, close];
    }
    return result;
}

interface ParsedClassWithRange extends ParsedClass {
    range?: [number, number];
}

// Nested classes are named Outer$Inner, as in their binary name
function outerPrefix(previous: ParsedClass[], offset: number): string {
    for (let k = previous.length - 1; k >= 0; k--) {
        const range = (previous[k] as ParsedClassWithRange).range;
        if (range && range[0] < offset && offset < range[1]) {
            const outer = previous[k].className;
            const dot = outer.lastIndexOf('.');
            return outer.substring(dot + 1) + '$';
        }
    }
    return '';
}

function parseJavaMethods(text: string, masked: string, file: string, from: number, to: number): KBeanMember[] {
    const body = masked.substring(from, to);
    const depth = depths(masked, from, to);
    const regex = new RegExp(ANNOTATIONS + String.raw`((?:public|protected|private|static|final|synchronized|abstract|default|\s)+)void\s+(\w+)\s*\(\s*\)`, 'g');
    const result: KBeanMember[] = [];
    let m: RegExpExecArray | null;
    while ((m = regex.exec(body)) !== null) {
        if (depth[m.index] !== 0) {
            continue;
        }
        const modifiers = m[2];
        if (!/\bpublic\b/.test(modifiers) || /\bstatic\b/.test(modifiers)) {
            continue;
        }
        const annotationsText = text.substring(from + m.index, from + m.index + m[1].length);
        if (/@Deprecated\b/.test(annotationsText)) {
            continue;
        }
        const nameOffset = from + m.index + m[0].lastIndexOf(m[3]);
        result.push({
            name: m[3],
            doc: extractJkDoc(annotationsText),
            location: { file, line: lineOf(text, nameOffset) },
        });
    }
    return result;
}

function parseJavaFields(text: string, masked: string, file: string, from: number, to: number): KBeanField[] {
    const body = masked.substring(from, to);
    const depth = depths(masked, from, to);
    const regex = new RegExp(ANNOTATIONS + String.raw`((?:public|protected|private|static|final|transient|volatile)\s+)*([\w.]+(?:\s*<[\w.<>?,\s\[\]]*>)?(?:\s*\[\s*\])*)\s+(\w+)\s*(?:=|;)`, 'g');
    const result: KBeanField[] = [];
    let m: RegExpExecArray | null;
    while ((m = regex.exec(body)) !== null) {
        if (depth[m.index] !== 0) {
            continue;
        }
        // Make sure the match starts at a statement boundary
        const before = body.substring(0, m.index).replace(/\s+$/, '');
        if (before.length > 0 && !/[;{}]$/.test(before) && !/\)$/.test(before)) {
            continue;
        }
        const annotationsText = text.substring(from + m.index, from + m.index + m[1].length);
        const declaration = m[0];
        const modifiers = declaration.substring(m[1].length, declaration.indexOf(m[3], m[1].length));
        const type = m[3];
        if (['return', 'throw', 'new', 'else', 'package', 'import', 'class'].includes(type)) {
            continue;
        }
        if (/\bstatic\b/.test(modifiers)) {
            continue;
        }
        const doc = extractJkDoc(annotationsText);
        if (!/\bpublic\b/.test(modifiers) && doc === undefined) {
            continue;
        }
        if (/@JkInject\b/.test(annotationsText)) {
            continue;
        }
        const nameOffset = from + m.index + declaration.lastIndexOf(m[4]);
        result.push({ name: m[4], type: type.replace(/\s+/g, ''), doc, location: { file, line: lineOf(text, nameOffset) } });
    }
    return result;
}

/**
 * Parses the classes of a Kotlin source, with their public no-arg functions returning Unit, and their public
 * properties.
 */
export function parseKotlinSource(text: string, file: string): ParsedClass[] {
    const masked = maskSource(text);
    const pkgMatch = /^\s*package\s+([\w.]+)/m.exec(masked);
    const pkg = pkgMatch ? pkgMatch[1] : '';
    const result: ParsedClass[] = [];
    const classRegex = new RegExp(ANNOTATIONS + String.raw`((?:public|internal|private|open|abstract|final|data|\s)*)\bclass\s+(\w+)[^{:]*?(?::\s*([\w.]+)\s*(?:\([^)]*\))?[^{]*)?\{`, 'g');
    let m: RegExpExecArray | null;
    while ((m = classRegex.exec(masked)) !== null) {
        const annotationsText = text.substring(m.index, m.index + m[1].length);
        const simple = m[3];
        const open = m.index + m[0].length - 1;
        const close = matchingBrace(masked, open);
        const nameOffset = m.index + m[0].indexOf(simple, m[1].length + m[2].length);
        const body = masked.substring(open + 1, close);
        const depth = depths(masked, open + 1, close);
        const methods: KBeanMember[] = [];
        const funRegex = new RegExp(ANNOTATIONS + String.raw`((?:public|internal|private|protected|open|override|final|\s)*)fun\s+(\w+)\s*\(\s*\)\s*(?::\s*Unit\s*)?(?=[{=\n])`, 'g');
        let f: RegExpExecArray | null;
        while ((f = funRegex.exec(body)) !== null) {
            if (depth[f.index] !== 0 || /\b(private|protected|internal)\b/.test(f[2])) {
                continue;
            }
            const annotationsText2 = text.substring(open + 1 + f.index, open + 1 + f.index + f[1].length);
            if (/@Deprecated\b/.test(annotationsText2)) {
                continue;
            }
            methods.push({
                name: f[3],
                doc: extractJkDoc(annotationsText2),
                location: { file, line: lineOf(text, open + 1 + f.index + f[0].lastIndexOf(f[3])) },
            });
        }
        const fields: KBeanField[] = [];
        const propRegex = new RegExp(ANNOTATIONS + String.raw`((?:public|internal|private|protected|open|override|lateinit|final|\s)*)var\s+(\w+)\s*(?::\s*([\w.<>?, ]+))?`, 'g');
        let p: RegExpExecArray | null;
        while ((p = propRegex.exec(body)) !== null) {
            if (depth[p.index] !== 0 || /\b(private|protected|internal)\b/.test(p[2])) {
                continue;
            }
            const annotationsText2 = text.substring(open + 1 + p.index, open + 1 + p.index + p[1].length);
            fields.push({
                name: p[3],
                type: p[4]?.trim(),
                doc: extractJkDoc(annotationsText2),
                location: { file, line: lineOf(text, open + 1 + p.index + p[0].indexOf(p[3], p[1].length + p[2].length)) },
            });
        }
        result.push({
            className: pkg ? `${pkg}.${simple}` : simple,
            superClass: m[4],
            doc: extractJkDoc(annotationsText),
            methods,
            fields,
            location: { file, line: lineOf(text, nameOffset) },
            deprecated: /@Deprecated\b/.test(annotationsText),
        });
    }
    return result;
}

export function parseSource(text: string, file: string): ParsedClass[] {
    if (file.endsWith('.kt')) {
        return parseKotlinSource(text, file);
    }
    if (file.endsWith('.java')) {
        return parseJavaSource(text, file);
    }
    return [];
}

/**
 * Selects the KBean classes among the parsed ones: the ones extending KBean, directly or through other
 * parsed classes, or through a known KBean class.
 */
export function selectKBeans(classes: ParsedClass[], knownKBeanClassNames: string[] = []): KBeanInfo[] {
    const bySimpleName = new Map<string, ParsedClass>();
    const byName = new Map<string, ParsedClass>();
    for (const cls of classes) {
        bySimpleName.set(simpleName(cls.className).replace(/^.*\$/, ''), cls);
        byName.set(cls.className, cls);
    }
    const knownSimpleNames = new Set(knownKBeanClassNames.map(simpleName));
    const isKBean = (cls: ParsedClass, seen: Set<ParsedClass>): boolean => {
        if (!cls.superClass || seen.has(cls)) {
            return false;
        }
        seen.add(cls);
        const superSimple = simpleName(cls.superClass);
        if (superSimple === 'KBean' || knownSimpleNames.has(superSimple) || knownKBeanClassNames.includes(cls.superClass)) {
            return true;
        }
        const parent = byName.get(cls.superClass) ?? bySimpleName.get(superSimple);
        return parent ? isKBean(parent, seen) : false;
    };
    const members = (cls: ParsedClass, seen: Set<ParsedClass>): { methods: KBeanMember[]; fields: KBeanField[] } => {
        seen.add(cls);
        const parent = cls.superClass ? byName.get(cls.superClass) ?? bySimpleName.get(simpleName(cls.superClass)) : undefined;
        const inherited = parent && !seen.has(parent) ? members(parent, seen) : { methods: [], fields: [] };
        return {
            methods: mergeMembers(inherited.methods, cls.methods),
            fields: mergeMembers(inherited.fields, cls.fields),
        };
    };
    return classes
        .filter(cls => !cls.deprecated && isKBean(cls, new Set()))
        .map(cls => {
            const all = members(cls, new Set());
            return {
                className: cls.className,
                name: kbeanName(cls.className.replace(/^.*\$/, '')),
                doc: cls.doc,
                methods: all.methods,
                fields: all.fields,
                location: cls.location,
                local: true,
            };
        });
}

function mergeMembers<T extends KBeanMember>(inherited: T[], own: T[]): T[] {
    const ownNames = new Set(own.map(m => m.name));
    return [...inherited.filter(m => !ownNames.has(m.name)), ...own];
}

// ------------------------------------------------------------------------------------------------------------
// 'jeka xxx: --doc-md' output
// ------------------------------------------------------------------------------------------------------------

export interface KBeanDoc {
    doc?: string;
    fields: KBeanField[];
    methods: KBeanMember[];
}

function cleanMd(text: string): string {
    return text.replace(/<br\/?>/g, '\n').replace(/\\\|/g, '|').trim();
}

/**
 * Parses the Markdown documentation of a KBean, as printed by 'jeka xxx: --doc-md'.
 */
export function parseDocMd(output: string): KBeanDoc {
    const lines = output.split(/\r?\n/);
    const fields: KBeanField[] = [];
    const methods: KBeanMember[] = [];
    let section: 'intro' | 'fields' | 'methods' | 'other' = 'intro';
    const intro: string[] = [];
    for (const line of lines) {
        const trimmed = line.trim();
        if (/^\*\*.*fields.*\*\*$/i.test(trimmed)) {
            section = 'fields';
            continue;
        }
        if (/^\*\*.*methods.*\*\*$/i.test(trimmed)) {
            section = 'methods';
            continue;
        }
        if (section === 'intro') {
            if (trimmed.startsWith('|')) {
                section = 'other';
            } else {
                intro.push(line);
            }
            continue;
        }
        if (!trimmed.startsWith('|') || /^\|\s*-/.test(trimmed)) {
            continue;
        }
        const cells = splitRow(trimmed);
        if (cells.length < 1) {
            continue;
        }
        const first = cells[0];
        if (/^(Field|Method)$/i.test(first)) {
            continue;
        }
        if (section === 'fields') {
            const m = /^([\w.\-$]+)\s*(?:\[(.*)\])?$/.exec(first);
            if (m) {
                fields.push({ name: m[1], type: m[2], doc: cells[1] ? cleanMd(cells[1]) : undefined });
            }
        } else if (section === 'methods') {
            const m = /^(\w+)$/.exec(first);
            if (m) {
                methods.push({ name: m[1], doc: cells[1] ? cleanMd(cells[1]) : undefined });
            }
        }
    }
    const doc = intro.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return { doc: doc === '' ? undefined : doc, fields, methods };
}

function splitRow(row: string): string[] {
    const cells: string[] = [];
    let current = '';
    for (let i = 1; i < row.length; i++) {
        const c = row[i];
        if (c === '\\' && row[i + 1] === '|') {
            current += '|';
            i++;
        } else if (c === '|') {
            cells.push(current.trim());
            current = '';
        } else {
            current += c;
        }
    }
    if (current.trim() !== '') {
        cells.push(current.trim());
    }
    return cells;
}

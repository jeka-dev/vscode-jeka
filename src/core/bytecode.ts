/*
 * Reading of KBean class files, to discover what JeKa only declares in bytecode: @JkSuggest annotations (CLASS
 * retention, so stored as RuntimeInvisibleAnnotations and not visible to reflection) and enum constants of field
 * types. As the IntelliJ plugin does through PSI, the field path of a property ('@bundle.jpackage.options.all.--name')
 * is followed through field types and superclasses, from the KBean classpath JeKa writes in .jeka-work.
 */

import * as fs from 'fs';
import * as path from 'path';
import { JEKA_WORK_DIR } from './locations';
import { readZipEntry } from './zip';

export const JK_SUGGEST = 'Ldev/jeka/core/tool/JkSuggest;';
export const JK_DEP_SUGGEST = 'Ldev/jeka/core/api/depmanagement/JkDepSuggest;';
export const JK_MULTI_VALUE = 'Ldev/jeka/core/tool/JkMultiValue;';

const ACC_ENUM = 0x4000;

/**
 * Value of an annotation element: strings, int-like constants (booleans are 0 or 1) and arrays. Other values
 * (longs, floats, enums, classes, nested annotations) are kept as undefined.
 */
export type ElementValue = string | number | ElementValue[] | undefined;

export interface AnnotationInfo {
    /** Type descriptor, as 'Ldev/jeka/core/tool/JkSuggest;'. */
    type: string;
    values: Map<string, ElementValue>;
}

export interface FieldInfo {
    name: string;
    /** Type descriptor, as 'Ljava/lang/String;'. */
    descriptor: string;
    /** Generic signature, as 'Ldev/jeka/core/tool/JkMultiValue<Ljava/lang/String;>;', if any. */
    signature?: string;
    accessFlags: number;
    annotations: AnnotationInfo[];
}

export interface ClassInfo {
    /** Internal name, as 'a/b/Outer$Inner'. */
    name: string;
    superName?: string;
    accessFlags: number;
    fields: FieldInfo[];
}

class Reader {
    private p = 0;
    constructor(private readonly buf: Buffer) {
    }
    u1() { return this.buf.readUInt8(this.p++); }
    u2() { const v = this.buf.readUInt16BE(this.p); this.p += 2; return v; }
    u4() { const v = this.buf.readUInt32BE(this.p); this.p += 4; return v; }
    skip(n: number) { this.p += n; }
    bytes(n: number) { const b = this.buf.subarray(this.p, this.p + n); this.p += n; return b; }
}

// Modified UTF-8: like UTF-8 for the strings found in class names, descriptors and annotation values, except
// for the null character (encoded on 2 bytes) and supplementary characters (as surrogate pairs)
function decodeModifiedUtf8(bytes: Buffer): string {
    let result = '';
    for (let i = 0; i < bytes.length;) {
        const a = bytes[i];
        if (a < 0x80) {
            result += String.fromCharCode(a);
            i++;
        } else if ((a & 0xe0) === 0xc0) {
            result += String.fromCharCode(((a & 0x1f) << 6) | (bytes[i + 1] & 0x3f));
            i += 2;
        } else {
            result += String.fromCharCode(((a & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f));
            i += 3;
        }
    }
    return result;
}

/** Parses a class file: its name, superclass and fields, with their annotations. */
export function parseClassFile(buf: Buffer): ClassInfo {
    const r = new Reader(buf);
    if (r.u4() !== 0xcafebabe) {
        throw new Error('Not a class file');
    }
    r.skip(4);  // minor and major versions
    const count = r.u2();
    const utf8: (string | undefined)[] = new Array(count);
    const ints: (number | undefined)[] = new Array(count);
    const classIndex: number[] = new Array(count);
    for (let i = 1; i < count; i++) {
        const tag = r.u1();
        switch (tag) {
            case 1: utf8[i] = decodeModifiedUtf8(r.bytes(r.u2())); break;
            case 3: ints[i] = r.u4() | 0; break;  // also holds booleans, chars, bytes and shorts
            case 7: classIndex[i] = r.u2(); break;
            case 8: case 16: case 19: case 20: r.skip(2); break;
            case 15: r.skip(3); break;
            case 4: case 9: case 10: case 11: case 12: case 17: case 18: r.skip(4); break;
            case 5: case 6: r.skip(8); i++; break;  // longs and doubles take two entries
            default: throw new Error(`Unknown constant pool tag ${tag}`);
        }
    }
    const className = (index: number) => (index ? utf8[classIndex[index]] : undefined);
    const accessFlags = r.u2();
    const name = className(r.u2()) ?? '';
    const superName = className(r.u2());
    r.skip(2 * r.u2());  // interfaces

    const readElementValue = (): ElementValue => {
        const tag = String.fromCharCode(r.u1());
        switch (tag) {
            case 's': return utf8[r.u2()];
            case 'Z': case 'B': case 'C': case 'I': case 'S': return ints[r.u2()];
            case 'e': r.skip(4); return undefined;
            case '@': readAnnotation(); return undefined;
            case '[': {
                const values: ElementValue[] = [];
                for (let n = r.u2(); n > 0; n--) {
                    values.push(readElementValue());
                }
                return values;
            }
            default: r.skip(2); return undefined;  // longs, floats, doubles and classes
        }
    };
    const readAnnotation = (): AnnotationInfo => {
        const type = utf8[r.u2()] ?? '';
        const values = new Map<string, ElementValue>();
        for (let n = r.u2(); n > 0; n--) {
            const elementName = utf8[r.u2()] ?? '';
            values.set(elementName, readElementValue());
        }
        return { type, values };
    };

    const fields: FieldInfo[] = [];
    for (let n = r.u2(); n > 0; n--) {
        const fieldFlags = r.u2();
        const fieldName = utf8[r.u2()] ?? '';
        const descriptor = utf8[r.u2()] ?? '';
        let signature: string | undefined;
        const annotations: AnnotationInfo[] = [];
        for (let a = r.u2(); a > 0; a--) {
            const attributeName = utf8[r.u2()];
            const length = r.u4();
            if (attributeName === 'RuntimeInvisibleAnnotations' || attributeName === 'RuntimeVisibleAnnotations') {
                for (let k = r.u2(); k > 0; k--) {
                    annotations.push(readAnnotation());
                }
            } else if (attributeName === 'Signature') {
                signature = utf8[r.u2()];
            } else {
                r.skip(length);
            }
        }
        fields.push({ name: fieldName, descriptor, signature, accessFlags: fieldFlags, annotations });
    }
    // Methods and class attributes are not needed
    return { name, superName, accessFlags, fields };
}

/** Internal name of the class of an object type descriptor ('La/b/C;' gives 'a/b/C'), or undefined. */
export function classOfDescriptor(descriptor: string | undefined): string | undefined {
    const m = /^L([^;<]+)[;<]/.exec(descriptor ?? '');
    return m ? m[1] : undefined;
}

/** Type argument of a generic signature ('La/Multi<Ljava/lang/String;>;' gives 'Ljava/lang/String;'). */
export function typeArgument(signature: string | undefined): string | undefined {
    const m = /^L[^<;]+<(L[^<;]+;)>;$/.exec(signature ?? '');
    return m ? m[1] : undefined;
}

function stringsOf(value: ElementValue): string[] {
    if (typeof value === 'string') {
        return [value];
    }
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/**
 * What '@JkDepSuggest' of a field suggests, as the IntelliJ plugin reads it (PsiHelper#toDepSuggest):
 * - a comma-separated hint enumerates the choices,
 * - with versionOnly, the hint is a 'group:name' module whose versions are suggested,
 * - else, the hint starts a coordinate search.
 */
export type DependencySuggestion =
    | { kind: 'choices'; values: string[] }
    | { kind: 'versions'; moduleId: string }
    | { kind: 'coordinates'; hint: string };

export function dependencySuggestionOf(field: FieldInfo): DependencySuggestion | undefined {
    const annotation = field.annotations.find(a => a.type === JK_DEP_SUGGEST);
    if (!annotation) {
        return undefined;
    }
    const hintValue = annotation.values.get('hint');
    const hint = typeof hintValue === 'string' ? hintValue.trim() : '';
    if (hint.includes(',')) {
        return { kind: 'choices', values: hint.split(',').map(s => s.trim()).filter(s => s !== '') };
    }
    if (annotation.values.get('versionOnly') === 1) {
        return { kind: 'versions', moduleId: hint.replace(/:+$/, '') };
    }
    return { kind: 'coordinates', hint };
}

/** The '@JkDepSuggest' suggestion of the field that the property sets, if annotated. */
export function dependencySuggestion(finder: ClassFinder, kbeanClassName: string, fieldPath: string):
    DependencySuggestion | undefined {
    const resolved = resolveFieldPath(finder, kbeanClassName, fieldPath);
    return resolved?.kind === 'field' ? dependencySuggestionOf(resolved.field) : undefined;
}

/** Values of the '@JkSuggest' element ('value' or 'multiValues') of the field, empty if not annotated. */
export function suggestOf(field: FieldInfo, element: 'value' | 'multiValues'): string[] {
    const annotation = field.annotations.find(a => a.type === JK_SUGGEST);
    return annotation ? stringsOf(annotation.values.get(element)) : [];
}

/** Classes of a classpath (jars and class dirs), loaded on demand. */
export class ClassFinder {

    private readonly cache = new Map<string, ClassInfo | undefined>();

    constructor(private readonly entries: string[]) {
    }

    /** The class of the internal name ('a/b/C$D'), or undefined if not found or unreadable. */
    find(internalName: string): ClassInfo | undefined {
        if (this.cache.has(internalName)) {
            return this.cache.get(internalName);
        }
        let result: ClassInfo | undefined;
        const entryName = internalName + '.class';
        for (const entry of this.entries) {
            let bytes: Buffer | undefined;
            if (entry.endsWith('.jar') || entry.endsWith('.zip')) {
                bytes = readZipEntry(entry, entryName);
            } else {
                try {
                    bytes = fs.readFileSync(path.join(entry, ...entryName.split('/')));
                } catch {
                    bytes = undefined;
                }
            }
            if (bytes) {
                try {
                    result = parseClassFile(bytes);
                } catch {
                    result = undefined;
                }
                break;
            }
        }
        this.cache.set(internalName, result);
        return result;
    }

    /** The field of the class or of its superclasses, with the class declaring it. */
    findField(internalName: string, fieldName: string): FieldInfo | undefined {
        let current: string | undefined = internalName;
        for (let depth = 0; current && current !== 'java/lang/Object' && depth < 20; depth++) {
            const cls = this.find(current);
            const field = cls?.fields.find(f => f.name === fieldName);
            if (field) {
                return field;
            }
            current = cls?.superName;
        }
        return undefined;
    }

    /**
     * Binary names ('a.b.C$D') of the class and of its superclasses found in the classpath, Object excluded.
     * Only the class itself if it is not found.
     */
    superClasses(className: string): string[] {
        const result: string[] = [];
        let current: string | undefined = className.replace(/\./g, '/');
        for (let depth = 0; current && current !== 'java/lang/Object' && depth < 20; depth++) {
            result.push(current.replace(/\//g, '.'));
            current = this.find(current)?.superName;
        }
        return result;
    }

    /** Names of the constants of the enum class, or undefined if it is not an enum. */
    enumConstants(internalName: string): string[] | undefined {
        const cls = this.find(internalName);
        if (!cls || !(cls.accessFlags & ACC_ENUM)) {
            return undefined;
        }
        return cls.fields.filter(f => f.accessFlags & ACC_ENUM).map(f => f.name);
    }
}

/**
 * The KBean classpath of a base: the jars written by JeKa in .jeka-work/jeka-kbean-classpath.txt, plus the
 * classes compiled from jeka-src.
 */
export function kbeanClasspath(baseDir: string, delimiter = path.delimiter): string[] {
    const result = [path.join(baseDir, JEKA_WORK_DIR, 'jeka-src-classes')];
    try {
        const content = fs.readFileSync(path.join(baseDir, JEKA_WORK_DIR, 'jeka-kbean-classpath.txt'), 'utf8');
        for (const item of content.split(/\r?\n/).flatMap(line => line.split(delimiter)).map(s => s.trim())) {
            if (item !== '' && !result.includes(item)) {
                result.push(path.resolve(baseDir, item));
            }
        }
    } catch {
        // JeKa has not run yet
    }
    return result;
}

/** What a property key ('@bean.' + field path) refers to in a KBean class. */
export type ResolvedPath =
    | { kind: 'field'; field: FieldInfo }
    /** A JkMultiValue field, followed by a key path (possibly empty), as 'jpackage.options.all' then '--name'. */
    | { kind: 'multiValue'; field: FieldInfo; keyPath: string };

/** Follows the field path ('pack.jarType') from the KBean class, through field types and superclasses. */
export function resolveFieldPath(finder: ClassFinder, kbeanClassName: string, fieldPath: string): ResolvedPath | undefined {
    let owner: string | undefined = kbeanClassName.replace(/\./g, '/');
    const segments = fieldPath.split('.');
    for (let i = 0; i < segments.length && owner; i++) {
        const field = finder.findField(owner, segments[i]);
        if (!field) {
            return undefined;
        }
        if (field.descriptor === JK_MULTI_VALUE) {
            return { kind: 'multiValue', field, keyPath: segments.slice(i + 1).join('.') };
        }
        if (i === segments.length - 1) {
            return { kind: 'field', field };
        }
        owner = classOfDescriptor(field.descriptor);
    }
    return undefined;
}

/**
 * Values to suggest for a property: @JkSuggest values of the field ('multiValues' ones for the values of a
 * JkMultiValue field), else the constants of an enum type. Booleans are left to the caller.
 */
export function suggestedValues(finder: ClassFinder, kbeanClassName: string, fieldPath: string): string[] {
    const resolved = resolveFieldPath(finder, kbeanClassName, fieldPath);
    if (!resolved) {
        return [];
    }
    if (resolved.kind === 'multiValue') {
        if (resolved.keyPath === '') {
            return [];  // a key is expected first
        }
        const suggested = suggestOf(resolved.field, 'multiValues');
        const elementClass = classOfDescriptor(typeArgument(resolved.field.signature));
        return suggested.length > 0 ? suggested : (elementClass ? finder.enumConstants(elementClass) ?? [] : []);
    }
    const suggested = suggestOf(resolved.field, 'value');
    const fieldClass = classOfDescriptor(resolved.field.descriptor);
    return suggested.length > 0 ? suggested : (fieldClass ? finder.enumConstants(fieldClass) ?? [] : []);
}

/**
 * Keys suggested by @JkSuggest for a JkMultiValue field ('jpackage.options.all'), empty for other fields.
 * 'terminal' tells whether a key takes a value ('key=') or sub-keys ('key.'), as the IntelliJ plugin decides:
 * values of java.lang types and enums are terminal.
 */
export function suggestedKeys(finder: ClassFinder, kbeanClassName: string, fieldPath: string):
    { keys: string[]; terminal: boolean } {
    const resolved = resolveFieldPath(finder, kbeanClassName, fieldPath);
    if (resolved?.kind !== 'multiValue' || resolved.keyPath !== '') {
        return { keys: [], terminal: true };
    }
    const elementClass = classOfDescriptor(typeArgument(resolved.field.signature));
    const terminal = !elementClass || elementClass.startsWith('java/lang/') || finder.enumConstants(elementClass) !== undefined;
    return { keys: suggestOf(resolved.field, 'value'), terminal };
}

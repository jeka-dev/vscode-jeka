/*
 * Analysis of '@kbean.field' keys of jeka.properties.
 */

import { KBeanField } from './kbeans';

export interface KBeanKey {
    /** KBean name, as written. */
    bean: string;
    /** Field path, as 'pack.jarType', or undefined for '@bean' keys. */
    fieldPath?: string;
}

/** Parses '@bean', '@bean.field.sub' keys, possibly prefixed by '_' or '+'. */
export function parseKBeanKey(key: string): KBeanKey | undefined {
    const m = /^[_+]?@([\w$.-]+)$/.exec(key);
    if (!m) {
        return undefined;
    }
    const rest = m[1];
    const dot = rest.indexOf('.');
    if (dot < 0) {
        return { bean: rest };
    }
    return { bean: rest.substring(0, dot), fieldPath: rest.substring(dot + 1) };
}

/**
 * Returns the field the path refers to. The path matches a field if it is the field name, or if it starts with
 * the field name followed by a dot: map fields and multi-value fields (as 'kotlin.preset.0') take sub-keys.
 */
export function matchField(fields: KBeanField[], fieldPath: string): KBeanField | undefined {
    const exact = fields.find(f => f.name === fieldPath);
    if (exact) {
        return exact;
    }
    // Longest field name that is a prefix of the path
    return fields
        .filter(f => fieldPath.startsWith(f.name + '.'))
        .sort((a, b) => b.name.length - a.name.length)[0];
}

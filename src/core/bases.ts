/*
 * Discovery of JeKa base dirs and of their parent/child layout.
 */

import * as fs from 'fs';
import * as path from 'path';
import { DEPENDENCIES_TXT_FILE, JEKA_OUTPUT_DIR, JEKA_SRC_DIR, JEKA_WORK_DIR, PROJECT_DEPS_FILE } from './locations';
import { CHILD_BASES_PROP, JekaProperties, PROPERTIES_FILE, readBaseProperties } from './properties';

const SKIPPED_DIRS = new Set([
    'node_modules', '.git', '.svn', '.hg', '.idea', '.vscode', JEKA_OUTPUT_DIR, JEKA_WORK_DIR, JEKA_SRC_DIR,
    'target', 'build', 'out', 'bin', '.gradle', 'src',
]);

/** Mirrors JkExternalToolApi#isJekaProject. */
export function isJekaBase(dir: string): boolean {
    return isDir(path.join(dir, JEKA_SRC_DIR))
        || isFile(path.join(dir, PROPERTIES_FILE))
        || isFile(path.join(dir, DEPENDENCIES_TXT_FILE))
        || isFile(path.join(dir, PROJECT_DEPS_FILE))
        || isFile(path.join(dir, 'jeka'))
        || isFile(path.join(dir, 'jeka.ps1'));
}

/**
 * Whether the base is a project configured in code rather than in properties, as with older JeKa versions where a
 * jeka-src KBean injects ProjectKBean, or a base with a Maven-like 'src/main' layout.
 */
export function looksLikeProject(baseDir: string): boolean {
    if (isDir(path.join(baseDir, 'src', 'main'))) {
        return true;
    }
    const visit = (dir: string, depth: number): boolean => {
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return false;
        }
        for (const entry of entries) {
            const file = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (depth < 8 && visit(file, depth + 1)) {
                    return true;
                }
            } else if (/\.(java|kt)$/.test(entry.name)) {
                try {
                    if (/\bProjectKBean\b/.test(fs.readFileSync(file, 'utf8'))) {
                        return true;
                    }
                } catch {
                    // ignore unreadable files
                }
            }
        }
        return false;
    };
    return visit(path.join(baseDir, JEKA_SRC_DIR), 0);
}

export function isDir(file: string): boolean {
    try {
        return fs.statSync(file).isDirectory();
    } catch {
        return false;
    }
}

export function isFile(file: string): boolean {
    try {
        return fs.statSync(file).isFile();
    } catch {
        return false;
    }
}

/**
 * Finds the JeKa base dirs under the root (included), down to the specified depth.
 */
export function findBaseDirs(root: string, maxDepth = 4): string[] {
    const result: string[] = [];
    const visit = (dir: string, depth: number) => {
        if (isJekaBase(dir)) {
            result.push(path.resolve(dir));
        }
        if (depth >= maxDepth) {
            return;
        }
        let children: fs.Dirent[];
        try {
            children = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const child of children) {
            if (child.isDirectory() && !SKIPPED_DIRS.has(child.name) && !child.name.startsWith('.')) {
                visit(path.join(dir, child.name), depth + 1);
            }
        }
    };
    visit(root, 0);
    return result;
}

/**
 * Child base dirs declared with 'jeka.child-bases' (or '_jeka.child-bases') in the properties of the base.
 * Mirrors RunbaseGraph#getChildBaseProps.
 */
export function childBaseDirs(baseDir: string, props: JekaProperties = readBaseProperties(baseDir)): string[] {
    const value = props.get(CHILD_BASES_PROP);
    if (!value || value.trim() === '') {
        return [];
    }
    const result: string[] = [];
    for (const item of value.split(',').map(s => s.trim()).filter(s => s !== '')) {
        if (item.endsWith('*')) {
            const parent = item === '*' ? baseDir : path.resolve(baseDir, item.substring(0, item.length - 2));
            let children: fs.Dirent[] = [];
            try {
                children = fs.readdirSync(parent, { withFileTypes: true });
            } catch {
                // ignore
            }
            children.filter(child => child.isDirectory())
                .map(child => path.join(parent, child.name))
                .filter(isJekaBase)
                .sort()
                .forEach(dir => result.push(path.resolve(dir)));
        } else {
            const candidate = path.resolve(baseDir, item);
            if (isDir(candidate)) {
                result.push(candidate);
            }
        }
    }
    return [...new Set(result)];
}

/**
 * Location of a base dir in a parent/child layout. Mirrors ModulePathInfo of the IntelliJ plugin.
 * A child base is run from its parent dir, with '-cb=<relative path>'.
 */
export interface BaseLocation {
    baseDir: string;
    /** Dir to run JeKa from. */
    runDir: string;
    /** Relative path of the base from runDir, when it is a declared child of a parent base. */
    childRelativePath?: string;
}

export function locate(baseDir: string, allBases: Iterable<string>): BaseLocation {
    const normalized = path.resolve(baseDir);
    for (const candidate of allBases) {
        if (path.resolve(candidate) === normalized) {
            continue;
        }
        if (childBaseDirs(candidate).some(child => samePath(child, normalized))) {
            return {
                baseDir: normalized,
                runDir: path.resolve(candidate),
                childRelativePath: path.relative(candidate, normalized).split(path.sep).join('/'),
            };
        }
    }
    return { baseDir: normalized, runDir: normalized };
}

export function samePath(a: string, b: string): boolean {
    const na = path.resolve(a);
    const nb = path.resolve(b);
    return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

/**
 * Returns the base dir containing the file: the closest ancestor dir (or the file itself) that is a JeKa base.
 */
export function baseDirOf(file: string, stopAt?: string): string | undefined {
    let dir = isDir(file) ? path.resolve(file) : path.dirname(path.resolve(file));
    // Files in jeka-src belong to the base holding jeka-src
    while (true) {
        if (path.basename(dir) !== JEKA_SRC_DIR && isJekaBase(dir)) {
            return dir;
        }
        const parent = path.dirname(dir);
        if (parent === dir || (stopAt && samePath(dir, stopAt))) {
            return undefined;
        }
        dir = parent;
    }
}

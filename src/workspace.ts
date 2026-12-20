/*
 * Model of the JeKa bases of the workspace: base dirs, properties, KBeans. Values are cached and invalidated
 * when JeKa files change.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { BaseLocation, baseDirOf, childBaseDirs, findBaseDirs, locate, looksLikeProject, samePath } from './core/bases';
import {
    findKBeanClass, InitKBeans, KBeanDoc, KBeanInfo, kbeanName, kbeanNameOrFormerNameMatches, parseDocMd, parseSource,
    readCachedKBeanClasses, readInitKBeans, selectKBeans,
} from './core/kbeans';
import { BASE_KBEAN, isJeka012, JEKASRC_KBEAN, jekaNames, JekaNames } from './core/jekaVersions';
import { JEKA_SRC_DIR, JEKA_WORK_DIR, PROJECT_DEPS_FILE } from './core/locations';
import {
    JekaProperties, kbeansDeclaredInProperties, LOCAL_PROPERTIES_FILE, PROPERTIES_FILE, readBaseProperties,
} from './core/properties';
import type { JekaRunner } from './runner';

export const PROJECT_KBEAN = 'dev.jeka.core.tool.builtins.project.ProjectKBean';
/** The KBean building jeka-src: 'jekasrc' since JeKa 0.12, 'base' before. */
export const JEKASRC_KBEANS = [JEKASRC_KBEAN, BASE_KBEAN];

/** KBeans displayed last, as in the IntelliJ plugin. */
export const UNPRIORITIZED = ['nexus', 'maven', 'intellij', 'eclipse', 'git', 'scaffold', 'setup', 'app'];

export type ModuleKind = 'project' | 'base';

const SOURCE_DIRS = [JEKA_SRC_DIR, 'src/main/java', 'src/main/kotlin', 'src'];
const MAX_SOURCE_FILES = 3000;

export class JekaWorkspace implements vscode.Disposable {

    private baseDirsCache: string[] | undefined;
    private readonly propsCache = new Map<string, JekaProperties>();
    private readonly localKBeansCache = new Map<string, KBeanInfo[]>();
    private readonly docCache = new Map<string, KBeanDoc>();
    private readonly docRequests = new Map<string, Promise<KBeanDoc | undefined>>();
    private readonly docQueue: (() => Promise<void>)[] = [];
    private docQueueRunning = false;
    private persistedDocs: Record<string, KBeanDoc> = {};

    private readonly changeEmitter = new vscode.EventEmitter<void>();
    /** Fired when the model may have changed. */
    readonly onDidChange = this.changeEmitter.event;

    private readonly disposables: vscode.Disposable[] = [];
    private changeTimer: NodeJS.Timeout | undefined;
    private runner: JekaRunner | undefined;

    constructor(private readonly context: vscode.ExtensionContext) {
        this.loadPersistedDocs();
        const watchers = [
            '**/jeka.properties',
            `**/${LOCAL_PROPERTIES_FILE}`,
            '**/jeka.project.deps',
            `**/${JEKA_SRC_DIR}/**`,
            `**/${JEKA_WORK_DIR}/*.txt`,
        ].map(glob => vscode.workspace.createFileSystemWatcher(glob));
        for (const watcher of watchers) {
            this.disposables.push(watcher,
                watcher.onDidCreate(uri => this.fileChanged(uri, true)),
                watcher.onDidDelete(uri => this.fileChanged(uri, true)),
                watcher.onDidChange(uri => this.fileChanged(uri, false)));
        }
        this.disposables.push(
            vscode.workspace.onDidChangeWorkspaceFolders(() => this.invalidateAll()),
            vscode.workspace.onDidChangeTextDocument(event => {
                if (path.basename(event.document.uri.fsPath) === PROPERTIES_FILE) {
                    this.propsCache.clear();
                }
            }),
        );
    }

    setRunner(runner: JekaRunner) {
        this.runner = runner;
    }

    dispose() {
        this.disposables.forEach(d => d.dispose());
        this.changeEmitter.dispose();
    }

    private fileChanged(uri: vscode.Uri, structural: boolean) {
        const file = uri.fsPath;
        if (structural) {
            this.baseDirsCache = undefined;
        }
        if (path.basename(file) === PROPERTIES_FILE) {
            this.propsCache.clear();
            this.baseDirsCache = undefined;
        }
        if (path.basename(file) === LOCAL_PROPERTIES_FILE) {
            this.propsCache.clear();
        }
        for (const baseDir of [...this.localKBeansCache.keys()]) {
            if (file.startsWith(baseDir)) {
                this.localKBeansCache.delete(baseDir);
            }
        }
        if (/\.jeka-work[\\/]jeka-kbean-classes\.txt$/.test(file)) {
            // KBean classpath changed: docs of classpath KBeans may differ
            const baseDir = path.dirname(path.dirname(file));
            for (const key of [...this.docCache.keys()]) {
                if (key.startsWith(baseDir + '|')) {
                    this.docCache.delete(key);
                }
            }
        }
        this.fireChange();
    }

    private fireChange() {
        if (this.changeTimer) {
            clearTimeout(this.changeTimer);
        }
        this.changeTimer = setTimeout(() => this.changeEmitter.fire(), 400);
    }

    invalidateAll() {
        this.baseDirsCache = undefined;
        this.propsCache.clear();
        this.localKBeansCache.clear();
        this.fireChange();
    }

    /** Invalidates what a sync may change: KBean caches and docs of the base. */
    invalidateBase(baseDir: string) {
        this.localKBeansCache.delete(baseDir);
        this.propsCache.clear();
        for (const key of [...this.docCache.keys()]) {
            if (key.startsWith(baseDir + '|')) {
                this.docCache.delete(key);
            }
        }
        this.fireChange();
    }

    // --------------------------------------------------------------------------------------------------------
    // Bases
    // --------------------------------------------------------------------------------------------------------

    baseDirs(): string[] {
        if (!this.baseDirsCache) {
            const result: string[] = [];
            for (const folder of vscode.workspace.workspaceFolders ?? []) {
                for (const dir of findBaseDirs(folder.uri.fsPath)) {
                    if (!result.some(existing => samePath(existing, dir))) {
                        result.push(dir);
                    }
                }
                // Declared child bases may lie deeper than the scan depth
                for (const dir of [...result]) {
                    for (const child of childBaseDirs(dir, this.properties(dir))) {
                        if (!result.some(existing => samePath(existing, child))) {
                            result.push(child);
                        }
                    }
                }
            }
            this.baseDirsCache = result;
            void vscode.commands.executeCommand('setContext', 'jeka.active', result.length > 0);
        }
        return this.baseDirsCache;
    }

    /** Bases that are not declared children of another base. */
    rootBaseDirs(): string[] {
        const all = this.baseDirs();
        const children = new Set(all.flatMap(dir => this.childBases(dir)).map(dir => path.resolve(dir)));
        return all.filter(dir => !children.has(path.resolve(dir)));
    }

    childBases(baseDir: string): string[] {
        return childBaseDirs(baseDir, this.properties(baseDir));
    }

    location(baseDir: string): BaseLocation {
        return locate(baseDir, this.baseDirs());
    }

    /** The base containing the file, if any. */
    baseDirOf(file: string): string | undefined {
        const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file));
        const dir = baseDirOf(file, folder?.uri.fsPath);
        if (dir) {
            return dir;
        }
        // Fallback on known bases (e.g. files of a base having only jeka-src)
        return this.baseDirs()
            .filter(base => file.startsWith(base + path.sep))
            .sort((a, b) => b.length - a.length)[0];
    }

    workspaceFolderOf(dir: string): vscode.WorkspaceFolder | undefined {
        return vscode.workspace.getWorkspaceFolder(vscode.Uri.file(dir)) ?? vscode.workspace.workspaceFolders?.[0];
    }

    // --------------------------------------------------------------------------------------------------------
    // Properties
    // --------------------------------------------------------------------------------------------------------

    properties(baseDir: string): JekaProperties {
        let result = this.propsCache.get(baseDir);
        if (!result) {
            const openDocs = new Map<string, string>();
            for (const doc of vscode.workspace.textDocuments) {
                if (doc.isDirty && path.basename(doc.uri.fsPath) === PROPERTIES_FILE) {
                    openDocs.set(path.resolve(doc.uri.fsPath), doc.getText());
                }
            }
            try {
                result = readBaseProperties(baseDir, { contentOf: file => openDocs.get(path.resolve(file)) });
            } catch {
                result = new JekaProperties(new Map());
            }
            this.propsCache.set(baseDir, result);
        }
        return result;
    }

    // --------------------------------------------------------------------------------------------------------
    // KBeans
    // --------------------------------------------------------------------------------------------------------

    initKBeans(baseDir: string): InitKBeans {
        return readInitKBeans(baseDir);
    }

    cachedKBeanClasses(baseDir: string): string[] {
        return readCachedKBeanClasses(baseDir);
    }

    /** Command-line names for the JeKa version of the base ('jekasrc:' or 'base:'...). */
    jekaNames(baseDir: string): JekaNames {
        return jekaNames(isJeka012(this.properties(baseDir).get('jeka.version'), this.cachedKBeanClasses(baseDir)));
    }

    moduleKind(baseDir: string): ModuleKind | undefined {
        const init = this.initKBeans(baseDir);
        const declared = kbeansDeclaredInProperties(this.properties(baseDir));
        const defaultBean = this.properties(baseDir).get('jeka.kbean.default');
        const uses = (className: string) => init.defaultClassName === className
            || init.involvedClassNames.includes(className)
            || declared.some(name => kbeanNameOrFormerNameMatches(className, name))
            || kbeanNameOrFormerNameMatches(className, defaultBean);
        if (uses(PROJECT_KBEAN)) {
            return 'project';
        }
        if (JEKASRC_KBEANS.some(uses)) {
            return 'base';
        }
        if (fs.existsSync(path.join(baseDir, PROJECT_DEPS_FILE)) || looksLikeProject(baseDir)) {
            return 'project';
        }
        if (fs.existsSync(path.join(baseDir, JEKA_SRC_DIR))) {
            return 'base';
        }
        return undefined;
    }

    /** KBeans whose source lies in the base. */
    localKBeans(baseDir: string): KBeanInfo[] {
        let result = this.localKBeansCache.get(baseDir);
        if (!result) {
            const classes = this.sourceFiles(baseDir).flatMap(file => {
                try {
                    const text = fs.readFileSync(file, 'utf8');
                    return text.includes('KBean') ? parseSource(text, file) : [];
                } catch {
                    return [];
                }
            });
            result = selectKBeans(classes, this.cachedKBeanClasses(baseDir));
            this.localKBeansCache.set(baseDir, result);
        }
        return result;
    }

    private sourceFiles(baseDir: string): string[] {
        const result: string[] = [];
        const seen = new Set<string>();
        const visit = (dir: string) => {
            if (result.length >= MAX_SOURCE_FILES || seen.has(dir)) {
                return;
            }
            seen.add(dir);
            let entries: fs.Dirent[];
            try {
                entries = fs.readdirSync(dir, { withFileTypes: true });
            } catch {
                return;
            }
            for (const entry of entries) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    if (!entry.name.startsWith('.') && entry.name !== 'test' && entry.name !== 'resources') {
                        visit(full);
                    }
                } else if (entry.name.endsWith('.java') || entry.name.endsWith('.kt')) {
                    result.push(full);
                }
            }
        };
        for (const dir of SOURCE_DIRS) {
            const full = path.join(baseDir, dir);
            if (fs.existsSync(full)) {
                visit(full);
            }
        }
        return result;
    }

    /**
     * Returns the KBean matching the name, among the local ones, then the cached classpath ones. Former names of
     * renamed KBeans ('base' for 'jekasrc') are matched last, as JeKa does.
     */
    findKBean(baseDir: string, name: string): { className: string; local?: KBeanInfo } | undefined {
        const candidates: { className: string; local?: KBeanInfo }[] = [
            ...this.localKBeans(baseDir).map(local => ({ className: local.className, local })),
            ...this.cachedKBeanClasses(baseDir).map(className => ({ className })),
        ];
        return findKBeanClass(candidates, name, candidate => candidate.className);
    }

    /** All known KBean class names of the base: local ones, then cached classpath ones. */
    allKBeanClassNames(baseDir: string): string[] {
        const names = this.localKBeans(baseDir).map(bean => bean.className);
        for (const cls of this.cachedKBeanClasses(baseDir)) {
            if (!names.includes(cls)) {
                names.push(cls);
            }
        }
        return names;
    }

    /** KBean info, read from source for local KBeans, else from the cached documentation. */
    cachedKBeanInfo(baseDir: string, className: string): KBeanInfo | undefined {
        const local = this.localKBeans(baseDir).find(bean => bean.className === className);
        if (local) {
            return local;
        }
        const doc = this.docCache.get(this.docKey(baseDir, className)) ?? this.persistedDoc(baseDir, className);
        return doc ? this.toInfo(className, doc) : undefined;
    }

    /** KBean info, computing the documentation of classpath KBeans with JeKa if needed. */
    async kbeanInfo(baseDir: string, className: string): Promise<KBeanInfo | undefined> {
        const cached = this.cachedKBeanInfo(baseDir, className);
        if (cached) {
            return cached;
        }
        const doc = await this.fetchDoc(baseDir, className);
        return doc ? this.toInfo(className, doc) : undefined;
    }

    private toInfo(className: string, doc: KBeanDoc): KBeanInfo {
        return { className, name: kbeanName(className), doc: doc.doc, methods: doc.methods, fields: doc.fields, local: false };
    }

    private docKey(baseDir: string, className: string): string {
        return `${baseDir}|${className}`;
    }

    // Docs of classpath KBeans are persisted, keyed by class name and KBean classpath, as computing them
    // requires running JeKa.
    private persistKey(baseDir: string, className: string): string | undefined {
        const file = path.join(baseDir, JEKA_WORK_DIR, 'jeka-kbean-classpath.txt');
        let content: string;
        try {
            content = fs.readFileSync(file, 'utf8');
        } catch {
            return undefined;
        }
        const hash = crypto.createHash('sha1').update(content).digest('hex').substring(0, 16);
        return `${className}|${hash}`;
    }

    private persistedDoc(baseDir: string, className: string): KBeanDoc | undefined {
        const key = this.persistKey(baseDir, className);
        return key ? this.persistedDocs[key] : undefined;
    }

    private docsFile(): string {
        return path.join(this.context.globalStorageUri.fsPath, 'kbean-docs.json');
    }

    private loadPersistedDocs() {
        try {
            this.persistedDocs = JSON.parse(fs.readFileSync(this.docsFile(), 'utf8'));
        } catch {
            this.persistedDocs = {};
        }
    }

    private savePersistedDocs() {
        try {
            fs.mkdirSync(path.dirname(this.docsFile()), { recursive: true });
            const keys = Object.keys(this.persistedDocs);
            if (keys.length > 500) {
                keys.slice(0, keys.length - 500).forEach(key => delete this.persistedDocs[key]);
            }
            fs.writeFileSync(this.docsFile(), JSON.stringify(this.persistedDocs));
        } catch {
            // not critical
        }
    }

    /**
     * Computes the documentation of a KBean by running 'jeka <className>: --doc-md' in the base.
     * Runs are queued, one at a time, since each one starts a JVM.
     */
    fetchDoc(baseDir: string, className: string): Promise<KBeanDoc | undefined> {
        const key = this.docKey(baseDir, className);
        const cached = this.docCache.get(key) ?? this.persistedDoc(baseDir, className);
        if (cached) {
            return Promise.resolve(cached);
        }
        let request = this.docRequests.get(key);
        if (!request) {
            request = new Promise<KBeanDoc | undefined>(resolve => {
                this.docQueue.push(async () => {
                    let doc: KBeanDoc | undefined;
                    try {
                        doc = await this.computeDoc(baseDir, className);
                    } catch {
                        doc = undefined;
                    }
                    if (doc) {
                        this.docCache.set(key, doc);
                        const persistKey = this.persistKey(baseDir, className);
                        if (persistKey) {
                            this.persistedDocs[persistKey] = doc;
                            this.savePersistedDocs();
                        }
                    }
                    this.docRequests.delete(key);
                    resolve(doc);
                });
                void this.processDocQueue();
            });
            this.docRequests.set(key, request);
        }
        return request;
    }

    private async processDocQueue() {
        if (this.docQueueRunning) {
            return;
        }
        this.docQueueRunning = true;
        try {
            while (this.docQueue.length > 0) {
                await this.docQueue.shift()!();
            }
        } finally {
            this.docQueueRunning = false;
        }
        this.changeEmitter.fire();
    }

    private async computeDoc(baseDir: string, className: string): Promise<KBeanDoc | undefined> {
        if (!this.runner) {
            return undefined;
        }
        const result = await this.runner.runCaptured(baseDir, [`${className}:`, '--doc-md'], { silent: true, noExtraOptions: true });
        if (!result || result.exitCode !== 0) {
            return undefined;
        }
        const doc = parseDocMd(result.stdout);
        return doc.methods.length || doc.fields.length || doc.doc ? doc : undefined;
    }

    /** Fetches, in background, the docs of the KBeans that the base uses. */
    prefetchDocs(baseDir: string) {
        const init = this.initKBeans(baseDir);
        const declared = kbeansDeclaredInProperties(this.properties(baseDir));
        const local = new Set(this.localKBeans(baseDir).map(bean => bean.className));
        for (const className of this.cachedKBeanClasses(baseDir)) {
            if (local.has(className)) {
                continue;
            }
            if (className === init.defaultClassName || init.involvedClassNames.includes(className)
                || declared.some(name => kbeanNameOrFormerNameMatches(className, name))) {
                void this.fetchDoc(baseDir, className);
            }
        }
    }
}

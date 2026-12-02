/*
 * Queries Maven repositories for dependency coordinates and versions, to complete them.
 */

import { JekaProperties } from './properties';

export const MAVEN_CENTRAL = 'https://repo.maven.apache.org/maven2';

export interface Repo {
    url: string;
    username?: string;
    password?: string;
}

/** Download repositories configured with 'jeka.repos.download', Maven Central by default. */
export function downloadRepos(props: JekaProperties | undefined): Repo[] {
    const value = props?.get('jeka.repos.download');
    if (!value || value.trim() === '') {
        return [{ url: MAVEN_CENTRAL }];
    }
    const result: Repo[] = [];
    for (const item of value.split(',').map(s => s.trim()).filter(s => s !== '')) {
        if (/^https?:\/\//.test(item)) {
            result.push({
                url: item.replace(/\/$/, ''),
                username: props?.get('jeka.repos.download.username'),
                password: props?.get('jeka.repos.download.password'),
            });
        } else if (/^(central|mavenCentral)$/i.test(item)) {
            result.push({ url: MAVEN_CENTRAL });
        } else {
            const named = props?.get(`jeka.repos.${item}`);
            if (named && /^https?:\/\//.test(named.trim())) {
                result.push({
                    url: named.trim().replace(/\/$/, ''),
                    username: props?.get(`jeka.repos.${item}.username`),
                    password: props?.get(`jeka.repos.${item}.password`),
                });
            }
        }
    }
    return result.length ? result : [{ url: MAVEN_CENTRAL }];
}

/** Compares versions such as '1.2.10', '1.2.9-RC1', '33.3.1-jre'. Snapshots and qualifiers rank lower. */
export function compareVersions(a: string, b: string): number {
    const tokenize = (v: string) => v.split(/[.\-_+]/).map(t => (/^\d+$/.test(t) ? parseInt(t, 10) : t.toLowerCase()));
    const ta = tokenize(a);
    const tb = tokenize(b);
    const n = Math.max(ta.length, tb.length);
    for (let i = 0; i < n; i++) {
        const x = ta[i];
        const y = tb[i];
        if (x === undefined) {
            return typeof y === 'number' ? -1 : 1;  // 1.0 < 1.0.1, but 1.0 > 1.0-RC1
        }
        if (y === undefined) {
            return typeof x === 'number' ? 1 : -1;
        }
        if (typeof x === 'number' && typeof y === 'number') {
            if (x !== y) {
                return x - y;
            }
        } else if (typeof x === 'number') {
            return 1;
        } else if (typeof y === 'number') {
            return -1;
        } else if (x !== y) {
            return qualifierRank(x) - qualifierRank(y) || (x < y ? -1 : 1);
        }
    }
    return 0;
}

function qualifierRank(q: string): number {
    if (q === 'snapshot') { return 0; }
    if (/^(alpha|a)\d*$/.test(q)) { return 1; }
    if (/^(beta|b)\d*$/.test(q)) { return 2; }
    if (/^(milestone|m)\d*$/.test(q)) { return 3; }
    if (/^(rc|cr)\d*$/.test(q)) { return 4; }
    if (/^(final|ga|release|jre)$/.test(q)) { return 6; }
    return 5;
}

export type Fetcher = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) =>
    Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

const defaultFetcher: Fetcher = (url, init) => fetch(url, init);

function authHeaders(repo: Repo): Record<string, string> {
    if (repo.username && repo.password) {
        return { Authorization: 'Basic ' + Buffer.from(`${repo.username}:${repo.password}`).toString('base64') };
    }
    return {};
}

/** The response text, 'not-found' for a 404, undefined if the server could not answer. */
async function fetchResult(url: string, fetcher: Fetcher, headers: Record<string, string> = {}, timeoutMs = 8000):
    Promise<string | 'not-found' | undefined> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetcher(url, { headers, signal: controller.signal });
        if (response.status === 404) {
            return 'not-found';
        }
        return response.ok ? await response.text() : undefined;
    } catch {
        return undefined;
    } finally {
        clearTimeout(timer);
    }
}

async function fetchText(url: string, fetcher: Fetcher, headers: Record<string, string> = {}, timeoutMs = 8000):
    Promise<string | undefined> {
    const result = await fetchResult(url, fetcher, headers, timeoutMs);
    return result === 'not-found' ? undefined : result;
}

/**
 * Versions of 'group:artifact', from the maven-metadata.xml of the repos, newest first. Empty if every repo
 * answered that the module does not exist, undefined if some repo could not answer.
 */
export async function moduleVersions(moduleId: string, repos: Repo[], fetcher: Fetcher = defaultFetcher):
    Promise<string[] | undefined> {
    const [group, artifact] = moduleId.split(':');
    if (!group || !artifact) {
        return [];
    }
    const versions = new Set<string>();
    let unanswered = false;
    for (const repo of repos) {
        const url = `${repo.url}/${group.replace(/\./g, '/')}/${artifact}/maven-metadata.xml`;
        const xml = await fetchResult(url, fetcher, authHeaders(repo));
        if (xml === undefined) {
            unanswered = true;
            continue;
        }
        if (xml === 'not-found') {
            continue;
        }
        for (const m of xml.matchAll(/<version>\s*([^<\s]+)\s*<\/version>/g)) {
            versions.add(m[1]);
        }
        if (versions.size > 0) {
            break;
        }
    }
    if (versions.size === 0 && unanswered) {
        return undefined;
    }
    return [...versions].sort((a, b) => compareVersions(b, a));
}

/** Versions of 'group:artifact', from the maven-metadata.xml of the repos, newest first. */
export async function findVersions(moduleId: string, repos: Repo[], fetcher: Fetcher = defaultFetcher): Promise<string[]> {
    return (await moduleVersions(moduleId, repos, fetcher)) ?? [];
}

// The search API of Maven Central caps rows at 200 (more silently gives 20), and hangs on wildcard queries
// ('a:spring-boot-*'): artifacts of a group are fetched with a plain group query, and filtered locally.
const SEARCH_ROWS = 200;
const MAX_GROUP_PAGES = 3;

interface SearchPage {
    modules: string[];
    numFound: number;
}

// The search API answers in well under a second, but sometimes hangs on a request that succeeds when sent again
const SEARCH_TIMEOUT_MS = 5000;
const SEARCH_ATTEMPTS = 2;

async function searchPage(query: string, start: number, searchUrl: string, fetcher: Fetcher): Promise<SearchPage | undefined> {
    const url = `${searchUrl}?q=${encodeURIComponent(query)}&rows=${SEARCH_ROWS}&start=${start}&wt=json`;
    let json: string | undefined;
    for (let attempt = 0; attempt < SEARCH_ATTEMPTS && json === undefined; attempt++) {
        json = await fetchText(url, fetcher, {}, SEARCH_TIMEOUT_MS);
    }
    if (!json) {
        return undefined;
    }
    try {
        const response = JSON.parse(json)?.response;
        const docs = (response?.docs ?? []) as { g: string; a: string }[];
        return { modules: docs.map(doc => `${doc.g}:${doc.a}`), numFound: Number(response?.numFound ?? docs.length) };
    } catch {
        return undefined;
    }
}

/**
 * All 'group:artifact' modules of the group in Maven Central, sorted. Undefined if the search failed, so that
 * callers don't cache a failure.
 */
export async function findGroupModules(group: string, searchUrl: string, fetcher: Fetcher = defaultFetcher):
    Promise<string[] | undefined> {
    const modules = new Set<string>();
    for (let page = 0; page < MAX_GROUP_PAGES; page++) {
        const result = await searchPage(`g:"${group}"`, page * SEARCH_ROWS, searchUrl, fetcher);
        if (!result) {
            if (page === 0) {
                return undefined;
            }
            break;  // further pages are a bonus: keep what was found
        }
        result.modules.forEach(m => modules.add(m));
        if (result.modules.length < SEARCH_ROWS || modules.size >= result.numFound) {
            break;
        }
    }
    return [...modules].sort();
}

/**
 * Searches 'group:artifact' coordinates matching the text in Maven Central, with its search API.
 * The text is either 'group:artifactPrefix' (the group's modules filtered by prefix), a group or group prefix
 * (containing dots), or free text.
 */
export async function searchModules(text: string, searchUrl: string, fetcher: Fetcher = defaultFetcher,
    groupModules: (group: string) => Promise<string[] | undefined> = group => findGroupModules(group, searchUrl, fetcher)):
    Promise<string[]> {
    if (text.includes(':')) {
        const [group, artifact] = text.split(':');
        return ((await groupModules(group)) ?? []).filter(m => m.startsWith(`${group}:${artifact}`));
    }
    if (text.includes('.')) {
        // A complete group answers fast; a group prefix needs a wildcard query, which may time out
        const exact = await groupModules(text);
        if (exact && exact.length > 0) {
            return exact;
        }
        const page = await searchPage(`g:${text}*`, 0, searchUrl, fetcher);
        return [...new Set(page?.modules ?? [])].sort();
    }
    const page = await searchPage(text, 0, searchUrl, fetcher);
    return [...new Set(page?.modules ?? [])].sort();
}

/** Groups suggested when nothing is typed yet. */
export const POPULAR_GROUPS = [
    'com.google.guava:guava',
    'org.junit.jupiter:junit-jupiter',
    'org.junit:junit-bom',
    'org.junit.platform:junit-platform-launcher',
    'org.assertj:assertj-core',
    'org.mockito:mockito-core',
    'org.projectlombok:lombok',
    'org.slf4j:slf4j-api',
    'ch.qos.logback:logback-classic',
    'com.fasterxml.jackson.core:jackson-databind',
    'org.apache.commons:commons-lang3',
    'commons-io:commons-io',
    'org.springframework.boot:spring-boot-starter-web',
    'org.springframework.boot:spring-boot-starter-test',
    'dev.jeka:jeka-core',
    'dev.jeka:springboot-plugin',
    'dev.jeka:jacoco-plugin',
    'dev.jeka:sonarqube-plugin',
    'dev.jeka:nodejs-plugin',
    'dev.jeka:kotlin-plugin',
    'dev.jeka:protobuf-plugin',
];

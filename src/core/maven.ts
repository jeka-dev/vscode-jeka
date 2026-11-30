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

async function fetchText(url: string, fetcher: Fetcher, headers: Record<string, string> = {}, timeoutMs = 8000):
    Promise<string | undefined> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetcher(url, { headers, signal: controller.signal });
        return response.ok ? await response.text() : undefined;
    } catch {
        return undefined;
    } finally {
        clearTimeout(timer);
    }
}

/** Versions of 'group:artifact', from the maven-metadata.xml of the repos, newest first. */
export async function findVersions(moduleId: string, repos: Repo[], fetcher: Fetcher = defaultFetcher): Promise<string[]> {
    const [group, artifact] = moduleId.split(':');
    if (!group || !artifact) {
        return [];
    }
    const versions = new Set<string>();
    for (const repo of repos) {
        const url = `${repo.url}/${group.replace(/\./g, '/')}/${artifact}/maven-metadata.xml`;
        const xml = await fetchText(url, fetcher, authHeaders(repo));
        if (!xml) {
            continue;
        }
        for (const m of xml.matchAll(/<version>\s*([^<\s]+)\s*<\/version>/g)) {
            versions.add(m[1]);
        }
        if (versions.size > 0) {
            break;
        }
    }
    return [...versions].sort((a, b) => compareVersions(b, a));
}

/**
 * Searches 'group:artifact' coordinates matching the text in Maven Central, with its search API.
 * The text is either free text, or 'group:artifactPrefix'.
 */
export async function searchModules(text: string, searchUrl: string, fetcher: Fetcher = defaultFetcher):
    Promise<string[]> {
    let query: string;
    if (text.includes(':')) {
        const [group, artifact] = text.split(':');
        query = `g:"${group}"` + (artifact ? ` AND a:${artifact}*` : '');
    } else {
        query = text.includes('.') ? `g:${text}*` : text;
    }
    const url = `${searchUrl}?q=${encodeURIComponent(query)}&rows=80&wt=json`;
    const json = await fetchText(url, fetcher);
    if (!json) {
        return [];
    }
    try {
        const docs = JSON.parse(json)?.response?.docs as { g: string; a: string }[] | undefined;
        const result = (docs ?? []).map(doc => `${doc.g}:${doc.a}`);
        return [...new Set(result)].sort();
    } catch {
        return [];
    }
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

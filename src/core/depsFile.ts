/*
 * Parsing of the coordinates of 'jeka.project.deps' (mirrors JkDependenciesTxt and JkCoordinate#of).
 */

export interface DepsCoordinate {
    line: number;
    /** 'group:artifact'. */
    moduleId: string;
    moduleStart: number;
    moduleEnd: number;
    /** Undefined when unspecified (managed by a BOM or the [version] section). */
    version?: string;
    versionStart: number;
    versionEnd: number;
    /** '!' or '!!' lines, which exclude a module. */
    exclusion: boolean;
}

/**
 * Coordinates of the file, with the positions of their module and version. Lines that are not plain coordinates
 * (files, '${}' interpolations, wildcards) are skipped.
 */
export function parseDepsCoordinates(text: string): DepsCoordinate[] {
    const result: DepsCoordinate[] = [];
    text.split(/\r?\n/).forEach((lineText, line) => {
        const content = lineText.includes('#') ? lineText.substring(0, lineText.indexOf('#')) : lineText;
        const m = /^(\s*(!{0,2})\s*)(\S+)\s*$/.exec(content);
        if (!m || m[3].startsWith('[') || m[3].startsWith('-')) {
            return;
        }
        let coordinate = m[3];
        const start = m[1].length;
        if (coordinate.endsWith('@pom')) {
            coordinate = coordinate.substring(0, coordinate.length - '@pom'.length);
        }
        // Not a coordinate: a file (JkDependency#isCoordinate), or a value computed by JeKa
        if (!coordinate.includes(':') || /^[a-zA-Z]:[\\/]/.test(coordinate) || /[\\/*$]/.test(coordinate)) {
            return;
        }
        const parts = coordinate.split(':');
        const [group, artifact] = parts;
        if (!group || !artifact || parts.length > 5) {
            return;
        }
        const version = parts.length >= 3 ? parts[parts.length - 1] : '';
        const versionStart = start + coordinate.length - version.length;
        result.push({
            line,
            moduleId: `${group}:${artifact}`,
            moduleStart: start,
            moduleEnd: start + group.length + 1 + artifact.length,
            version: version === '' ? undefined : version,
            versionStart,
            versionEnd: versionStart + version.length,
            exclusion: m[2] !== '',
        });
    });
    return result;
}

/** Whether the version is a plain version, as opposed to a range, dynamic version or snapshot. */
export function isPlainVersion(version: string): boolean {
    return /^[\w.\-]+$/.test(version) && !/SNAPSHOT$/i.test(version) && !/^latest\./i.test(version);
}

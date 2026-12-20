/*
 * Names that depend on the JeKa version of a base. JeKa 0.12.0 renamed:
 * - the 'base' KBean to 'jekasrc' (BaseKBean -> JekasrcKBean, in builtins.jekasrc),
 * - the 'nodeJs' KBean to 'nodejs' (NodeJsKBean -> NodejsKBean),
 * - the '--duration' option to '--log-duration'.
 * The former names still work in 0.12, with a warning (@JkFormerNames), so they are used when the version is unknown.
 */

export const JEKASRC_KBEAN = 'dev.jeka.core.tool.builtins.jekasrc.JekasrcKBean';
/** The class of the 'base' KBean, before JeKa 0.12. */
export const BASE_KBEAN = 'dev.jeka.core.tool.builtins.base.BaseKBean';

/**
 * Former names of the KBeans renamed in JeKa 0.12, by simple class name (the nodejs plugin's package did not change),
 * as declared by their @JkFormerNames annotation.
 */
const FORMER_NAMES: Record<string, string[]> = {
    JekasrcKBean: ['base'],
    NodejsKBean: ['nodeJs'],
};

/** Former names of the KBean class, as @JkFormerNames declares them. */
export function kbeanFormerNames(className: string): string[] {
    return FORMER_NAMES[className.substring(className.lastIndexOf('.') + 1)] ?? [];
}

/** The 'major.minor.patch' numbers of the version, or undefined if it is not such a version ('.', blank...). */
export function parseJekaVersion(version: string | undefined): [number, number, number] | undefined {
    const m = /^\s*(\d+)\.(\d+)\.(\d+)/.exec(version ?? '');
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

/** Whether the version is at least the minimum, undefined if the version can't be parsed. */
export function isJekaVersionAtLeast(version: string | undefined, min: string): boolean | undefined {
    const parsed = parseJekaVersion(version);
    const minParsed = parseJekaVersion(min)!;
    if (!parsed) {
        return undefined;
    }
    for (let i = 0; i < 3; i++) {
        if (parsed[i] !== minParsed[i]) {
            return parsed[i] > minParsed[i];
        }
    }
    return true;
}

/**
 * Whether the base runs JeKa 0.12+: from its 'jeka.version' property, else from the KBean classes cached by its last
 * run (.jeka-work/jeka-kbean-classes.txt lists the standard KBeans). False when unknown, as the former names work
 * with every version.
 */
export function isJeka012(jekaVersion: string | undefined, cachedKBeanClasses: string[] = []): boolean {
    const atLeast = isJekaVersionAtLeast(jekaVersion, '0.12.0');
    if (atLeast !== undefined) {
        return atLeast;
    }
    return cachedKBeanClasses.includes(JEKASRC_KBEAN);
}

/** Command-line names to use for a base, according to its JeKa version. */
export interface JekaNames {
    /** KBean building jeka-src: 'jekasrc', or 'base' before 0.12. */
    jekasrcKBean: string;
    /** Option logging the duration of the run: '--log-duration', or '--duration' before 0.12. */
    logDuration: string;
}

export function jekaNames(jeka012: boolean): JekaNames {
    return jeka012
        ? { jekasrcKBean: 'jekasrc', logDuration: '--log-duration' }
        : { jekasrcKBean: 'base', logDuration: '--duration' };
}

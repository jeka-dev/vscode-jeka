/*
 * Scaffold templates, as the built-in ones of the IntelliJ plugin.
 */

import { parseCommandLine } from './cli';

export const JEKA_VERSION_TOKEN = '${jeka.version}';
export const PROJECT_LAYOUT_TOKEN = '${projectLayoutOptions}';
/** Name of the KBean building jeka-src: 'jekasrc' since JeKa 0.12, 'base' before. */
export const JEKASRC_KBEAN_TOKEN = '${jekasrc}';
const SIMPLE_LAYOUT_OPTIONS = 'layout.style=SIMPLE layout.mixSourcesAndResources=true';

export interface ScaffoldTemplate {
    name: string;
    args: string;
    description: string;
}

export const BUILTIN_TEMPLATES: ScaffoldTemplate[] = [
    {
        name: 'Java project',
        args: `project: scaffold scaffold.jekaVersion=${JEKA_VERSION_TOKEN} ${PROJECT_LAYOUT_TOKEN}`,
        description: 'Java application or library, with a project structure.',
    },
    {
        name: 'Spring Boot project',
        args: `-cp=dev.jeka:springboot-plugin project: scaffold scaffold.jekaVersion=${JEKA_VERSION_TOKEN} ${PROJECT_LAYOUT_TOKEN} springboot:`,
        description: 'Spring Boot application, with a project structure.',
    },
    {
        name: 'Application in jeka-src',
        args: `${JEKASRC_KBEAN_TOKEN}: scaffold scaffold.kind=APP scaffold.jekaVersion=${JEKA_VERSION_TOKEN}`,
        description: 'Java application or library, with all its code in jeka-src.',
    },
    {
        name: 'Script',
        args: `${JEKASRC_KBEAN_TOKEN}: scaffold scaffold.jekaVersion=${JEKA_VERSION_TOKEN}`,
        description: 'Java methods to run from the command line.',
    },
    {
        name: 'Script for a Maven or Gradle project',
        args: `${JEKASRC_KBEAN_TOKEN}: scaffold scaffold.jekaVersion=${JEKA_VERSION_TOKEN} ` +
            'scaffold.extraJekaProps=,@intellij.splitModule=true,@intellij.manageRootSdk=false',
        description: 'Same as Script, for a project built with Maven or Gradle.',
    },
    {
        name: 'JeKa plugin',
        args: `${JEKASRC_KBEAN_TOKEN}: scaffold scaffold.kind=PLUGIN scaffold.jekaVersion=${JEKA_VERSION_TOKEN}`,
        description: 'JeKa extension: a plugin, a build template.',
    },
];

/**
 * Resolves the tokens of the template arguments. 'NO' asks JeKa not to write 'jeka.version'. The jeka-src KBean is
 * named after the JeKa version running the scaffold.
 */
export function resolveTemplateArgs(args: string, jekaVersion: string | undefined, simpleLayout: boolean,
                                    jekasrcKBean = 'base'): string[] {
    const resolved = args
        .split(JEKA_VERSION_TOKEN).join(jekaVersion && jekaVersion.trim() !== '' ? jekaVersion.trim() : 'NO')
        .split(PROJECT_LAYOUT_TOKEN).join(simpleLayout ? SIMPLE_LAYOUT_OPTIONS : '')
        .split(JEKASRC_KBEAN_TOKEN).join(jekasrcKBean);
    return parseCommandLine(resolved);
}

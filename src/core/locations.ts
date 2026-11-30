/*
 * Locations of JeKa files, mirroring dev.jeka.core.api.system.JkLocator.
 */

import * as os from 'os';
import * as path from 'path';

export const JEKA_SRC_DIR = 'jeka-src';
export const JEKA_WORK_DIR = '.jeka-work';
export const JEKA_OUTPUT_DIR = 'jeka-output';
export const PROJECT_DEPS_FILE = 'jeka.project.deps';
export const DEPENDENCIES_TXT_FILE = 'dependencies.txt';
export const KBEAN_CLASSES_CACHE_FILE = 'jeka-kbean-classes.txt';
export const KBEAN_INIT_STORE_FILE = 'kbeans-init.txt';

export function jekaUserHome(env: NodeJS.ProcessEnv = process.env): string {
    const value = env.JEKA_USER_HOME;
    return value && value.trim() !== '' ? value : path.join(os.homedir(), '.jeka');
}

export function jekaCacheDir(env: NodeJS.ProcessEnv = process.env): string {
    const value = env.JEKA_CACHE_DIR;
    return value && value.trim() !== '' ? value : path.join(jekaUserHome(env), 'cache');
}

export function globalPropertiesFile(env: NodeJS.ProcessEnv = process.env): string {
    return path.join(jekaUserHome(env), 'global.properties');
}

/** Directory where the extension, as the IntelliJ plugin, installs JeKa distributions. */
export function distributionsDir(env: NodeJS.ProcessEnv = process.env): string {
    return path.join(jekaCacheDir(env), 'distributions');
}

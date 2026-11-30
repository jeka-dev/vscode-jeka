/*
 * Installation of JeKa distributions, for users having no 'jeka' script: the distribution zip is downloaded
 * from Maven Central into JeKa's cache dir ('distributions/<version>'), as the IntelliJ plugin does.
 */

import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { distributionScript, distributionUrl, installedDistributions, IS_WINDOWS, LOWEST_DISTRIBUTION_VERSION } from './core/cli';
import { distributionsDir } from './core/locations';
import { compareVersions } from './core/maven';
import { CoordinateCompleter } from './completion';

function run(command: string, args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
        const proc = cp.spawn(command, args, { windowsHide: true });
        let stderr = '';
        proc.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
        proc.on('error', reject);
        proc.on('close', code => (code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}: ${stderr}`))));
    });
}

async function unzip(zipFile: string, targetDir: string) {
    fs.mkdirSync(targetDir, { recursive: true });
    if (IS_WINDOWS) {
        // tar (bsdtar) ships with Windows 10+, and handles zip files
        try {
            await run('tar', ['-xf', zipFile, '-C', targetDir]);
            return;
        } catch {
            await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
                `Expand-Archive -LiteralPath '${zipFile.replace(/'/g, '\'\'')}' -DestinationPath '${targetDir.replace(/'/g, '\'\'')}' -Force`]);
            return;
        }
    }
    await run('unzip', ['-q', '-o', zipFile, '-d', targetDir]);
}

export async function installDistribution(coordinates: CoordinateCompleter): Promise<string | undefined> {
    const installed = installedDistributions();
    const items = coordinates.versions('dev.jeka:jeka-core', undefined).then(versions => versions
        .filter(v => compareVersions(v, LOWEST_DISTRIBUTION_VERSION) >= 0 && !/SNAPSHOT/i.test(v))
        .map((v, i) => ({
            label: v,
            description: [i === 0 ? 'latest' : '', installed.includes(v) ? 'installed' : ''].filter(Boolean).join(', '),
        })));
    const picked = await vscode.window.showQuickPick(items, { title: 'JeKa distribution to install', placeHolder: 'Version' });
    if (!picked) {
        return undefined;
    }
    const version = picked.label;
    const targetDir = path.join(distributionsDir(), version);
    try {
        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: `Installing JeKa ${version}`,
        }, async () => {
            const response = await fetch(distributionUrl(version));
            if (!response.ok) {
                throw new Error(`Download failed: HTTP ${response.status}`);
            }
            const zipFile = path.join(os.tmpdir(), `jeka-core-${version}-distrib.zip`);
            fs.writeFileSync(zipFile, Buffer.from(await response.arrayBuffer()));
            fs.rmSync(targetDir, { recursive: true, force: true });
            try {
                await unzip(zipFile, targetDir);
            } finally {
                fs.rmSync(zipFile, { force: true });
            }
            if (!IS_WINDOWS) {
                for (const script of ['jeka', 'jeka-update']) {
                    const file = path.join(targetDir, 'bin', script);
                    if (fs.existsSync(file)) {
                        fs.chmodSync(file, 0o755);
                    }
                }
            }
            if (!fs.existsSync(distributionScript(version))) {
                throw new Error(`No ${path.basename(distributionScript(version))} found in the distribution`);
            }
        });
    } catch (e) {
        void vscode.window.showErrorMessage(`JeKa ${version} installation failed: ${e instanceof Error ? e.message : e}`);
        return undefined;
    }
    const config = vscode.workspace.getConfiguration('jeka');
    if (config.get<string>('distributionVersion')) {
        await config.update('distributionVersion', version, vscode.ConfigurationTarget.Global);
    }
    void vscode.window.showInformationMessage(`JeKa ${version} installed in ${targetDir}. ` +
        'It is used when no jeka script is found on PATH.');
    return version;
}

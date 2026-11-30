/*
 * Navigation to KBeans of the classpath (jeka-core, plugins), whose sources are not in the workspace. As the
 * IntelliJ plugin resolves them through the PSI of libraries, this goes through the Java extension, which knows
 * the jars of the synced classpath: a workspace symbol search finds the KBean class, then the document symbols of
 * its class file and type definitions of fields follow the field path ('@project.pack.mainClass').
 */

import * as vscode from 'vscode';
import { splitClassName } from './core/kbeans';

const JAVA_EXTENSION = 'redhat.java';

function toLocation(target: vscode.Location | vscode.LocationLink): vscode.Location {
    return 'targetUri' in target
        ? new vscode.Location(target.targetUri, target.targetSelectionRange ?? target.targetRange)
        : target;
}

// Symbol names of the Java extension may carry details, as 'name : Type'
function symbolNamed(symbol: vscode.DocumentSymbol | vscode.SymbolInformation, name: string): boolean {
    return symbol.name === name || symbol.name.startsWith(name + ' ') || symbol.name.startsWith(name + ':')
        || symbol.name.startsWith(name + '<');
}

async function findClass(className: string): Promise<vscode.Location | undefined> {
    const { pkg, simple } = splitClassName(className);
    const symbols = await vscode.commands.executeCommand<vscode.SymbolInformation[]>(
        'vscode.executeWorkspaceSymbolProvider', simple) ?? [];
    const classes = symbols.filter(s => symbolNamed(s, simple)
        && [vscode.SymbolKind.Class, vscode.SymbolKind.Interface, vscode.SymbolKind.Enum].includes(s.kind));
    const exact = classes.find(s => s.containerName === pkg || s.containerName?.startsWith(pkg + '.'));
    return (exact ?? (classes.length === 1 ? classes[0] : undefined))?.location;
}

/** The field named so, declared by the class whose declaration holds the location. */
async function fieldIn(location: vscode.Location, fieldName: string): Promise<vscode.DocumentSymbol | undefined> {
    const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>(
        'vscode.executeDocumentSymbolProvider', location.uri) ?? [];
    // The class whose declaration holds the location: the innermost one
    let owner: vscode.DocumentSymbol | undefined;
    const visit = (list: vscode.DocumentSymbol[]) => {
        for (const symbol of list) {
            if ('children' in symbol && symbol.range?.contains(location.range.start)) {
                if ([vscode.SymbolKind.Class, vscode.SymbolKind.Interface, vscode.SymbolKind.Enum].includes(symbol.kind)) {
                    owner = symbol;
                }
                visit(symbol.children);
            }
        }
    };
    visit(symbols);
    return owner?.children.find(child => symbolNamed(child, fieldName)
        && (child.kind === vscode.SymbolKind.Field || child.kind === vscode.SymbolKind.Constant));
}

/**
 * Location of a KBean class of the classpath, or of the field that the path ('pack.mainClass') sets. When a
 * segment of the path can't be followed (map keys, multi-value indexes, inherited fields), the location of the
 * last resolved element is returned. Undefined if the Java extension is not active or doesn't know the class.
 */
export async function locateInClasspath(className: string, fieldPath?: string): Promise<vscode.Location | undefined> {
    if (!vscode.extensions.getExtension(JAVA_EXTENSION)?.isActive) {
        return undefined;
    }
    let result: vscode.Location | undefined;
    try {
        result = await findClass(className);
        // A location within the class declaring the next field of the path
        let owner = result;
        for (const segment of fieldPath && owner ? fieldPath.split('.') : []) {
            const field = await fieldIn(owner!, segment);
            if (!field) {
                break;
            }
            result = new vscode.Location(owner!.uri, field.selectionRange);
            const types = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
                'vscode.executeTypeDefinitionProvider', result.uri, field.selectionRange.start) ?? [];
            if (types.length === 0) {
                break;
            }
            owner = toLocation(types[0]);
        }
    } catch {
        // Commands of the Java extension may fail while it is importing projects
    }
    return result;
}

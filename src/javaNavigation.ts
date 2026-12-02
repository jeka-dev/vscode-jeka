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

type MemberKind = 'field' | 'method';

const MEMBER_KINDS: Record<MemberKind, vscode.SymbolKind[]> = {
    field: [vscode.SymbolKind.Field, vscode.SymbolKind.Constant, vscode.SymbolKind.EnumMember],
    method: [vscode.SymbolKind.Method],
};

/** The member named so, declared by the class whose declaration holds the location. */
async function memberIn(location: vscode.Location, name: string, kind: MemberKind):
    Promise<vscode.DocumentSymbol | undefined> {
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
    // Methods are named with their parameters, as 'pack()'
    return owner?.children.find(child => MEMBER_KINDS[kind].includes(child.kind)
        && (symbolNamed(child, name) || child.name.startsWith(name + '(')));
}

/**
 * The member declared by the first class of the list (a class then its superclasses) declaring it, or the
 * location of the first class if none does.
 */
async function locateInHierarchy(classNames: string[], name: string, kind: MemberKind):
    Promise<{ location?: vscode.Location; member?: vscode.DocumentSymbol }> {
    let first: vscode.Location | undefined;
    for (const className of classNames) {
        const location = await findClass(className);
        if (!location) {
            continue;
        }
        first ??= location;
        const member = await memberIn(location, name, kind);
        if (member) {
            return { location: new vscode.Location(location.uri, member.selectionRange), member };
        }
    }
    return { location: first };
}

/**
 * Location of a KBean class of the classpath, or of the field that the path ('pack.mainClass') sets. The class
 * names are the KBean class then its superclasses, which may declare the first field of the path. When a
 * segment of the path can't be followed (map keys, multi-value indexes, inherited fields of field types), the
 * location of the last resolved element is returned. Undefined if the Java extension is not active or doesn't
 * know the class.
 */
export async function locateInClasspath(classNames: string | string[], fieldPath?: string):
    Promise<vscode.Location | undefined> {
    const classes = typeof classNames === 'string' ? [classNames] : classNames;
    if (!vscode.extensions.getExtension(JAVA_EXTENSION)?.isActive || classes.length === 0) {
        return undefined;
    }
    let result: vscode.Location | undefined;
    try {
        if (!fieldPath) {
            return await findClass(classes[0]);
        }
        const [first, ...rest] = fieldPath.split('.');
        const found = await locateInHierarchy(classes, first, 'field');
        result = found.location;
        let field = found.member;
        for (const segment of rest) {
            if (!field || !result) {
                break;
            }
            const types = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
                'vscode.executeTypeDefinitionProvider', result.uri, field.selectionRange.start) ?? [];
            if (types.length === 0) {
                break;
            }
            const owner = toLocation(types[0]);
            field = await memberIn(owner, segment, 'field');
            if (!field) {
                break;
            }
            result = new vscode.Location(owner.uri, field.selectionRange);
        }
    } catch {
        // Commands of the Java extension may fail while it is importing projects
    }
    return result;
}

/** Location of a KBean method declared by the class or one of its superclasses (class names, class first). */
export async function locateMethodInClasspath(classNames: string[], methodName: string):
    Promise<vscode.Location | undefined> {
    if (!vscode.extensions.getExtension(JAVA_EXTENSION)?.isActive || classNames.length === 0) {
        return undefined;
    }
    try {
        return (await locateInHierarchy(classNames, methodName, 'method')).location;
    } catch {
        return undefined;
    }
}

/*
 * Minimal reader of jar (zip) entries, with Node's zlib: enough to read class files of the KBean classpath,
 * without dependency. Supports stored and deflated entries, not zip64 archives (jars of a classpath are far
 * below 4 GB) nor encryption.
 */

import * as fs from 'fs';
import * as zlib from 'zlib';

interface CentralEntry {
    method: number;
    compressedSize: number;
    localHeaderOffset: number;
}

interface CentralDirectory {
    mtimeMs: number;
    size: number;
    entries: Map<string, CentralEntry>;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

// Central directories by jar path, invalidated when the jar changes
const directories = new Map<string, CentralDirectory>();

function readCentralDirectory(fd: number, fileSize: number): Map<string, CentralEntry> {
    // The end of central directory record is in the last 22 + 65535 (max comment) bytes
    const tailSize = Math.min(fileSize, 22 + 0xffff);
    const tail = Buffer.alloc(tailSize);
    fs.readSync(fd, tail, 0, tailSize, fileSize - tailSize);
    let eocd = -1;
    for (let i = tailSize - 22; i >= 0; i--) {
        if (tail.readUInt32LE(i) === EOCD_SIGNATURE) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0) {
        throw new Error('Not a zip file');
    }
    const count = tail.readUInt16LE(eocd + 10);
    const size = tail.readUInt32LE(eocd + 12);
    const offset = tail.readUInt32LE(eocd + 16);
    const central = Buffer.alloc(size);
    fs.readSync(fd, central, 0, size, offset);
    const entries = new Map<string, CentralEntry>();
    let p = 0;
    for (let i = 0; i < count && p + 46 <= central.length; i++) {
        if (central.readUInt32LE(p) !== CENTRAL_SIGNATURE) {
            break;
        }
        const method = central.readUInt16LE(p + 10);
        const compressedSize = central.readUInt32LE(p + 20);
        const nameLength = central.readUInt16LE(p + 28);
        const extraLength = central.readUInt16LE(p + 30);
        const commentLength = central.readUInt16LE(p + 32);
        const localHeaderOffset = central.readUInt32LE(p + 42);
        const name = central.toString('utf8', p + 46, p + 46 + nameLength);
        entries.set(name, { method, compressedSize, localHeaderOffset });
        p += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
}

function directoryOf(jar: string, fd: number): CentralDirectory {
    const stat = fs.fstatSync(fd);
    const cached = directories.get(jar);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        return cached;
    }
    const directory = { mtimeMs: stat.mtimeMs, size: stat.size, entries: readCentralDirectory(fd, stat.size) };
    directories.set(jar, directory);
    return directory;
}

/** Content of the entry ('a/b/C.class') of the jar, or undefined if the jar has no such entry or can't be read. */
export function readZipEntry(jar: string, entryName: string): Buffer | undefined {
    let fd: number | undefined;
    try {
        fd = fs.openSync(jar, 'r');
        const entry = directoryOf(jar, fd).entries.get(entryName);
        if (!entry) {
            return undefined;
        }
        const header = Buffer.alloc(30);
        fs.readSync(fd, header, 0, 30, entry.localHeaderOffset);
        if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) {
            return undefined;
        }
        // Sizes of the local header may differ from the central ones (data descriptors): use the central ones
        const dataOffset = entry.localHeaderOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
        const data = Buffer.alloc(entry.compressedSize);
        fs.readSync(fd, data, 0, entry.compressedSize, dataOffset);
        if (entry.method === 0) {
            return data;
        }
        if (entry.method === 8) {
            return zlib.inflateRawSync(data);
        }
        return undefined;
    } catch {
        return undefined;
    } finally {
        if (fd !== undefined) {
            fs.closeSync(fd);
        }
    }
}

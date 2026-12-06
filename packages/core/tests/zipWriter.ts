import * as zlib from "node:zlib";

/**
 * An entry of a hand-written ZIP archive.
 */
export interface RawZipEntry {
	/** Entry name, written as is, so it can hold "..", a leading "/" or a trailing "/". */
	name: string;
	/** Real content of the entry. */
	content?: Buffer;
	/** Uncompressed size written in the headers, the real size by default. */
	declaredSize?: number;
	/** Unix mode in the external attributes, such as 0o120777 for a symbolic link. */
	unixMode?: number;
}

/**
 * Write a ZIP archive byte by byte, so that a test can build entries that archivers refuse:
 * a path that leaves the destination, a symbolic link, or a size that lies.
 * Each entry is deflated.
 */
export function buildZip(entries: RawZipEntry[]): Buffer {
	const locals: Buffer[] = [];
	const centrals: Buffer[] = [];
	let offset = 0;

	for (const entry of entries) {
		const name = Buffer.from(entry.name, "utf8");
		const content = entry.content ?? Buffer.alloc(0);
		const data = zlib.deflateRawSync(content);
		const crc = zlib.crc32(content);
		const declaredSize = entry.declaredSize ?? content.length;

		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0, 6);
		local.writeUInt16LE(8, 8);
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(data.length, 18);
		local.writeUInt32LE(declaredSize, 22);
		local.writeUInt16LE(name.length, 26);
		locals.push(local, name, data);

		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE((3 << 8) | 20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(8, 10);
		central.writeUInt32LE(crc, 16);
		central.writeUInt32LE(data.length, 20);
		central.writeUInt32LE(declaredSize, 24);
		central.writeUInt16LE(name.length, 28);
		central.writeUInt32LE(((entry.unixMode ?? 0o100644) << 16) >>> 0, 38);
		central.writeUInt32LE(offset, 42);
		centrals.push(central, name);

		offset += local.length + name.length + data.length;
	}

	const centralDirectory = Buffer.concat(centrals);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(centralDirectory.length, 12);
	end.writeUInt32LE(offset, 16);

	return Buffer.concat([...locals, centralDirectory, end]);
}

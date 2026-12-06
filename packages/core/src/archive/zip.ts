/**
 * @title ZIP Archive Extraction Module
 * @description ZIP archive extraction with security checks.
 *
 * Includes protection against path traversal and zip bomb attacks.
 *
 * @module archive
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import * as unzipper from "unzipper";
import { SecurityError } from "../errors.js";
import { checkPathTraversal, formatSize, DEFAULT_MAX_SIZE, MAX_COMPRESSION_RATIO, MAX_FILE_COUNT } from "./security.js";

/**
 * Options for ZIP extraction.
 */
export interface ZipExtractOptions {
	/** Maximum total extraction size in bytes. */
	maxSize?: number;
	/** Progress callback. */
	onProgress?: (file: string) => void;
}

/**
 * Files written by an extraction, and the comment the archive carries.
 */
export interface ExtractedArchive {
	/** Paths of the extracted files. */
	files: string[];
	/** Archive comment, such as the commit that `git archive` writes, or `undefined`. */
	comment?: string;
}

/**
 * Extract a ZIP archive to a directory.
 *
 * @param archivePath - Path to the ZIP file
 * @param destDir - Destination directory
 * @param options - Extraction options
 * @returns Extracted file paths and the archive comment
 */
export async function extractZip(
	archivePath: string,
	destDir: string,
	options: ZipExtractOptions = {},
): Promise<ExtractedArchive> {
	const { maxSize = DEFAULT_MAX_SIZE, onProgress } = options;

	const stats = await fs.promises.stat(archivePath);
	const compressedSize = stats.size;

	// unzipper sets the archive comment on the central directory, but @types/unzipper leaves it out.
	const directory: unzipper.CentralDirectory & { comment?: string } = await unzipper.Open.file(archivePath);

	if (directory.files.length > MAX_FILE_COUNT) {
		throw new SecurityError(
			`Archive contains too many entries: ${directory.files.length} > ${MAX_FILE_COUNT}. This may indicate a file bomb.`,
		);
	}

	let totalUncompressedSize = 0;
	for (const file of directory.files) {
		checkPathTraversal(file.path);

		totalUncompressedSize += file.uncompressedSize;

		if (totalUncompressedSize > maxSize) {
			throw new SecurityError(
				`Archive exceeds maximum size: ${formatSize(totalUncompressedSize)} > ${formatSize(maxSize)}`,
			);
		}
	}

	if (compressedSize > 0) {
		const ratio = totalUncompressedSize / compressedSize;
		if (ratio > MAX_COMPRESSION_RATIO) {
			throw new SecurityError(
				`Suspicious compression ratio detected: ${ratio.toFixed(1)}:1. ` + "This may indicate a zip bomb.",
			);
		}
	}

	await fs.promises.mkdir(destDir, { recursive: true });

	const extractedFiles: string[] = [];

	let extractedSize = 0;

	for (const file of directory.files) {
		const destPath = path.join(destDir, file.path);

		if (file.type === "Directory") {
			await fs.promises.mkdir(destPath, { recursive: true });
			continue;
		}

		// Reject symlinks: the Unix mode is stored in the upper 16 bits of externalFileAttributes.
		const unixMode = (file.externalFileAttributes >>> 16) & 0xffff;
		const isSymlink = (unixMode & 0o170000) === 0o120000;
		if (isSymlink) {
			throw new SecurityError(`Archive contains a symbolic link ("${file.path}"), which is not permitted.`);
		}

		const dir = path.dirname(destPath);
		await fs.promises.mkdir(dir, { recursive: true });

		onProgress?.(file.path);

		// The declared sizes can lie, so the real bytes are counted as they inflate,
		// and the entry stops at the limit before it is fully in memory or on disk.
		const limiter = new Transform({
			transform(chunk: Buffer, _encoding, callback) {
				extractedSize += chunk.length;
				if (extractedSize > maxSize) {
					callback(new SecurityError(`Archive exceeds maximum size: more than ${formatSize(maxSize)}`));
					return;
				}
				if (compressedSize > 0 && extractedSize / compressedSize > MAX_COMPRESSION_RATIO) {
					callback(
						new SecurityError(
							`Suspicious compression ratio detected: more than ${MAX_COMPRESSION_RATIO}:1. ` +
								"This may indicate a zip bomb.",
						),
					);
					return;
				}
				callback(null, chunk);
			},
		});
		try {
			await pipeline(file.stream(), limiter, fs.createWriteStream(destPath));
		} catch (error) {
			await fs.promises.rm(destPath, { force: true });
			throw error;
		}

		extractedFiles.push(destPath);
	}

	return { files: extractedFiles, comment: directory.comment || undefined };
}

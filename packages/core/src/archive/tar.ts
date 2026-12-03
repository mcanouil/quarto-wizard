/**
 * @title TAR.GZ Archive Extraction Module
 * @description TAR.GZ archive extraction with security checks.
 *
 * Includes protection against path traversal and oversized archives.
 *
 * @module archive
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as tar from "tar";
import { SecurityError } from "../errors.js";
import type { ExtractedArchive } from "./zip.js";
import { checkPathTraversal, formatSize, DEFAULT_MAX_SIZE, MAX_COMPRESSION_RATIO, MAX_FILE_COUNT } from "./security.js";

/**
 * Options for TAR extraction.
 */
export interface TarExtractOptions {
	/** Maximum total extraction size in bytes. */
	maxSize?: number;
	/** Progress callback. */
	onProgress?: (file: string) => void;
}

/**
 * Extract a TAR.GZ archive to a directory.
 *
 * @param archivePath - Path to the TAR.GZ file
 * @param destDir - Destination directory
 * @param options - Extraction options
 * @returns Extracted file paths and the comment of the pax global header
 */
export async function extractTar(
	archivePath: string,
	destDir: string,
	options: TarExtractOptions = {},
): Promise<ExtractedArchive> {
	const { maxSize = DEFAULT_MAX_SIZE, onProgress } = options;

	const stats = await fs.promises.stat(archivePath);
	const compressedSize = stats.size;

	await fs.promises.mkdir(destDir, { recursive: true });

	const extractedFiles: string[] = [];
	let totalSize = 0;
	let entryCount = 0;
	let comment: string | undefined;
	// tar 8 awaits onEntry before its own checks and keeps the first error it sees,
	// so a SecurityError thrown here stops the extraction and rejects tar.extract().
	await tar.extract({
		file: archivePath,
		cwd: destDir,
		onEntry: (entry) => {
			const entryPath = entry.path;
			comment ??= entry.globalExtended?.comment;
			checkPathTraversal(entryPath);
			if (entry.type === "SymbolicLink" || entry.type === "Link") {
				const linkType = entry.type === "Link" ? "hard link" : "symbolic link";
				throw new SecurityError(`Archive contains a ${linkType} ("${entryPath}"), which is not permitted.`);
			}

			entryCount++;
			if (entryCount > MAX_FILE_COUNT) {
				throw new SecurityError(
					`Archive contains too many entries: ${entryCount} > ${MAX_FILE_COUNT}. This may indicate a file bomb.`,
				);
			}

			totalSize += entry.size ?? 0;
			if (totalSize > maxSize) {
				throw new SecurityError(`Archive exceeds maximum size: ${formatSize(totalSize)} > ${formatSize(maxSize)}`);
			}

			// Check compression ratio incrementally to detect tar bombs early.
			if (compressedSize > 0) {
				const ratio = totalSize / compressedSize;
				if (ratio > MAX_COMPRESSION_RATIO) {
					throw new SecurityError(
						`Suspicious compression ratio detected: ${ratio.toFixed(1)}:1. ` + "This may indicate a tar bomb.",
					);
				}
			}

			if (entry.type === "File" || entry.type === "ContiguousFile") {
				extractedFiles.push(path.join(destDir, entryPath));
				onProgress?.(entryPath);
			}
		},
		onwarn: () => {
			// Swallow non-fatal node-tar warnings; SecurityError is the source of truth.
		},
	});

	return { files: extractedFiles, comment };
}

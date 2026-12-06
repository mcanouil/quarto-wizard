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
import { ExtensionError, SecurityError } from "../errors.js";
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
	// tar 8 reports an entry it skips, such as one the file system refuses, as a warning
	// and goes on, so a partial extraction resolves unless the warning is kept.
	let skippedEntry: { code: string; message: string; data: tar.WarnData } | undefined;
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
		onwarn: (code, message, data) => {
			if (code !== "TAR_ENTRY_INFO") {
				skippedEntry ??= { code, message, data };
			}
		},
	});

	if (skippedEntry) {
		const { code, message, data } = skippedEntry;
		const entryPath = (data.entry as { path?: unknown } | undefined)?.path;
		const label = typeof entryPath === "string" ? `"${entryPath}"` : "an entry";
		const errorCode = data.code ?? code;
		const reason = message.includes(errorCode) ? message : `${message} (${errorCode})`;
		throw new ExtensionError(`Cannot extract ${label} from the archive: ${reason}.`, {
			cause: data instanceof Error ? data : undefined,
			suggestion:
				code === "TAR_ENTRY_ERROR"
					? "Check the free space, the permissions and the path length limits of the temporary folder"
					: "The archive is damaged or holds an entry that cannot be extracted; download it again or use another release",
		});
	}

	return { files: extractedFiles, comment };
}

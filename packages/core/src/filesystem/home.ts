/**
 * @title Home Path Module
 * @description Reading of a path that starts at the home directory.
 *
 * @module filesystem
 */

import * as os from "node:os";
import * as path from "node:path";

/**
 * Whether a path starts at the home directory: `~` or `~/` on every platform, and `~\` on Windows.
 * On other platforms, `~\name` is a valid file name, so it is not read as the home directory.
 *
 * @param input - Path as the user wrote it
 * @param platform - Platform whose rules apply
 * @returns True when the path starts at the home directory
 */
export function isHomePath(input: string, platform: NodeJS.Platform = process.platform): boolean {
	return input === "~" || input.startsWith("~/") || (platform === "win32" && input.startsWith("~\\"));
}

/**
 * Replace the leading `~` of a home path with the home directory.
 *
 * @param input - Path as the user wrote it
 * @param platform - Platform whose rules apply
 * @returns The path below the home directory, or `input` when it does not start at the home directory
 */
export function expandHomePath(input: string, platform: NodeJS.Platform = process.platform): string {
	return isHomePath(input, platform) ? path.join(os.homedir(), input.slice(2)) : input;
}

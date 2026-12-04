import * as fs from "node:fs";
import * as path from "node:path";
import { discoverProjectDirs, findProjectRoot } from "@quarto-wizard/core";

const RECURSIVE_EXCLUDES = ["**/_site", "**/_freeze", "**/.quarto"];

function hasExtensionsDir(directory: string): boolean {
	try {
		return fs.statSync(path.join(directory, "_extensions")).isDirectory();
	} catch {
		return false;
	}
}

/**
 * Finds the projects that `update` acts on, in walk order.
 *
 * Without `recursive`, it is the project that holds `root`, when that project has an `_extensions` folder.
 * With `recursive`, it is every folder below `root` with an `_extensions` folder, at any depth.
 * An extension embedded in an installed parent is left out, because it changes only with its parent.
 * `.quartoignore` and `update.directories` of the project file are not read.
 * The walk is synchronous.
 */
export function findProjects(root: string, recursive: boolean): string[] {
	if (!recursive) {
		const project = findProjectRoot(root);
		return hasExtensionsDir(project) ? [project] : [];
	}
	return discoverProjectDirs(path.resolve(root), { maxDepth: Infinity, excludePatterns: RECURSIVE_EXCLUDES })
		.filter((project) => !project.embeddedIn?.source && hasExtensionsDir(project.directory))
		.map((project) => project.directory);
}

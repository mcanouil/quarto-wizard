#!/usr/bin/env node
/**
 * Synchronises metadata fields from the root package.json to every workspace package.
 *
 * SYNC_FIELDS below lists the fields that are copied as they are.
 * `repository` is synchronised as well, but not through SYNC_FIELDS, because
 * each package gets its own `directory` inside the copied value.
 * `version` is one of the copied fields, so a workspace package is not
 * independent: the root version is written into every package.
 * `packages/schema` therefore reports the version of the extension by design,
 * and anything that reasons about a published package version has to know this.
 */

import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, "..");

const SYNC_FIELDS = ["author", "license", "bugs", "homepage", "version", "sponsor"];

function readJson(filePath) {
	return JSON.parse(readFileSync(filePath, "utf-8"));
}

function writeJson(filePath, data) {
	writeFileSync(filePath, JSON.stringify(data, null, "\t") + "\n");
}

function getPackageDirs() {
	const packagesDir = join(rootDir, "packages");
	return readdirSync(packagesDir)
		.map((name) => join(packagesDir, name))
		.filter((dir) => {
			try {
				return statSync(dir).isDirectory() && statSync(join(dir, "package.json")).isFile();
			} catch {
				return false;
			}
		});
}

function syncPackage(rootPkg, pkgDir) {
	const pkgPath = join(pkgDir, "package.json");
	const pkg = readJson(pkgPath);
	// npm reads repository.directory as a POSIX path on every platform.
	const relativePath = relative(rootDir, pkgDir).split(sep).join("/");

	let changed = false;

	for (const field of SYNC_FIELDS) {
		if (rootPkg[field] !== undefined) {
			const newValue = JSON.stringify(rootPkg[field]);
			const oldValue = JSON.stringify(pkg[field]);
			if (newValue !== oldValue) {
				pkg[field] = rootPkg[field];
				changed = true;
			}
		}
	}

	if (rootPkg.repository) {
		const newRepo = { ...rootPkg.repository, directory: relativePath };
		if (JSON.stringify(newRepo) !== JSON.stringify(pkg.repository)) {
			pkg.repository = newRepo;
			changed = true;
		}
	}

	if (changed) {
		writeJson(pkgPath, pkg);
		console.log(`Updated: ${relativePath}/package.json`);
	} else {
		console.log(`No changes: ${relativePath}/package.json`);
	}

	return changed;
}

function main() {
	const rootPkgPath = join(rootDir, "package.json");
	const rootPkg = readJson(rootPkgPath);

	console.log("Syncing package metadata from root package.json...\n");

	const packageDirs = getPackageDirs();
	let updatedCount = 0;

	for (const pkgDir of packageDirs) {
		if (syncPackage(rootPkg, pkgDir)) {
			updatedCount++;
		}
	}

	console.log(`\nDone. Updated ${updatedCount} of ${packageDirs.length} packages.`);
}

main();

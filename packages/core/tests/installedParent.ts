import * as fs from "node:fs";
import * as path from "node:path";
import { SOURCE_RECORD_FILENAME } from "../src/filesystem/sourceRecord.js";

/** Where an installed parent records its source: in its manifest, in an install record, or nowhere. */
export type ParentSource = "manifest" | "record" | "none";

/**
 * Build the extension `acme/parent` in `rootDir/_extensions`.
 *
 * @returns The folder of the parent
 */
export function installedParent(rootDir: string, source: ParentSource): string {
	const parentDir = path.join(rootDir, "_extensions", "acme", "parent");
	fs.mkdirSync(parentDir, { recursive: true });
	const manifestSource = source === "manifest" ? "source: acme/parent@v1.0.0\n" : "";
	fs.writeFileSync(path.join(parentDir, "_extension.yml"), `title: Parent\nversion: 1.0.0\n${manifestSource}`);
	if (source === "record") {
		fs.writeFileSync(
			path.join(parentDir, SOURCE_RECORD_FILENAME),
			"version: 1\nsource: acme/parent@v1.0.0\nkind: github\nref: v1.0.0\nfiles: {}\n",
		);
	}
	return parentDir;
}

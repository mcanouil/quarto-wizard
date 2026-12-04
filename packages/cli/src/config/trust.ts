import * as fs from "node:fs";
import * as path from "node:path";
import * as yaml from "js-yaml";
import { TRUSTED_AUTHORS_FILE, USER_CONFIG_FILE } from "./paths";

function readYaml(file: string): unknown {
	try {
		return yaml.load(fs.readFileSync(file, "utf8"));
	} catch {
		return undefined;
	}
}

function stringList(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item !== "") : [];
}

function mapping(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * Trusted authors from `trust.authors` of `config.yml` and `authors` of `trusted-authors.yml`.
 * The merge ignores case and keeps the first spelling of each author.
 */
export function readTrustedAuthors(dir: string): string[] {
	const fromConfig = stringList(mapping(mapping(readYaml(path.join(dir, USER_CONFIG_FILE))).trust).authors);
	const fromState = stringList(mapping(readYaml(path.join(dir, TRUSTED_AUTHORS_FILE))).authors);
	const seen = new Set<string>();
	const authors: string[] = [];
	for (const author of [...fromConfig, ...fromState]) {
		const key = author.toLowerCase();
		if (!seen.has(key)) {
			seen.add(key);
			authors.push(author);
		}
	}
	return authors;
}

/**
 * Saves an author in `trusted-authors.yml`.
 * It never touches `config.yml`, because a rewrite would drop the comments of the user.
 */
export function addTrustedAuthor(dir: string, author: string): void {
	const file = path.join(dir, TRUSTED_AUTHORS_FILE);
	const existing = stringList(mapping(readYaml(file)).authors);
	if (existing.some((item) => item.toLowerCase() === author.toLowerCase())) {
		return;
	}
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(file, yaml.dump({ authors: [...existing, author] }));
}

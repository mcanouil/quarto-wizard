import * as path from "node:path";
import {
	discoverInstalledExtensions,
	discoverProjectDirs,
	findProjectRoot,
	formatExtensionId,
	pluralise,
	type InstalledExtension,
} from "@quarto-wizard/core";
import { toCliError } from "../errors";
import { ExitCode } from "../exitCodes";
import type { CommandHandler } from "../main";

export interface ListItem {
	id: string;
	title: string;
	version: string;
	source: string | null;
	sourceType: string | null;
	path: string;
	embeddedIn: string | null;
}

export function toListItem(extension: InstalledExtension, embeddedIn: string | null = null): ListItem {
	return {
		id: formatExtensionId(extension.id),
		title: extension.manifest.title,
		version: extension.manifest.version,
		source: extension.manifest.source ?? null,
		sourceType: extension.manifest.sourceType ?? null,
		path: extension.directory,
		embeddedIn,
	};
}

function line(item: ListItem, indent: string): string {
	const origin = item.source ? ` (${item.source})` : "";
	const marker = item.embeddedIn ? " [read-only]" : "";
	return `${indent}${item.id} ${item.version}${origin}${marker}`;
}

export const listCommand: CommandHandler = async ({ cwd, output }) => {
	try {
		const projectDir = findProjectRoot(cwd);
		const own = await discoverInstalledExtensions(projectDir);
		const items: ListItem[] = [];
		const parents = discoverProjectDirs(projectDir, { maxDepth: 0 }).filter((project) => project.embeddedIn);
		const embedded = new Map<string, ListItem[]>();
		for (const parent of parents) {
			const parentId = formatExtensionId(parent.embeddedIn!.id);
			const children = await discoverInstalledExtensions(parent.directory);
			embedded.set(
				parentId,
				children.map((child) => toListItem(child, parentId)),
			);
		}
		for (const extension of own) {
			items.push(toListItem(extension));
			items.push(...(embedded.get(formatExtensionId(extension.id)) ?? []));
		}
		output.result({ project: projectDir, extensions: items }, () => {
			if (items.length === 0) {
				return `No extensions installed in ${path.basename(projectDir) || projectDir}.`;
			}
			const lines = items.map((item) => line(item, item.embeddedIn ? "  " : ""));
			lines.push(`${pluralise(items.length, "extension")} in ${projectDir}`);
			return lines.join("\n");
		});
		return ExitCode.Success;
	} catch (error) {
		throw toCliError(error);
	}
};

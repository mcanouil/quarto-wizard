import * as os from "node:os";
import * as path from "node:path";
import {
	createAuthConfig,
	findProjectRoot,
	formatExtensionId,
	install,
	isBareName,
	isSameExtensionId,
	LocalEditsError,
	parseExtensionId,
	parseInstallSource,
	resolveInstallSource,
	type AuthConfig,
	type DiscoveredExtension,
	type ExtensionId,
	type InstallOptions,
	type InstallResult,
	type InstallSource,
	type InstallTrack,
} from "@quarto-wizard/core";
import * as semver from "semver";
import { userConfigDir } from "../config/paths";
import { loadSettings } from "../config/settings";
import { resolveToken } from "../config/token";
import { CliError, InputNeededError, toCliError } from "../errors";
import { ExitCode } from "../exitCodes";
import type { CliIO } from "../io";
import type { CommandContext, CommandHandler } from "../main";
import { createQuartoDetector } from "../quarto";
import { registryOptions } from "../registry";
import { ensureTrusted } from "../trustGate";

export interface InstallDeps {
	install: typeof install;
	detectQuarto: (io: CliIO) => () => Promise<string | null>;
}

const defaultDeps: InstallDeps = {
	install,
	detectQuarto: (io) => createQuartoDetector(io),
};

interface InstallFlags {
	trust: boolean;
	yes: boolean;
	all: boolean;
	extension: string[];
	force: boolean;
	track: InstallTrack;
	ignoreQuartoVersion: boolean;
}

interface InstalledItem {
	id: string;
	version: string | null;
	path: string;
	unchanged: boolean;
	replacedUntracked: boolean;
}

interface FailedItem {
	source: string;
	error: { code: string; message: string };
}

interface ResolvedSource {
	input: string;
	source: InstallSource;
	fromRegistry: boolean;
}

function readFlags(options: Record<string, unknown>): InstallFlags {
	return {
		trust: options.trust === true,
		yes: options.yes === true,
		all: options.all === true,
		extension: (options.extension as string[] | undefined) ?? [],
		force: options.force === true,
		track: (options.track as InstallTrack | undefined) ?? "tag",
		ignoreQuartoVersion: options.ignoreQuartoVersion === true,
	};
}

/**
 * Turns a local source into an absolute path: `~/` is the home directory, and a relative path starts at `cwd`.
 * Any other source is returned as it is.
 */
export function absoluteLocalSource(input: string, cwd: string): string {
	if (isBareName(input)) {
		return input;
	}
	let parsed: InstallSource;
	try {
		parsed = parseInstallSource(input);
	} catch {
		return input;
	}
	if (parsed.type !== "local") {
		return input;
	}
	const expanded = parsed.path.startsWith("~/") ? path.join(os.homedir(), parsed.path.slice(2)) : parsed.path;
	return path.resolve(cwd, expanded);
}

function parseIds(values: string[]): ExtensionId[] {
	return values.map((value) => {
		try {
			return parseExtensionId(value);
		} catch (error) {
			throw new CliError(
				`Invalid --extension "${value}": ${(error as Error).message}`,
				ExitCode.Usage,
				undefined,
				"USAGE",
			);
		}
	});
}

/** An interrupt, a cancelled prompt or a missing answer stops the whole run, not only one source. */
function stopsTheRun(io: CliIO, error: unknown): boolean {
	return (
		io.interrupt.exitCode() !== null ||
		error instanceof InputNeededError ||
		(error instanceof CliError && error.exitCode === ExitCode.Interrupted)
	);
}

function failure(source: string, error: unknown): FailedItem {
	const converted = toCliError(error);
	if (converted instanceof CliError) {
		return { source, error: { code: converted.code ?? "ERROR", message: converted.message } };
	}
	return {
		source,
		error: { code: "UNEXPECTED", message: converted instanceof Error ? converted.message : String(error) },
	};
}

function toItems(result: InstallResult, projectDir: string): InstalledItem[] {
	return [result, ...(result.additionalInstalls ?? [])].map((each) => ({
		id: formatExtensionId(each.extension.id),
		version: each.extension.manifest.version ?? null,
		path: path.relative(projectDir, each.extension.directory),
		unchanged: each.unchanged === true,
		replacedUntracked: each.replacedUntracked === true,
	}));
}

function itemLine(item: InstalledItem): string {
	const version = item.version ?? "(no version)";
	return item.unchanged
		? `${item.id} ${version} is already installed in ${item.path}`
		: `Installed ${item.id} ${version} in ${item.path}`;
}

/**
 * Builds the `install` command.
 * Tests pass their own core `install` and Quarto detection.
 */
export function createInstallCommand(overrides: Partial<InstallDeps> = {}): CommandHandler {
	const deps: InstallDeps = { ...defaultDeps, ...overrides };

	return async (ctx: CommandContext): Promise<number> => {
		const { io, cwd, output, decider, interactive } = ctx;
		const inputs = (ctx.args[0] as string[]).map((input) => input.trim());
		const flags = readFlags(ctx.options);
		const wantedIds = parseIds(flags.extension);
		const settings = loadSettings(io, cwd, output);
		const projectDir = findProjectRoot(cwd);
		io.interrupt.arm();

		const failed: FailedItem[] = [];
		const resolved: ResolvedSource[] = [];
		for (const input of inputs) {
			try {
				const source = await resolveInstallSource(
					absoluteLocalSource(input, cwd),
					registryOptions(io, settings, output),
				);
				resolved.push({ input, source, fromRegistry: isBareName(input) });
			} catch (error) {
				if (stopsTheRun(io, error)) {
					throw error;
				}
				failed.push(failure(input, error));
			}
		}

		const trustContext = {
			decider,
			trustFlag: flags.trust,
			trusted: settings.trustedAuthors,
			configDir: userConfigDir(io.env, process.platform),
		};
		const trustedSources: ResolvedSource[] = [];
		for (const item of resolved) {
			try {
				await ensureTrusted(item.source, trustContext);
				trustedSources.push(item);
			} catch (error) {
				if (stopsTheRun(io, error)) {
					throw error;
				}
				failed.push(failure(item.input, error));
			}
		}

		if (
			trustedSources.length > 0 &&
			interactive &&
			!flags.yes &&
			settings.confirmInstall.value === "ask" &&
			!(await decider.confirm(`Install ${trustedSources.map((item) => item.input).join(", ")}?`, "--yes"))
		) {
			throw new CliError("Installation cancelled.", ExitCode.Error, undefined, "CANCELLED");
		}

		let auth: AuthConfig | undefined;
		const authFor = (source: InstallSource): AuthConfig | undefined => {
			if (source.type === "local") {
				return undefined;
			}
			auth ??= createAuthConfig({ githubToken: resolveToken(io).token });
			return auth;
		};

		const detectQuarto = deps.detectQuarto(io);
		let warnedNoQuarto = false;
		const validateQuartoVersion = async (required: string): Promise<boolean> => {
			if (flags.ignoreQuartoVersion) {
				return true;
			}
			const found = await detectQuarto();
			if (found === null) {
				if (!warnedNoQuarto) {
					output.warn("Quarto was not found, so the check of quarto-required was skipped.");
					warnedNoQuarto = true;
				}
				return true;
			}
			const version = semver.coerce(found)?.version;
			if (!version || !semver.validRange(required)) {
				output.warn(`Cannot compare Quarto ${found} with quarto-required "${required}", so the check was skipped.`);
				return true;
			}
			if (semver.satisfies(version, required)) {
				return true;
			}
			if (!interactive) {
				throw new InputNeededError(`Installing for Quarto ${required} (found ${found})`, "--ignore-quarto-version");
			}
			return decider.confirm(
				`This extension needs Quarto ${required}, and Quarto ${found} is installed. Install it anyway?`,
				"--ignore-quarto-version",
			);
		};

		const selectExtension = async (found: DiscoveredExtension[]): Promise<DiscoveredExtension[] | null> => {
			if (flags.all) {
				return found;
			}
			if (wantedIds.length > 0) {
				const missing = wantedIds.filter((id) => !found.some((each) => isSameExtensionId(each.id, id)));
				if (missing.length > 0) {
					throw new CliError(
						`The source has no ${missing.map(formatExtensionId).join(", ")}. It holds ${found.map((each) => formatExtensionId(each.id)).join(", ")}.`,
						ExitCode.Error,
						undefined,
						"EXTENSION_NOT_FOUND",
					);
				}
				return found.filter((each) => wantedIds.some((id) => isSameExtensionId(each.id, id)));
			}
			const picked = await decider.select(
				"Which extensions do you want to install?",
				found.map((each) => ({ name: formatExtensionId(each.id), value: each })),
				"--all or --extension <id>",
			);
			return picked.length > 0 ? picked : null;
		};

		const confirmOverwrite = async (extension: DiscoveredExtension): Promise<boolean> =>
			flags.yes || !interactive
				? true
				: decider.confirm(`Replace the installed ${formatExtensionId(extension.id)}?`, "--yes");

		const installOne = async (item: ResolvedSource): Promise<InstallResult> => {
			let lastPhase: string | undefined;
			const options: InstallOptions = {
				projectDir,
				auth: authFor(item.source),
				signal: io.interrupt.signal,
				force: flags.force,
				track: flags.track,
				sourceType: item.fromRegistry ? "registry" : undefined,
				onProgress: ({ phase, message }) => {
					if (phase !== lastPhase) {
						lastPhase = phase;
						output.progress(message);
					}
				},
				selectExtension,
				confirmOverwrite,
				validateQuartoVersion,
			};
			try {
				return await deps.install(item.source, options);
			} catch (error) {
				if (!(error instanceof LocalEditsError) || flags.force) {
					throw error;
				}
				const id = formatExtensionId(error.extensionId);
				const files = error.edits.map((edit) => `${edit.path} (${edit.change})`).join(", ");
				if (!interactive) {
					throw new InputNeededError(`Replacing the locally edited ${id} (${files})`, "--force");
				}
				output.warn(`${id} has local changes: ${files}.`);
				if (!(await decider.confirm("Replace the edited copy?", "--force"))) {
					throw new CliError("Installation cancelled.", ExitCode.Error, undefined, "CANCELLED");
				}
				return deps.install(item.source, { ...options, force: true });
			}
		};

		const installed: { source: string; extensions: InstalledItem[] }[] = [];
		for (const item of trustedSources) {
			try {
				const result = await installOne(item);
				if (result.cancelled) {
					throw new CliError("Installation cancelled.", ExitCode.Error, undefined, "CANCELLED");
				}
				const extensions = toItems(result, projectDir);
				installed.push({ source: item.input, extensions });
				for (const extension of extensions.filter((each) => each.replacedUntracked)) {
					output.warn(`Replaced ${extension.id}, which had no install record.`);
				}
				for (const additional of result.additionalInstallFailures ?? []) {
					failed.push({
						source: item.input,
						error: {
							code: "INSTALL_FAILED",
							message: `${formatExtensionId(additional.extensionId)}: ${additional.error}`,
						},
					});
				}
			} catch (error) {
				if (stopsTheRun(io, error)) {
					throw toCliError(error);
				}
				failed.push(failure(item.input, error));
			}
		}

		if (installed.length === 0) {
			const message = failed.map((item) =>
				failed.length === 1 ? item.error.message : `${item.source}: ${item.error.message}`,
			);
			throw new CliError(
				message.join("\n"),
				ExitCode.Error,
				undefined,
				failed.length === 1 ? failed[0].error.code : "INSTALL_FAILED",
			);
		}

		if (!output.json) {
			for (const item of failed) {
				output.warn(`Could not install ${item.source}: ${item.error.message}`);
			}
		}
		output.result({ installed, failed }, () => installed.flatMap((item) => item.extensions.map(itemLine)).join("\n"));
		return failed.length > 0 ? ExitCode.PartialFailure : ExitCode.Success;
	};
}

export const installCommand = createInstallCommand();

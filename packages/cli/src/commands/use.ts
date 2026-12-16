import {
	assertNotInInstalledExtension,
	createAuthConfig,
	findProjectRoot,
	isBareName,
	resolveInstallSource,
	use,
	useBrand,
	type AuthConfig,
	type FileSelectionCallback,
	type InstallSource,
	type OverwriteBatchCallback,
	type UseBrandOptions,
	type UseOptions,
} from "@quarto-wizard/core";
import { userConfigDir } from "../config/paths";
import { loadSettings } from "../config/settings";
import { resolveToken } from "../config/token";
import { cancelled, CliError, InputNeededError, toCliError } from "../errors";
import { ExitCode } from "../exitCodes";
import type { CommandContext, CommandHandler } from "../main";
import { confirmLocalEdits } from "../localEdits";
import { createQuartoDetector, createQuartoVersionCheck, type QuartoDetectorFactory } from "../quarto";
import { registryOptions } from "../registry";
import { ensureTrusted } from "../trustGate";
import { absoluteLocalSource } from "./install";

export interface UseDeps {
	use: typeof use;
	useBrand: typeof useBrand;
	detectQuarto: QuartoDetectorFactory;
}

const defaultDeps: UseDeps = { use, useBrand, detectQuarto: (io) => createQuartoDetector(io) };

interface PreparedSource {
	input: string;
	source: InstallSource;
	fromRegistry: boolean;
	projectDir: string;
	auth: AuthConfig | undefined;
}

/** Resolves the source, checks the trust of its author and finds the project, as `install` does. */
async function prepare(
	ctx: CommandContext,
): Promise<PreparedSource & { registry: ReturnType<typeof registryOptions> }> {
	const { io, cwd, output, decider } = ctx;
	const input = (ctx.args[0] as string).trim();
	const settings = loadSettings(io, cwd, output);
	const projectDir = findProjectRoot(cwd);
	try {
		assertNotInInstalledExtension(projectDir);
	} catch (error) {
		throw toCliError(error);
	}
	io.interrupt.arm();

	const registry = registryOptions(io, settings, output);
	let source: InstallSource;
	try {
		source = await resolveInstallSource(absoluteLocalSource(input, cwd), registry);
	} catch (error) {
		throw toCliError(error);
	}
	await ensureTrusted(source, {
		decider,
		trustFlag: ctx.options.trust === true,
		trusted: settings.trustedAuthors,
		configDir: userConfigDir(io.env, process.platform),
	});
	const auth = source.type === "local" ? undefined : createAuthConfig({ githubToken: resolveToken(io).token });
	return { input, source, fromRegistry: isBareName(input), projectDir, auth, registry };
}

function progress(ctx: CommandContext): (info: { phase: string; message: string }) => void {
	let lastPhase: string | undefined;
	return ({ phase, message }) => {
		if (phase !== lastPhase) {
			lastPhase = phase;
			ctx.output.progress(message);
		}
	};
}

function describeFiles(label: string, files: string[]): string[] {
	return files.length > 0 ? [`${label}: ${files.join(", ")}`] : [];
}

/**
 * Builds the `use template` command.
 * Tests pass their own core `use`.
 */
export function createUseTemplateCommand(overrides: Partial<UseDeps> = {}): CommandHandler {
	const deps: UseDeps = { ...defaultDeps, ...overrides };

	return async (ctx: CommandContext): Promise<number> => {
		const { output, decider, interactive } = ctx;
		const globs = (ctx.options.file as string[] | undefined) ?? [];
		const allFiles = ctx.options.allFiles === true;
		const yes = ctx.options.yes === true;
		const into = ctx.options.into as string | undefined;
		const prepared = await prepare(ctx);

		const conflicts: string[] = [];
		const confirmOverwriteBatch: OverwriteBatchCallback = async (files) => {
			conflicts.push(...files);
			if (yes) {
				return "all";
			}
			if (!interactive) {
				throw new InputNeededError(`Overwriting ${files.join(", ")}`, "--yes");
			}
			return (await decider.confirm(`Overwrite ${files.join(", ")}?`, "--yes", { default: false })) ? "all" : "none";
		};

		const selectFiles: FileSelectionCallback = async (available, existing) => {
			const picked = await decider.select(
				"Which template files do you want to copy?",
				available.map((file) => ({ name: file, value: file })),
				"--file <glob> or --all-files",
			);
			if (picked.length === 0) {
				return null;
			}
			const clashes = picked.filter((file) => existing.includes(file));
			conflicts.push(...clashes);
			const overwriteExisting =
				clashes.length === 0 ||
				yes ||
				(await decider.confirm(`Overwrite ${clashes.join(", ")}?`, "--yes", { default: false }));
			return { selectedFiles: picked, overwriteExisting };
		};

		const options: UseOptions = {
			projectDir: prepared.projectDir,
			auth: prepared.auth,
			signal: ctx.io.interrupt.signal,
			force: ctx.options.force === true,
			confirmLocalEdits: confirmLocalEdits({ decider, interactive, output }, "Template copy cancelled."),
			targetSubdir: into,
			selectExtension: async (found) => found,
			validateQuartoVersion: createQuartoVersionCheck({
				detectQuarto: deps.detectQuarto(ctx.io),
				output,
				decider,
				interactive,
				ignore: ctx.options.ignoreQuartoVersion === true,
				action: "Install",
			}),
			sourceType: prepared.fromRegistry ? "registry" : undefined,
			onProgress: progress(ctx),
		};
		if (globs.length > 0 || allFiles) {
			options.include = allFiles ? undefined : globs;
			options.confirmOverwriteBatch = confirmOverwriteBatch;
		} else {
			options.selectFiles = selectFiles;
			options.selectFilesFirst = true;
		}

		let result;
		try {
			result = await deps.use(prepared.source, options);
		} catch (error) {
			throw toCliError(error);
		}

		if (result.cancelled) {
			throw cancelled("Template copy cancelled.");
		}
		if (!allFiles && globs.length > 0 && result.templateFiles.length === 0 && result.skippedFiles.length === 0) {
			throw new CliError(
				`No template file matches --file ${globs.join(", ")}. No file was copied.`,
				ExitCode.Error,
				"Check the --file patterns, or use --all-files.",
				"NOT_FOUND",
			);
		}

		const overwritten = result.templateFiles.filter((file) => conflicts.includes(file));
		const created = result.templateFiles.filter((file) => !conflicts.includes(file));
		const files = { created, overwritten, skipped: result.skippedFiles, removed: [] as string[] };
		output.result({ template: prepared.input, files }, () => {
			const lines = [
				...describeFiles("Created", created),
				...describeFiles("Overwritten", overwritten),
				...describeFiles("Skipped", files.skipped),
			];
			return lines.length > 0 ? lines.join("\n") : "No template files were copied.";
		});
		return ExitCode.Success;
	};
}

/**
 * Builds the `use brand` command.
 * Tests pass their own core `useBrand`.
 */
export function createUseBrandCommand(overrides: Partial<UseDeps> = {}): CommandHandler {
	const deps: UseDeps = { ...defaultDeps, ...overrides };

	return async (ctx: CommandContext): Promise<number> => {
		const { output, decider, interactive } = ctx;
		const yes = ctx.options.yes === true;
		const prune = ctx.options.prune === true;
		const prepared = await prepare(ctx);

		const options: UseBrandOptions = {
			...prepared.registry,
			projectDir: prepared.projectDir,
			auth: prepared.auth,
			signal: ctx.io.interrupt.signal,
			onProgress: progress(ctx),
			confirmOverwrite: async (files) => {
				if (yes) {
					return true;
				}
				if (!interactive) {
					throw new InputNeededError(`Overwriting ${files.join(", ")}`, "--yes");
				}
				return decider.confirm(`Overwrite ${files.join(", ")}?`, "--yes", { default: false });
			},
			cleanupExtra: async () => prune,
		};

		let result;
		try {
			result = await deps.useBrand(prepared.source, options);
		} catch (error) {
			throw toCliError(error);
		}
		if (!result.success) {
			throw new CliError(`Could not copy the brand from ${prepared.input}.`, ExitCode.Error, undefined, "USE_FAILED");
		}

		const files = {
			created: result.created,
			overwritten: result.overwritten,
			skipped: result.skipped,
			removed: result.cleaned,
		};
		output.result({ brand: prepared.input, files }, () => {
			const lines = [
				...describeFiles("Created", files.created),
				...describeFiles("Overwritten", files.overwritten),
				...describeFiles("Skipped", files.skipped),
				...describeFiles("Removed", files.removed),
			];
			return lines.length > 0 ? lines.join("\n") : "No brand files were copied.";
		});
		return ExitCode.Success;
	};
}

export const useTemplateCommand = createUseTemplateCommand();
export const useBrandCommand = createUseBrandCommand();

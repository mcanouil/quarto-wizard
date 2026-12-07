import * as fs from "node:fs";
import * as path from "node:path";
import {
	applyUpdatePolicy,
	applyUpdates,
	checkForUpdates,
	createAuthConfig,
	discoverInstalledExtensions,
	fetchRegistry,
	formatExtensionId,
	getEffectiveSourceType,
	hasExtensionsDir,
	isCancellationError,
	pluralise,
	splitSourceRef,
	toRelativePosixPath,
	tryParseGitHubLocator,
	type InstalledExtension,
	type LocalEdit,
	type ProjectConfig,
	type UpdateCheckFailure,
	type UpdateCheckOptions,
	type UpdateCheckResult,
	type UpdateInfo,
	type ValidateQuartoVersionCallback,
} from "@quarto-wizard/core";
import { loadProject, loadSettings } from "../config/settings";
import { resolveToken } from "../config/token";
import { cancelled, CliError, errorMessage, InputNeededError } from "../errors";
import { ExitCode } from "../exitCodes";
import type { CommandContext, CommandHandler } from "../main";
import { findProjects } from "../projects";
import { createQuartoDetector, createQuartoVersionCheck, type QuartoDetectorFactory } from "../quarto";
import { registryOptions } from "../registry";

export interface UpdateDeps {
	checkForUpdates: typeof checkForUpdates;
	applyUpdates: typeof applyUpdates;
	fetchRegistry: typeof fetchRegistry;
	detectQuarto: QuartoDetectorFactory;
}

const defaultDeps: UpdateDeps = {
	checkForUpdates,
	applyUpdates,
	fetchRegistry,
	detectQuarto: (io) => createQuartoDetector(io),
};

interface UpdateFlags {
	recursive: boolean;
	dryRun: boolean;
	yes: boolean;
	source?: string;
	refresh: boolean;
	verbose: boolean;
	ignoreQuartoVersion: boolean;
}

interface FailureItem {
	kind: string;
	message: string;
	resetAt: string | null;
}

interface UpdateItem {
	id: string;
	from: string;
	to: string;
	refKind: "tag" | "commit";
	releaseUrl: string | null;
	applied: boolean;
}

interface SkippedItem {
	id: string;
	reason: string;
	edits?: LocalEdit[];
}

interface ProjectReport {
	dir: string;
	configPath: string | null;
	checkedOn: "github" | "registry";
	checkFailure: FailureItem | null;
	fallbackReason: FailureItem | null;
	unchecked: UncheckedItem[];
	updates: UpdateItem[];
	skipped: SkippedItem[];
	failed: { id: string; error: string }[];
}

interface RunTotals {
	pending: number;
	updated: number;
	failed: number;
	/** Updates that were skipped because the installed copy has local edits. */
	skippedForEdits: number;
}

interface ProjectRun {
	label: string;
	config: ProjectConfig;
	sourceless: string[];
	kept: UpdateInfo[];
	report: ProjectReport;
}

function readFlags(options: Record<string, unknown>): UpdateFlags {
	return {
		recursive: options.recursive === true,
		dryRun: options.dryRun === true,
		yes: options.yes === true,
		source: typeof options.source === "string" ? options.source : undefined,
		refresh: options.refresh === true,
		verbose: options.verbose === true,
		ignoreQuartoVersion: options.ignoreQuartoVersion === true,
	};
}

/**
 * Matches an installed extension against the repository it was installed from.
 * `owner/repo` matches that repository, and a value with no slash matches the repository name under any owner.
 * A `@version` suffix is ignored, and an extension with no GitHub source never matches.
 */
function createSourceMatcher(value: string): (extension: InstalledExtension) => boolean {
	const wanted = splitSourceRef(value.trim()).base.replace(/\/+$/, "").toLowerCase();
	if (!wanted || wanted.split("/").length > 2) {
		throw new CliError(
			`Invalid --source "${value}".`,
			ExitCode.Usage,
			"Pass owner/repo or a repository name, for example --source quarto-iconify.",
			"USAGE",
		);
	}
	return (extension) => {
		const { manifest } = extension;
		const sourceType = getEffectiveSourceType(manifest);
		if (!manifest.source || (sourceType !== "github" && sourceType !== "registry")) {
			return false;
		}
		const locator = tryParseGitHubLocator(splitSourceRef(manifest.source).base.toLowerCase());
		if (!locator) {
			return false;
		}
		return wanted.includes("/") ? `${locator.owner}/${locator.repo}` === wanted : locator.repo === wanted;
	};
}

/** A repository or an extension that the check could not reach. */
interface UncheckedItem {
	kind: "repository" | "extension";
	repository: string | null;
	extension: string | null;
	directory: string | null;
	message: string;
}

function uncheckedItems(check: UpdateCheckResult): UncheckedItem[] {
	return [
		...check.repositoryFailures.map(({ repository, message }): UncheckedItem => ({
			kind: "repository",
			repository,
			extension: null,
			directory: null,
			message,
		})),
		...check.extensionFailures.map(({ extension, directory, message }): UncheckedItem => ({
			kind: "extension",
			repository: null,
			extension,
			directory: directory ?? null,
			message,
		})),
	];
}

function uncheckedName(item: UncheckedItem): string {
	return item.repository ?? item.extension ?? "";
}

function failureItem(failure: UpdateCheckFailure | undefined): FailureItem | null {
	if (!failure) {
		return null;
	}
	return { kind: failure.kind, message: failure.message, resetAt: failure.resetAt?.toISOString() ?? null };
}

function updateItem(update: UpdateInfo): UpdateItem {
	return {
		id: formatExtensionId(update.extension.id),
		from: update.currentVersion,
		to: update.latestVersion,
		refKind: update.refKind,
		releaseUrl: update.releaseUrl,
		applied: false,
	};
}

const POLICY_REASONS: Record<string, string> = {
	excluded: "exclude of .quarto-wizard.yml lists it",
	"not-included": "include of .quarto-wizard.yml does not list it",
};

function skippedText(item: SkippedItem, strategy: string): string {
	if (item.reason === "strategy") {
		return `the update strategy is ${strategy}`;
	}
	if (item.reason === "quarto-version") {
		return "Quarto does not satisfy quarto-required";
	}
	if (item.reason === "local-edits") {
		const files = (item.edits ?? []).map((edit) => `${edit.path} (${edit.change})`).join(", ");
		return `local edits in ${files}`;
	}
	return POLICY_REASONS[item.reason] ?? item.reason;
}

function checkFailureText(failure: FailureItem): string {
	const reset = failure.resetAt ? ` The limit resets at ${failure.resetAt}.` : "";
	return `the update check failed (${failure.kind}): ${failure.message}${reset}`;
}

function updateStatus(item: UpdateItem, dryRun: boolean, report: ProjectReport): string {
	if (item.applied) {
		return "updated";
	}
	if (dryRun) {
		return "available";
	}
	return report.checkFailure ? "not applied, because the update check did not complete" : "not applied";
}

function projectLines(run: ProjectRun, dryRun: boolean, verbose: boolean): string[] {
	const { label, report } = run;
	const lines: string[] = [];
	if (report.checkFailure) {
		lines.push(`${label}: ${checkFailureText(report.checkFailure)}`);
	}
	for (const item of report.unchecked) {
		lines.push(`${label}: ${uncheckedName(item)} not checked: ${item.message}`);
	}
	const failedIds = new Set(report.failed.map((item) => item.id));
	const skippedIds = new Set(report.skipped.map((item) => item.id));
	for (const item of report.updates) {
		if (failedIds.has(item.id) || skippedIds.has(item.id)) {
			continue;
		}
		lines.push(`${label}: ${item.id} ${item.from} -> ${item.to} (${updateStatus(item, dryRun, report)})`);
	}
	for (const item of report.skipped) {
		lines.push(`${label}: ${item.id} skipped: ${skippedText(item, run.config.update.strategy)}`);
	}
	for (const item of report.failed) {
		lines.push(`${label}: ${item.id} failed: ${item.error}`);
	}
	if (verbose) {
		for (const id of run.sourceless) {
			lines.push(`${label}: ${id} skipped, no recorded source`);
		}
	}
	return lines;
}

/** Whether a failure of the shared check concerns a project: a failure that names no project concerns them all. */
function concerns(failure: UpdateCheckFailure | undefined, dir: string): boolean {
	return failure !== undefined && (failure.projectDirs === undefined || failure.projectDirs.includes(dir));
}

/**
 * The run of a project whose `.quarto-wizard.yml` cannot be used.
 * Nothing is checked or applied, because the default policy would install what the project meant to hold back.
 */
function policyInvalidRun(label: string, dir: string, config: ProjectConfig): ProjectRun {
	return {
		label,
		config,
		sourceless: [],
		kept: [],
		report: {
			dir,
			configPath: config.path,
			checkedOn: "github",
			checkFailure: {
				kind: "project-config",
				message:
					`${config.warnings.join(" ")} No update was checked or applied for this project. Fix the file, or remove it.`.trim(),
				resetAt: null,
			},
			fallbackReason: null,
			unchecked: [],
			updates: [],
			skipped: [],
			failed: [],
		},
	};
}

/**
 * The exit code of a finished run, first match wins:
 * every check or every write failed is 1, a failure or an update skipped for local edits is 4,
 * a dry run with updates is 10, and anything else is 0.
 */
function exitCodeOf(reports: ProjectReport[], dryRun: boolean, totals: RunTotals): number {
	const checkFailures = reports.filter((report) => report.checkFailure).length;
	const unchecked = reports.reduce((sum, report) => sum + report.unchecked.length, 0);
	const { pending: available, updated: written, failed: writeFailures, skippedForEdits } = totals;

	if (checkFailures === 0 && unchecked === 0 && writeFailures === 0 && skippedForEdits === 0) {
		return dryRun && available > 0 ? ExitCode.UpdatesAvailable : ExitCode.Success;
	}
	if (reports.length > 0 && checkFailures === reports.length) {
		return ExitCode.Error;
	}
	if (writeFailures > 0 && written === 0) {
		return ExitCode.Error;
	}
	return ExitCode.PartialFailure;
}

/**
 * Builds the `update` command.
 * Tests pass their own core `checkForUpdates`, `applyUpdates` and `fetchRegistry`.
 */
export function createUpdateCommand(overrides: Partial<UpdateDeps> = {}): CommandHandler {
	const deps: UpdateDeps = { ...defaultDeps, ...overrides };

	return async (ctx: CommandContext): Promise<number> => {
		const { io, output, decider, interactive } = ctx;
		const flags = readFlags(ctx.options);
		const dirArg = ctx.args[0] as string | undefined;
		const cwd = dirArg === undefined ? ctx.cwd : path.resolve(ctx.cwd, dirArg);
		const matchesSource = flags.source === undefined ? null : createSourceMatcher(flags.source);
		const settings = loadSettings(io, cwd, output);
		if (dirArg !== undefined && !fs.existsSync(cwd)) {
			throw new CliError(`Directory not found: ${dirArg}.`, ExitCode.Usage, undefined, "USAGE");
		}
		const projectDirs =
			dirArg !== undefined && !flags.recursive
				? [cwd].filter((dir) => hasExtensionsDir(dir))
				: findProjects(cwd, flags.recursive);
		io.interrupt.arm();

		if (projectDirs.length === 0) {
			throw new CliError(
				flags.recursive
					? `No project with installed extensions was found below ${cwd}.`
					: `No installed extensions were found in ${cwd}.`,
				ExitCode.Error,
				flags.recursive ? undefined : "Pass -r to update every project below this folder.",
				"NO_PROJECT",
			);
		}

		const shownWarnings = new Set(settings.warnings);
		const configs = projectDirs.map((dir) => {
			const config = loadProject(dir);
			for (const warning of config.warnings.filter((each) => !shownWarnings.has(each))) {
				shownWarnings.add(warning);
				output.warn(warning);
			}
			return config;
		});

		if (flags.recursive && !flags.yes && !flags.dryRun && !interactive) {
			throw new InputNeededError(`Updating ${pluralise(projectDirs.length, "project")}`, "--yes");
		}

		const token = resolveToken(io);
		if (flags.verbose) {
			output.progress(
				token.source === "none"
					? "No GitHub token was found, so the requests are anonymous."
					: `Using the GitHub token from ${token.source}.`,
			);
		}
		if (token.source === "none" && flags.recursive) {
			output.warn(
				"No GitHub token was found, so GitHub allows 60 requests an hour. Set GH_TOKEN, or run gh auth login.",
			);
		}
		const registry = registryOptions(io, settings, output);
		const checkOptions: Omit<UpdateCheckOptions, "projectDirs"> = {
			...registry,
			auth: createAuthConfig({ githubToken: token.token }),
		};

		if (flags.refresh) {
			await deps.fetchRegistry({ ...registry, forceRefresh: true, allowStale: false });
		}

		const projects: { label: string; dir: string; config: ProjectConfig; matched: InstalledExtension[] }[] = [];
		for (const [index, dir] of projectDirs.entries()) {
			const relative = toRelativePosixPath(cwd, dir);
			const label = relative === "" || relative.startsWith("..") ? "." : relative;
			const installed = await discoverInstalledExtensions(dir);
			const matched = matchesSource === null ? installed : installed.filter(matchesSource);
			if (matchesSource !== null && matched.length === 0) {
				continue;
			}
			projects.push({ label, dir, config: configs[index], matched });
		}

		const checkDirs = projects.filter(({ config }) => !config.policyInvalid).map(({ dir }) => dir);
		let sharedCheck: UpdateCheckResult = {
			checkedOn: "github",
			updates: [],
			repositoryFailures: [],
			extensionFailures: [],
		};
		let checkError: string | null = null;
		if (checkDirs.length > 0) {
			if (flags.recursive) {
				output.progress(`Checking ${pluralise(checkDirs.length, "project")}`);
			}
			try {
				sharedCheck = await deps.checkForUpdates({
					...checkOptions,
					projectDirs: checkDirs,
					...(matchesSource !== null && { filter: matchesSource }),
				});
			} catch (error) {
				if (isCancellationError(error) || io.interrupt.signal.aborted) {
					throw error;
				}
				checkError = errorMessage(error);
			}
		}

		const runs: ProjectRun[] = [];
		for (const { label, dir, config, matched } of projects) {
			if (config.policyInvalid) {
				runs.push(policyInvalidRun(label, dir, config));
				continue;
			}
			const check: UpdateCheckResult = {
				updates: sharedCheck.updates.filter((update) => update.projectDir === dir),
				repositoryFailures: sharedCheck.repositoryFailures.filter((failure) => failure.projectDirs.includes(dir)),
				extensionFailures: sharedCheck.extensionFailures.filter((failure) => failure.projectDir === dir),
				checkedOn: concerns(sharedCheck.fallbackReason, dir) ? "registry" : "github",
				checkFailure: concerns(sharedCheck.checkFailure, dir) ? sharedCheck.checkFailure : undefined,
				fallbackReason: concerns(sharedCheck.fallbackReason, dir) ? sharedCheck.fallbackReason : undefined,
			};
			const policy = applyUpdatePolicy(check.updates, config.update);
			runs.push({
				label,
				config,
				sourceless: matched
					.filter((extension) => !extension.manifest.source)
					.map((extension) => formatExtensionId(extension.id)),
				kept: policy.kept,
				report: {
					dir,
					configPath: config.path,
					checkedOn: check.checkedOn,
					checkFailure:
						checkError === null
							? failureItem(check.checkFailure)
							: { kind: "error", message: checkError, resetAt: null },
					fallbackReason: failureItem(check.fallbackReason),
					unchecked: uncheckedItems(check),
					updates: policy.kept.map(updateItem),
					skipped: policy.skipped.map(({ update, reason }) => ({
						id: formatExtensionId(update.extension.id),
						reason,
					})),
					failed: [],
				},
			});
		}

		if (matchesSource !== null && runs.length === 0) {
			throw new CliError(
				`No installed extension comes from ${flags.source}.`,
				ExitCode.Error,
				"Pass the repository of the source, as owner/repo or repo. Run list to see the installed extensions.",
				"SOURCE_NOT_FOUND",
			);
		}

		const toApply = runs.filter((run) => !run.report.checkFailure && run.kept.length > 0);
		const pending = toApply.reduce((sum, run) => sum + run.kept.length, 0);
		if (!flags.dryRun && pending > 0 && !flags.yes && interactive) {
			const plan = toApply.flatMap((run) =>
				run.report.updates.map((item) => `  ${run.label}: ${item.id} ${item.from} -> ${item.to}`),
			);
			const confirmed = await decider.confirm(
				`${plan.join("\n")}\nApply ${pluralise(pending, "update")}? Locally edited extensions are skipped.`,
				"--yes",
			);
			if (!confirmed) {
				throw cancelled("Update cancelled.");
			}
		}

		if (!flags.dryRun) {
			// applyUpdates records an error of the callback as a failed update, so a missing answer skips the update
			// and stops the run once the project is done.
			let inputNeeded: InputNeededError | undefined;
			const checkQuarto = createQuartoVersionCheck({
				detectQuarto: deps.detectQuarto(io),
				output,
				decider,
				interactive,
				ignore: flags.ignoreQuartoVersion,
				action: "Update",
			});
			const validateQuartoVersion: ValidateQuartoVersionCallback = async (required, manifest) => {
				try {
					return await checkQuarto(required, manifest);
				} catch (error) {
					if (error instanceof InputNeededError) {
						inputNeeded ??= error;
						return false;
					}
					throw error;
				}
			};
			for (const run of toApply) {
				let lastPhase: string | undefined;
				const result = await deps.applyUpdates(run.kept, {
					...checkOptions,
					projectDirs: [run.report.dir],
					validateQuartoVersion,
					onProgress: ({ extension, phase, message }) => {
						const key = `${extension} ${phase}`;
						if (key !== lastPhase) {
							lastPhase = key;
							output.progress(`${run.label}: ${extension} ${message}`);
						}
					},
				});
				const updated = new Set(result.updated.map((item) => formatExtensionId(item.extension.id)));
				for (const item of run.report.updates) {
					item.applied = updated.has(item.id);
				}
				run.report.skipped.push(
					...result.skipped.map(({ extension, reason, edits }) => ({
						id: formatExtensionId(extension.id),
						reason,
						...(edits ? { edits } : {}),
					})),
				);
				run.report.failed = result.failed.map(({ extension, error }) => ({
					id: formatExtensionId(extension.id),
					error,
				}));
				if (inputNeeded) {
					throw inputNeeded;
				}
				if (io.interrupt.signal.aborted) {
					output.warn("Interrupted. The report lists the updates written before the stop.");
					break;
				}
			}
		}

		const reports = runs.map((run) => run.report);
		const totals: RunTotals = {
			pending,
			updated: reports.reduce((sum, report) => sum + report.updates.filter((item) => item.applied).length, 0),
			failed: reports.reduce((sum, report) => sum + report.failed.length, 0),
			skippedForEdits: reports.reduce(
				(sum, report) => sum + report.skipped.filter((item) => item.reason === "local-edits").length,
				0,
			),
		};
		output.result(
			{
				dryRun: flags.dryRun,
				projects: reports,
				tokenSource: token.source,
			},
			() => {
				const available = reports.reduce((sum, report) => sum + report.updates.length, 0);
				const summary = [pluralise(runs.length, "project"), `${pluralise(available, "update")} available`];
				if (!flags.dryRun) {
					summary.push(`${totals.updated} updated`, `${totals.failed} failed`);
				}
				const lines = runs.flatMap((run) => projectLines(run, flags.dryRun, flags.verbose));
				return [...lines, `${summary.join(", ")}.`].join("\n");
			},
		);
		return exitCodeOf(reports, flags.dryRun, totals);
	};
}

export const updateCommand = createUpdateCommand();

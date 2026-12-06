import * as fs from "node:fs";
import * as path from "node:path";
import { Command, CommanderError, Option } from "commander";
import packageJson from "../package.json";
import { configListCommand, configPathCommand } from "./commands/config";
import { infoCommand } from "./commands/info";
import { installCommand } from "./commands/install";
import { listCommand } from "./commands/list";
import { removeCommand } from "./commands/remove";
import { searchCommand } from "./commands/search";
import { updateCommand } from "./commands/update";
import { useBrandCommand, useTemplateCommand } from "./commands/use";
import { userConfigFile } from "./config/paths";
import { createDecider, type Decider } from "./decisions";
import { CliError, errorMessage, toCliError } from "./errors";
import { ExitCode } from "./exitCodes";
import { isInteractive, type CliIO } from "./io";
import { Output, resolveColour } from "./output";
import { enableEnvProxy } from "./proxy";

export interface GlobalOptions {
	directory?: string;
	json: boolean;
	prompt: boolean;
	color: boolean;
	quiet: boolean;
	verbose: boolean;
}

/**
 * What a command handler receives.
 * `args` are the positional arguments of the command and `options` its own options merged with the global ones.
 */
export interface CommandContext {
	io: CliIO;
	cwd: string;
	args: unknown[];
	options: GlobalOptions & Record<string, unknown>;
	output: Output;
	decider: Decider;
	/** True when the run may prompt; see `isInteractive`. */
	interactive: boolean;
}

export type CommandHandler = (ctx: CommandContext) => Promise<number>;

export type CommandName =
	| "install"
	| "useTemplate"
	| "useBrand"
	| "list"
	| "update"
	| "remove"
	| "search"
	| "info"
	| "configPath"
	| "configList";

export type CommandHandlers = Record<CommandName, CommandHandler>;

const OFFLINE_COMMANDS: ReadonlySet<CommandName> = new Set(["list", "remove", "configPath", "configList"]);

const defaultHandlers: CommandHandlers = {
	install: installCommand,
	useTemplate: useTemplateCommand,
	useBrand: useBrandCommand,
	list: listCommand,
	update: updateCommand,
	remove: removeCommand,
	search: searchCommand,
	info: infoCommand,
	configPath: configPathCommand,
	configList: configListCommand,
};

function collect(value: string, previous: string[]): string[] {
	return [...previous, value];
}

function missingSubcommandMessage(argv: string[]): string {
	const words = argv.filter((word) => !word.startsWith("-"));
	return words.length === 0 ? "Missing command." : `Missing subcommand for ${words.join(" ")}.`;
}

const HELP_CODES = new Set(["commander.helpDisplayed", "commander.help", "commander.version"]);

const EXAMPLES = `
Examples:
  $ quarto-wizard install mcanouil/quarto-iconify
  $ quarto-wizard update --dry-run --json
  $ quarto-wizard -C path/to/project list
`;

export function versionLine(io: CliIO): string {
	return `quarto-wizard ${packageJson.version} (Node ${process.version})\nconfig: ${userConfigFile(io.env, process.platform)}`;
}

/**
 * Runs the command-line tool and returns its exit code.
 * It never calls `process.exit`, so tests can drive it with a fake `io`.
 */
export async function run(argv: string[], io: CliIO, handlers: Partial<CommandHandlers> = {}): Promise<number> {
	const allHandlers: CommandHandlers = { ...defaultHandlers, ...handlers };
	const jsonRequested = argv.includes("--json");
	let output: Output | undefined;
	let exitCode: number = ExitCode.Success;
	let usageMessage: string | undefined;

	const program = new Command("quarto-wizard")
		.description("Install, update and remove Quarto extensions.")
		.option("-C, --directory <dir>", "run as if started in <dir>")
		.option("--json", "print results as JSON")
		.option("--no-prompt", "never prompt; a decision without its flag exits 3")
		.option("--no-color", "turn colour off")
		.option("-q, --quiet", "print no progress")
		.option("--verbose", "print more detail")
		.version(versionLine(io), "-V, --version", "print the version")
		.helpOption("-h, --help", "show help")
		.showSuggestionAfterError(true)
		.exitOverride()
		.configureOutput({
			writeOut: (text) => io.stdout.write(text),
			writeErr: (text) => {
				if (!jsonRequested) {
					io.stderr.write(text);
				}
			},
			outputError: (text, write) => {
				if (jsonRequested) {
					usageMessage = text.replace(/^error: /, "").trim();
				} else {
					write(text);
				}
			},
		})
		.addHelpText("after", EXAMPLES);

	const action =
		(name: CommandName) =>
		async (...actionArgs: unknown[]): Promise<void> => {
			const command = actionArgs[actionArgs.length - 1] as Command;
			const options = command.optsWithGlobals<GlobalOptions & Record<string, unknown>>();
			output = new Output(io, {
				json: options.json === true,
				quiet: options.quiet === true,
				colour: resolveColour(io, options.color),
			});
			const interactive = isInteractive(io, { prompt: options.prompt, json: options.json === true });
			const cwd = options.directory ? path.resolve(io.cwd, options.directory) : io.cwd;
			if (options.directory && !isDirectory(cwd)) {
				throw new CliError(`Not a folder: ${cwd}.`, ExitCode.Usage, "Check the folder that -C names.", "USAGE");
			}
			if (!OFFLINE_COMMANDS.has(name)) {
				enableEnvProxy(io.env);
			}
			const ctx: CommandContext = {
				io,
				cwd,
				args: command.processedArgs,
				options,
				output,
				decider: createDecider(io, interactive),
				interactive,
			};
			exitCode = await allHandlers[name](ctx);
		};

	program
		.command("install")
		.alias("add")
		.description("install extensions into the project")
		.argument("<source...>", "registry name, GitHub repository, URL or local path")
		.option("--trust", "trust the authors of the sources for this run, and save nothing")
		.option("--yes", "answer yes to confirmations; never implies --trust or --force")
		.option("--all", "install every extension of a source that holds several")
		.option("--extension <id>", "install this extension of the source (repeatable)", collect, [])
		.option("--force", "replace an installed copy even with local changes, or at the same version")
		.addOption(
			new Option("--track <mode>", "what updates follow: the latest tag or the branch")
				.choices(["tag", "branch"])
				.default("tag"),
		)
		.option("--ignore-quarto-version", "install even when Quarto does not satisfy quarto-required")
		.action(action("install"));

	const use = program.command("use").description("copy a template or a brand into the project");
	use
		.command("template")
		.description("copy a template")
		.argument("<source>", "registry name, GitHub repository, URL or local path")
		.option("--trust", "trust the author of the source for this run, and save nothing")
		.option("--yes", "answer yes to confirmations; never implies --trust")
		.option("--file <glob>", "copy the template files that match (repeatable)", collect, [])
		.option("--all-files", "copy every template file, except the default exclusions")
		.option("--into <dir>", "copy the files into this subdirectory of the project")
		.option("--force", "replace an installed extension even with local changes, or at the same version")
		.option("--ignore-quarto-version", "install even when Quarto does not satisfy quarto-required")
		.action(action("useTemplate"));
	use
		.command("brand")
		.description("copy a brand")
		.argument("<source>", "registry name, GitHub repository, URL or local path")
		.option("--trust", "trust the author of the source for this run, and save nothing")
		.option("--yes", "answer yes to confirmations; never implies --trust")
		.option("--prune", "remove files of _brand that the source does not have")
		.action(action("useBrand"));

	program.command("list").description("list the extensions of the project").action(action("list"));
	program
		.command("update")
		.description("update the extensions of the project")
		.argument("[dir]", "act on this folder, or walk from it with -r")
		.option("-r, --recursive", "update every project below the directory")
		.option("--dry-run", "report the available updates and change nothing")
		.option("--yes", "answer yes to the confirmation")
		.option("--source <id>", "update only extensions installed from this repository (owner/repo or repo)")
		.option("--refresh", "fetch the registry again before the check")
		.option("--ignore-quarto-version", "update even when Quarto does not satisfy quarto-required")
		.action(action("update"));
	program
		.command("remove")
		.description("remove extensions from the project")
		.argument("<id...>", "extension id, owner/name or name")
		.option("--yes", "answer yes to the confirmation")
		.action(action("remove"));
	program.command("search").description("search the extension registry").argument("<query>").action(action("search"));
	program
		.command("info")
		.description("show registry and installed details of an extension")
		.argument("<id>")
		.action(action("info"));

	const config = program.command("config").description("show the user configuration");
	config.command("path").description("print the path of the user configuration file").action(action("configPath"));
	config.command("list").description("list each setting, its value and its source").action(action("configList"));

	const fallbackOutput = () =>
		output ??
		new Output(io, {
			json: jsonRequested,
			quiet: false,
			colour: resolveColour(io, !argv.includes("--no-color")),
		});

	try {
		await program.parseAsync(argv, { from: "user" });
	} catch (error) {
		const interrupted = io.interrupt.exitCode();
		if (interrupted !== null) {
			fallbackOutput().error(new CliError("Interrupted.", interrupted, undefined, "INTERRUPTED"));
			return interrupted;
		}
		if (error instanceof CommanderError) {
			if (HELP_CODES.has(error.code) && error.exitCode === 0) {
				return ExitCode.Success;
			}
			if (jsonRequested) {
				fallbackOutput().error(
					new CliError(
						usageMessage ?? missingSubcommandMessage(argv),
						ExitCode.Usage,
						"Run quarto-wizard --help.",
						"USAGE",
					),
				);
			}
			return ExitCode.Usage;
		}
		const converted = toCliError(error);
		if (converted instanceof CliError) {
			fallbackOutput().error(converted);
			return converted.exitCode;
		}
		const message = errorMessage(converted);
		fallbackOutput().error(new CliError(message, ExitCode.Error, undefined, "UNEXPECTED"));
		return ExitCode.Error;
	}

	return io.interrupt.exitCode() ?? exitCode;
}

function isDirectory(directory: string): boolean {
	try {
		return fs.statSync(directory).isDirectory();
	} catch {
		return false;
	}
}

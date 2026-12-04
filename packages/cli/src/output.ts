import { styleText } from "node:util";
import type { CliError } from "./errors";
import { guardStream, isEnvTrue, type CliIO, type StreamGuard } from "./io";

/** Version of the JSON output contract. */
export const SCHEMA_VERSION = 1;

export interface ColourChoice {
	stdout: boolean;
	stderr: boolean;
}

export interface OutputOptions {
	json: boolean;
	quiet: boolean;
	colour: ColourChoice;
}

/**
 * Decides colour for each stream on its own.
 * `--no-color` and `NO_COLOR` turn it off, `FORCE_COLOR` turns it on, otherwise the TTY flag of the stream decides.
 */
export function resolveColour(io: CliIO, colourFlag: boolean): ColourChoice {
	if (!colourFlag || (io.env.NO_COLOR ?? "") !== "") {
		return { stdout: false, stderr: false };
	}
	if (io.env.FORCE_COLOR !== undefined) {
		const forced = isEnvTrue(io.env.FORCE_COLOR);
		return { stdout: forced, stderr: forced };
	}
	return { stdout: io.stdoutIsTTY, stderr: io.stderrIsTTY };
}

/**
 * Writes results to stdout, and progress, warnings and errors to stderr.
 * Under `--json`, stdout carries one result object, warnings go into its `warnings` array,
 * progress is not printed, and stderr is either empty or one JSON error object.
 */
export class Output {
	private readonly warnings: string[] = [];
	private readonly stdoutGuard: StreamGuard;
	private readonly stderrGuard: StreamGuard;

	constructor(
		private readonly io: CliIO,
		private readonly options: OutputOptions,
	) {
		this.stdoutGuard = guardStream(io.stdout);
		this.stderrGuard = guardStream(io.stderr);
	}

	get json(): boolean {
		return this.options.json;
	}

	result(data: object, text: () => string): void {
		if (this.options.json) {
			this.writeOut(JSON.stringify({ schemaVersion: SCHEMA_VERSION, ...data, warnings: this.warnings }));
			return;
		}
		this.writeOut(text());
	}

	warn(message: string): void {
		if (this.options.json) {
			this.warnings.push(message);
			return;
		}
		this.writeErr(`${this.style("yellow", "Warning:")} ${message}`);
	}

	progress(message: string): void {
		if (this.options.json || this.options.quiet) {
			return;
		}
		this.writeErr(message);
	}

	error(error: CliError): void {
		if (this.options.json) {
			const body = {
				schemaVersion: SCHEMA_VERSION,
				error: { code: error.code ?? "ERROR", message: error.message, suggestion: error.suggestion ?? null },
				warnings: this.warnings,
			};
			this.writeErr(JSON.stringify(body));
			return;
		}
		this.writeErr(`${this.style("red", "Error:")} ${error.message}`);
		if (error.suggestion) {
			this.writeErr(error.suggestion);
		}
	}

	private style(format: "red" | "yellow", text: string): string {
		return this.options.colour.stderr ? styleText(format, text, { validateStream: false }) : text;
	}

	private writeOut(text: string): void {
		if (!this.stdoutGuard.closed()) {
			this.io.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
		}
	}

	private writeErr(text: string): void {
		if (!this.stderrGuard.closed()) {
			this.io.stderr.write(`${text}\n`);
		}
	}
}

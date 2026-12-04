import type { Interrupt } from "./interrupt";

/**
 * Everything that the command-line tool reads from or writes to its process.
 * Tests pass a fake one.
 */
export interface CliIO {
	stdout: NodeJS.WritableStream;
	stderr: NodeJS.WritableStream;
	stdin: NodeJS.ReadableStream;
	env: NodeJS.ProcessEnv;
	cwd: string;
	stdinIsTTY: boolean;
	stdoutIsTTY: boolean;
	stderrIsTTY: boolean;
	interrupt: Interrupt;
}

/** True when the variable is set to something other than empty, `0` or `false`. */
export function isEnvTrue(value: string | undefined): boolean {
	if (value === undefined) {
		return false;
	}
	const normalised = value.trim().toLowerCase();
	return normalised !== "" && normalised !== "0" && normalised !== "false";
}

/**
 * The command-line tool prompts only when stdin and stderr are both TTYs,
 * `CI` and `QUARTO_WIZARD_NO_PROMPT` are off, `--no-prompt` is not given, and `--json` is not given.
 */
export function isInteractive(io: CliIO, flags: { prompt: boolean; json: boolean }): boolean {
	return (
		io.stdinIsTTY &&
		io.stderrIsTTY &&
		!isEnvTrue(io.env.CI) &&
		!isEnvTrue(io.env.QUARTO_WIZARD_NO_PROMPT) &&
		flags.prompt &&
		!flags.json
	);
}

export interface StreamGuard {
	closed(): boolean;
}

const guards = new WeakMap<NodeJS.WritableStream, StreamGuard>();

/**
 * Marks the stream closed on `EPIPE` (for example `| head`), so that writers stop writing instead of crashing.
 * It never exits the process. Calls on the same stream return the same guard.
 */
export function guardStream(stream: NodeJS.WritableStream): StreamGuard {
	const existing = guards.get(stream);
	if (existing) {
		return existing;
	}
	let closed = false;
	stream.on("error", (error: NodeJS.ErrnoException) => {
		if (error.code !== "EPIPE") {
			throw error;
		}
		closed = true;
	});
	const guard: StreamGuard = { closed: () => closed };
	guards.set(stream, guard);
	return guard;
}

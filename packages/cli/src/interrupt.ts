import { ExitCode } from "./exitCodes";

/**
 * Turns SIGINT and SIGTERM into an aborted `AbortSignal` that core operations take.
 */
export interface Interrupt {
	readonly signal: AbortSignal;
	/**
	 * Installs the signal handlers, once.
	 * Call it after any blocking work, such as project discovery, and before the first core call that takes `signal`.
	 * Until then the default signal behaviour applies, so Ctrl-C stops a long blocking walk.
	 */
	arm(): void;
	/** The exit code of the first signal, or null when no signal arrived. */
	exitCode(): number | null;
}

/** The part of `process` that `createInterrupt` uses. */
export interface SignalSource {
	on(event: "SIGINT" | "SIGTERM", listener: () => void): unknown;
	exit(code: number): void;
}

/**
 * The first signal aborts `signal` and records 130 (SIGINT) or 143 (SIGTERM).
 * A second signal exits the process at once with the recorded code.
 */
export function createInterrupt(source: SignalSource = process): Interrupt {
	const controller = new AbortController();
	let armed = false;
	let recorded: number | null = null;

	const handle = (code: number) => {
		if (recorded !== null) {
			source.exit(recorded);
			return;
		}
		recorded = code;
		controller.abort();
	};

	return {
		signal: controller.signal,
		arm() {
			if (armed) {
				return;
			}
			armed = true;
			source.on("SIGINT", () => handle(ExitCode.Interrupted));
			source.on("SIGTERM", () => handle(ExitCode.Terminated));
		},
		exitCode: () => recorded,
	};
}

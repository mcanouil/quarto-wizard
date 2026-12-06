/**
 * Wraps an async operation so that calls never overlap and never reuse a stale run.
 *
 * A call while no run is in flight starts a run.
 * A call while a run is in flight waits for it, then shares one new run with every
 * other call made in the meantime, so the result always reflects the state after the call.
 * The new run receives the arguments of the first call that asked for it.
 *
 * @param run - The operation to run.
 * @returns A function that starts or joins a run.
 */
export function coalesceRuns<A extends unknown[], T>(run: (...args: A) => Promise<T>): (...args: A) => Promise<T> {
	let current: Promise<T> | null = null;
	let next: Promise<T> | null = null;

	const start = (args: A): Promise<T> => {
		const started = run(...args).finally(() => {
			if (current === started) {
				current = null;
			}
		});
		current = started;
		return started;
	};

	return (...args: A): Promise<T> => {
		// The queued run goes first: between the end of a run and the start of the queued one,
		// `current` is already clear.
		if (next) {
			return next;
		}
		if (!current) {
			return start(args);
		}
		next = current
			.catch(() => undefined)
			.then(() => {
				next = null;
				return start(args);
			});
		return next;
	};
}

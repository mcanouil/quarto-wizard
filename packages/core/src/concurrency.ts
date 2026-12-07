/**
 * Creates a limiter that runs at most `limit` tasks at once.
 * Tasks start in the order they are submitted.
 *
 * @param limit - The largest number of tasks that run at the same time.
 * @returns A function that runs a task when a slot is free and returns its result.
 */
export function createLimiter(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
	let active = 0;
	const waiting: Array<() => void> = [];

	const release = (): void => {
		const next = waiting.shift();
		if (next) {
			next();
		} else {
			active--;
		}
	};

	return async <T>(task: () => Promise<T>): Promise<T> => {
		if (active < limit) {
			active++;
		} else {
			await new Promise<void>((resolve) => waiting.push(resolve));
		}
		try {
			return await task();
		} finally {
			release();
		}
	};
}

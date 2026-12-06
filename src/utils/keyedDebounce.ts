import { debounce, type DebouncedFunction } from "./debounce";

/**
 * A debounce that waits for each document apart.
 *
 * A single debounced function keeps the arguments of its last call alone, so
 * two documents edited inside one window would leave the first of them
 * unread. Here each document has its own timer.
 */
export class KeyedDebounce<T> {
	private readonly pending = new Map<string, DebouncedFunction<(value: T) => void>>();

	/**
	 * @param run - The work to do once the edits of a document settle.
	 * @param delay - The delay in milliseconds.
	 */
	constructor(
		private readonly run: (value: T) => void,
		private readonly delay: number,
	) {}

	/**
	 * Schedule the work for one document, replacing the call that is waiting for it.
	 *
	 * @param key - The document the call belongs to.
	 * @param value - The argument of the work.
	 */
	call(key: string, value: T): void {
		let later = this.pending.get(key);
		if (later === undefined) {
			later = debounce(this.run, this.delay);
			this.pending.set(key, later);
		}
		later(value);
	}

	/** Drop the call that is waiting for one document. */
	forget(key: string): void {
		this.pending.get(key)?.cancel();
		this.pending.delete(key);
	}

	/** Drop every call that is waiting. */
	cancel(): void {
		for (const later of this.pending.values()) {
			later.cancel();
		}
		this.pending.clear();
	}
}

/**
 * Tells which validation of a document is the latest.
 *
 * A validation awaits the schemas, and a newer one for the same document may
 * start in between. Only the newest may write its result. The numbers come from
 * one counter, so a document that closes and opens again never repeats one.
 */
export class ValidationVersions {
	private counter = 0;
	private readonly latest = new Map<string, number>();

	/** Start a validation of a document and return its number. */
	begin(key: string): number {
		const version = ++this.counter;
		this.latest.set(key, version);
		return version;
	}

	/** Whether no newer validation of the document started, and the document is still open. */
	isLatest(key: string, version: number): boolean {
		return this.latest.get(key) === version;
	}

	/** Forget a closed document, which makes its validations in flight stale. */
	forget(key: string): void {
		this.latest.delete(key);
	}

	clear(): void {
		this.latest.clear();
	}
}

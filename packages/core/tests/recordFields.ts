import type { SourceRecord } from "../src/filesystem/sourceRecord.js";

/**
 * The `track` and `commit` of an install record, for one `toEqual` that also checks an absent key.
 */
export function trackAndCommit(record: Pick<SourceRecord, "track" | "commit">): Pick<SourceRecord, "track" | "commit"> {
	return {
		...(record.track !== undefined && { track: record.track }),
		...(record.commit !== undefined && { commit: record.commit }),
	};
}

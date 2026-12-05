/**
 * Operations module exports.
 */

export {
	type InstallSource,
	type InstallPhase,
	type InstallProgressCallback,
	type ExtensionSelectionCallback,
	type ConfirmOverwriteCallback,
	type ConfirmLocalEditsCallback,
	type EditedExtension,
	type ValidateQuartoVersionCallback,
	type InstallOptions,
	type InstallResult,
	isBareName,
	parseInstallSource,
	formatInstallSource,
	install,
} from "./install.js";

export { resolveInstallSource } from "./resolveSource.js";

export {
	type UpdateCheckSource,
	type UpdateInfo,
	type RepositoryFailure,
	type ExtensionFailure,
	type UpdateCheckFailure,
	type UpdateCheckResult,
	type UpdateCheckOptions,
	type UpdateOptions,
	type UpdateResult,
	checkForUpdates,
	applyUpdates,
	update,
} from "./update.js";

export { type InstallTarget, type SourceChange, reinstallTarget, planSourceChange } from "./source.js";

export { type RemoveOptions, type RemoveResult, remove, removeMultiple } from "./remove.js";

export {
	type OverwriteCallback,
	type OverwriteBatchResult,
	type OverwriteBatchCallback,
	type FileSelectionResult,
	type FileSelectionCallback,
	type SelectTargetSubdirCallback,
	type UseOptions,
	type UseResult,
	use,
	getTemplateFiles,
} from "./use.js";

export { type UseBrandOptions, type UseBrandResult, useBrand } from "./brand.js";

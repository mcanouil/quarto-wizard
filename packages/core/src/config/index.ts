/**
 * @title Project Configuration Exports
 * @description The project file `.quarto-wizard.yml` and the update policy it holds.
 *
 * @module config
 */

export {
	PROJECT_CONFIG_FILENAME,
	DEFAULT_UPDATE_POLICY,
	type UpdateStrategy,
	type UpdatePolicy,
	type ProjectConfig,
	findProjectConfig,
	loadProjectConfig,
} from "./projectConfig.js";

export { type SkippedUpdate, shouldApplyUpdate, applyUpdatePolicy, installedSourceLocator } from "./updatePolicy.js";

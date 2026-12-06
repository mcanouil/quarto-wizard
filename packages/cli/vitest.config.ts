import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		// The package entry of core is its build, which is stale after any core change until `build:core` runs.
		alias: { "@quarto-wizard/core": fileURLToPath(new URL("../core/src/index.ts", import.meta.url)) },
	},
	test: {
		globals: true,
		environment: "node",
		include: ["tests/**/*.test.ts"],
	},
});

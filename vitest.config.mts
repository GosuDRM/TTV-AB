import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		environment: "happy-dom",
		globals: true,
		globalSetup: "tests/helpers/fresh-build.ts",
		include: ["tests/**/*.test.ts"],
	},
});

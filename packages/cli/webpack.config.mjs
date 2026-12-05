// @ts-check

import path from "node:path";
import webpack from "webpack";
import LicenseWebpackPlugin from "webpack-license-plugin";

/** @type {import("webpack").Configuration} */
const config = {
	target: "node24",
	mode: "production",
	entry: "./src/entry.ts",
	context: import.meta.dirname,
	output: {
		path: path.resolve(import.meta.dirname, "dist"),
		filename: "main.cjs",
		library: { type: "commonjs2" },
		clean: true,
	},
	devtool: false,
	resolve: {
		extensions: [".ts", ".js"],
	},
	module: {
		rules: [
			{
				test: /\.ts$/,
				exclude: /node_modules/,
				use: [
					{
						loader: "ts-loader",
						options: {
							configFile: path.resolve(import.meta.dirname, "tsconfig.json"),
							compilerOptions: { noEmit: false },
						},
					},
				],
			},
		],
	},
	plugins: [
		// The bundle holds the code of its dependencies, so the package ships their licence texts.
		new LicenseWebpackPlugin({
			outputFilename: "THIRD-PARTY-LICENSES.json",
			unacceptableLicenseTest: (licenseIdentifier) => licenseIdentifier === "UNLICENSED",
		}),
		// unzipper, which core uses, has an optional require of the AWS SDK.
		new webpack.IgnorePlugin({
			resourceRegExp: /^@aws-sdk\/client-s3$/,
		}),
	],
};

export default config;

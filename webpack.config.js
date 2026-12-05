/* ---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 * --------------------------------------------------------------------------------------------*/

//@ts-check

"use strict";

const path = require("path");
const webpack = require("webpack");
const LicenseWebpackPlugin = require("webpack-license-plugin");

/**@type {import('webpack').Configuration}*/
const config = {
	target: "node", // vscode extensions run in a Node.js-context 📖 -> https://webpack.js.org/configuration/node/

	entry: "./src/extension.ts", // the entry point of this extension, 📖 -> https://webpack.js.org/configuration/entry-context/
	output: {
		// the bundle is stored in the 'dist' folder (check package.json), 📖 -> https://webpack.js.org/configuration/output/
		path: path.resolve(__dirname, "dist"),
		filename: "extension.js",
		libraryTarget: "commonjs2",
		devtoolModuleFilenameTemplate: "../[resource-path]",
	},
	devtool: "source-map",
	externals: {
		vscode: "commonjs vscode", // the vscode-module is created on-the-fly and must be excluded. Add other modules that cannot be webpack'ed, 📖 -> https://webpack.js.org/configuration/externals/
	},
	resolve: {
		// support reading TypeScript and JavaScript files, 📖 -> https://github.com/TypeStrong/ts-loader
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
							compilerOptions: {
								module: "ES2024",
								moduleResolution: "bundler",
							},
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
		// Ignore optional AWS SDK dependency from unzipper
		new webpack.IgnorePlugin({
			resourceRegExp: /^@aws-sdk\/client-s3$/,
		}),
	],
};

module.exports = config;

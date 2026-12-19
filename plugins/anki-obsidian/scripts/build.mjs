import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, "dist");

try {
	if (fs.lstatSync(output).isSymbolicLink()) throw new Error("Refusing to build into a symlinked dist directory.");
	try {
		fs.lstatSync(path.join(output, "data"));
		throw new Error("Refusing to build over misplaced dist/data; preserve it outside dist first.");
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
} catch (error) {
	if (error.code !== "ENOENT") throw error;
}

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });

const common = {
	absWorkingDir: root,
	bundle: true,
	target: "es2022",
	minify: true,
	legalComments: "eof",
	metafile: true,
};

const browser = await build({
	...common,
	entryPoints: ["src/main.ts"],
	outfile: path.join(output, "main.js"),
	format: "esm",
	platform: "browser",
});

const backend = await build({
	...common,
	entryPoints: ["src/backend.ts"],
	outfile: path.join(output, "backend.cjs"),
	format: "cjs",
	platform: "node",
});

for (const result of [browser, backend]) {
	for (const input of Object.keys(result.metafile.inputs)) {
		if (!input.startsWith("src/") && !input.startsWith("node_modules/")) {
			throw new Error(`Unexpected runtime input: ${input}`);
		}
	}
}

for (const file of ["manifest.json", "README.md", "LICENSE"]) {
	fs.copyFileSync(path.join(root, file), path.join(output, file));
}

console.log(`Built Anki & Obsidian Sync directly into ${output}`);
console.log(
	`Browser bundle: ${fs.statSync(path.join(output, "main.js")).size} bytes; Backend bundle: ${fs.statSync(path.join(output, "backend.cjs")).size} bytes.`,
);

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, "dist");

try {
	if (fs.lstatSync(output).isSymbolicLink()) {
		throw new Error("Refusing to build into a symlinked dist directory.");
	}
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

const pickEntry = (candidates, label) => {
	for (const rel of candidates) {
		if (fs.existsSync(path.join(root, rel))) return rel;
	}
	throw new Error(`Missing ${label} entry point (tried: ${candidates.join(", ")})`);
};

const mainEntry = pickEntry(["src/main.ts", "src/ui/index.ts"], "browser");
const backendEntry = pickEntry(["src/backend/index.ts", "src/backend.ts"], "backend");
const stylesSource = pickEntry(["src/styles.css", "styles.css"], "styles");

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
	entryPoints: [mainEntry],
	outfile: path.join(output, "main.js"),
	format: "esm",
	platform: "browser",
});

const backend = await build({
	...common,
	entryPoints: [backendEntry],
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

fs.copyFileSync(path.join(root, stylesSource), path.join(output, "styles.css"));
for (const file of ["manifest.json", "README.md", "LICENSE"]) {
	const src = path.join(root, file);
	if (fs.existsSync(src)) fs.copyFileSync(src, path.join(output, file));
}

console.log(`Built Learning Paths directly into ${output}`);
console.log(
	`Browser bundle: ${fs.statSync(path.join(output, "main.js")).size} bytes; Backend bundle: ${fs.statSync(path.join(output, "backend.cjs")).size} bytes.`,
);

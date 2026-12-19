// Write a generated TypeScript module, formatted with the repo's Prettier
// config, only when its content changed.
//
// For a self-contained baker, such as bake-achievements.

import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { format as prettierFormat, resolveConfig } from "prettier";

// Formats `lines` as the module at `path` and writes it when the file differs.
// Returns whether it wrote.
export async function writeModule(
	path: string,
	lines: string[],
): Promise<boolean> {
	const config = await resolveConfig(path);
	const formatted = await prettierFormat(lines.join("\n"), {
		...config,
		parser: "typescript",
		filepath: path,
	});
	await mkdir(dirname(path), { recursive: true });
	if (existsSync(path) && (await readFile(path, "utf-8")) === formatted) {
		return false;
	}
	await writeFile(path, formatted);
	return true;
}

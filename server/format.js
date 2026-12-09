// ###################
// Format Document with arcmoon-format: the same result as the arcmoon-format command.
// Only on request. Options come from the project's .arcmoon-format.json; the editor's tab settings
// are used for what the file does not set. A file that doesn't read is left as it is.
// ###################

import { format, FormatError } from "arcmoon-format";
import { resolveConfig } from "arcmoon-format/node";
import { positionAt } from "./context.js";

const IGNORE_FILE = "# arcmoon-format-ignore-file";

// ###################
// One edit that covers only what changed, so the cursor and folds stay where they are
// ###################
const minimalEdit = (before, after) => {
	let start = 0;
	const max = Math.min(before.length, after.length);
	while (start < max && before[start] === after[start]) start++;
	let endBefore = before.length;
	let endAfter = after.length;
	while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
		endBefore--;
		endAfter--;
	}
	return { range: { start: positionAt(before, start), end: positionAt(before, endBefore) }, newText: after.slice(start, endAfter) };
};

export async function formatDocument(model, options = {}) {
	if (!model.ast || model.error) return [];
	const text = model.text;
	if (text.replace(/^﻿/, "").split("\n", 1)[0].trim() === IGNORE_FILE) return [];

	// a bad .arcmoon-format.json is an error the editor shows, not a silent no-op
	const { options: project } = model.file ? await resolveConfig(model.file) : { options: {} };
	const settings = { tabWidth: options.tabSize, useTabs: options.insertSpaces === false, ...project };
	if (!Number.isInteger(settings.tabWidth) || settings.tabWidth < 1 || settings.tabWidth > 16) delete settings.tabWidth;

	let out;
	try {
		out = await format(text, { ...settings, filepath: model.file ?? undefined });
	} catch (err) {
		if (err instanceof FormatError) return [];
		throw err;
	}
	return out === text ? [] : [minimalEdit(text, out)];
}

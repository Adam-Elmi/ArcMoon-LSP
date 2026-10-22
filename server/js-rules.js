// ###################
// JavaScript errors and ArcMoon's JS rules, read with acorn (nothing runs); the compiler's own messages
// ###################

import * as acorn from "acorn";
import { builtinModules } from "node:module";
import { DiagnosticSeverity } from "vscode-languageserver/node";
import { NODE_TYPES as N, closest } from "arcmoon/core";
import { topDeclared, freeNames } from "./scope.js";

const ACORN = { ecmaVersion: "latest", sourceType: "module", allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true, locations: true };
const BUILTINS = new Set(builtinModules);
const SOURCE = "arcmoon";

// ###################
// Every code node, with what it is: build or runtime; a block, a prop value, or a live value
// ###################
// loop: the names of the live [for-each] loops around the code (as, i), or null
// ###################
const collect = (ast) => {
	const out = [];
	const visit = (nodes, top, loop) => {
		for (const node of nodes ?? []) {
			if (node.type === N.STATIC_LOGIC) out.push({ node, kind: "build", place: "block", loop });
			if (node.type === N.RUNTIME_LOGIC) out.push({ node, kind: "runtime", place: top ? "block" : "live", where: "in markup", loop });
			for (const [key, value] of Object.entries(node.props ?? {})) {
				if (value?.type === N.STATIC_LOGIC) out.push({ node: value, kind: "build", place: "prop", loop });
				if (value?.type === N.RUNTIME_LOGIC) out.push({ node: value, kind: "runtime", place: "live", where: `for "${key}" on [${node.id}]`, loop });
			}
			if (node.type === N.FOR_EACH && node.source) {
				const s = node.source;
				out.push({ node: s, kind: s.type === N.RUNTIME_LOGIC ? "runtime" : "build", place: s.type === N.RUNTIME_LOGIC ? "live" : "prop", where: "for [for-each]", loop });
			}
			// ###################
			// A live [for-each]'s names (as, i) belong to its body, and only in the browser
			// ###################
			const live = node.type === N.FOR_EACH && node.source?.type === N.RUNTIME_LOGIC;
			if (node.body) visit(node.body, false, live ? new Set([...(loop ?? []), node.as, "i"]) : loop);
		}
	};
	visit(ast, true, null);
	return out;
};

// ###################
// Inside a live [for-each], as in the compiler: no components, nested live loops, [slot],
// arcm-ref (it would be on every row), [script]; and key: must name a property
// ###################
const liveLoopErrors = (ast, components, errors) => {
	const name = (node) => ({ line: node.range.start.line, character: node.range.start.character + 1 });
	const inside = (nodes) => {
		for (const node of nodes ?? []) {
			if (node.type === N.BLOCK && components.has(node.id)) {
				errors.push({ position: name(node), message: `[${node.id}] inside a live [for-each]: components aren't supported there yet. Write its markup in the loop` });
			} else if (node.type === N.SLOT) {
				errors.push({ position: name(node), message: "[slot] inside a live [for-each] isn't supported" });
			} else if (node.type === N.FOR_EACH && node.source?.type === N.RUNTIME_LOGIC) {
				errors.push({ position: name(node), message: "a live [for-each] inside another live [for-each] isn't supported yet" });
			} else if (node.type === N.BLOCK && node.id.toLowerCase() === "script") {
				errors.push({ position: name(node), message: "[script] inside a live [for-each] isn't supported" });
			} else if (node.type === N.BLOCK && node.directives?.ref !== undefined) {
				errors.push({ position: name(node), message: `arcm-ref on [${node.id}] inside a live [for-each] would be on every row; use arcm-shared-ref and ArcMoon.refs()` });
			}
			inside(node.body);
		}
	};
	const find = (nodes) => {
		for (const node of nodes ?? []) {
			if (node.type === N.FOR_EACH && node.source?.type === N.RUNTIME_LOGIC) {
				if (node.key !== null && !node.key) errors.push({ position: name(node), message: '[for-each] key: must name a property of each item, like key: "id"' });
				inside(node.body);
			} else find(node.body);
		}
	};
	find(ast);
};

// ###################
// A position inside a code node; live values are parsed as "(code)", one column to the right
// ###################
const at = (node, loc, wrapped = false) => ({
	line: node.codeStart.line + loc.line - 1,
	character: loc.line === 1 ? node.codeStart.character + loc.column - (wrapped ? 1 : 0) : loc.column
});

// ###################
// skipFunctions: don't go into function bodies (a return there belongs to that function)
// ###################
const FUNCTION = /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/;

const walk = (tree, visit, parent = null, skipFunctions = false) => {
	if (!tree || typeof tree.type !== "string") return;
	visit(tree, parent);
	if (skipFunctions && parent && FUNCTION.test(tree.type)) return;
	for (const key of Object.keys(tree)) {
		const child = tree[key];
		if (Array.isArray(child)) child.forEach((c) => walk(c, visit, tree, skipFunctions));
		else if (child && typeof child.type === "string") walk(child, visit, tree, skipFunctions);
	}
};

const patternNames = (p, out) => {
	if (!p) return;
	if (p.type === "Identifier") out.add(p.name);
	else if (p.type === "ObjectPattern") p.properties.forEach((q) => patternNames(q.type === "RestElement" ? q.argument : q.value, out));
	else if (p.type === "ArrayPattern") p.elements.forEach((e) => patternNames(e, out));
	else if (p.type === "RestElement") patternNames(p.argument, out);
	else if (p.type === "AssignmentPattern") patternNames(p.left, out);
};

// ###################
// Names a declaration introduces (const a, function f, class C)
// ###################
const patternNamesOf = (decl, out) => {
	if (decl.type === "VariableDeclaration") decl.declarations.forEach((d) => patternNames(d.id, out));
	else if (decl.id) out.add(decl.id.name);
};

// ###################
// What to underline: a quoted string to its closing quote, a name as a word, else one character
// ###################
const markRange = (text, position) => {
	const line = text.split("\n")[position.line] ?? "";
	const c = line[position.character];
	let end = position.character + 1;
	if (c === '"' || c === "'" || c === "`") {
		while (end < line.length && line[end] !== c) end++;
		end = Math.min(end + 1, line.length);
	} else if (/[\w$]/.test(c ?? "")) {
		while (end < line.length && /[\w$]/.test(line[end])) end++;
	}
	return { start: position, end: { line: position.line, character: end } };
};

// ###################
// Parse one code node like the compiler does; a syntax error becomes a diagnostic
// ###################
const parse = (entry, out) => {
	const { node, place } = entry;
	try {
		const probe = acorn.parse(`(${node.code}\n)`, ACORN);
		if (probe.body.length === 1 && probe.body[0].type === "ExpressionStatement") return { tree: probe, wrapped: true };
	} catch {}
	if (place === "live") {
		const lead = /^\s*/.exec(node.code)[0];
		const lines = lead.split("\n");
		const position = lines.length === 1 ? { line: node.codeStart.line, character: node.codeStart.character + lead.length } : { line: node.codeStart.line + lines.length - 1, character: lines[lines.length - 1].length };
		out.push({
			position,
			message: `runtime \${ }$ ${entry.where} must be one expression (a live value). To run statements, move this runtime \${ }$ to the top level of the file.`
		});
		return null;
	}
	try {
		return { tree: acorn.parse(node.code, ACORN), wrapped: false };
	} catch (err) {
		out.push({ position: at(node, err.loc), message: `SyntaxError: ${err.message.replace(/ \(\d+:\d+\)$/, "")}` });
		return null;
	}
};

export function jsDiagnostics(model) {
	if (!model.ast || model.error) return [];
	const errors = [];
	const warnings = [];
	const staticNames = new Set();
	const exportNames = new Set();
	const bundle = new Set(model.config?.bundle ?? []);
	const packages = model.config?.packages ?? {};
	const runtime = [];

	for (const entry of collect(model.ast)) {
		const parsed = parse(entry, errors);
		if (!parsed) continue;
		const { tree, wrapped } = parsed;
		const { node, kind, place } = entry;
		const statements = wrapped ? [] : tree.body;

		if (kind === "build") {
			// ###################
			// A live [for-each]'s names don't exist at build time (the code's own names may hide them)
			// ###################
			if (entry.loop) {
				const own = topDeclared(tree);
				for (const [name, id] of freeNames(tree)) {
					if (!entry.loop.has(name) || own.has(name)) continue;
					errors.push({ position: at(node, id.loc.start, wrapped), message: `"${name}" only exists in the browser, inside a live [for-each]: use runtime \${ ${name} }$, not \${ ${name} }$` });
				}
			}
			// ###################
			// Build rules: return last; no import / export in prop values; named exports only
			// ###################
			walk(tree, (n) => {
				if (n.type === "ReturnStatement" && n !== statements[statements.length - 1]) {
					errors.push({ position: at(node, n.loc.start), message: "return is only allowed as the last statement of ${ }$" });
				}
			}, null, true);
			for (const s of statements) {
				if (s.type === "ImportDeclaration") {
					if (place === "prop") errors.push({ position: at(node, s.loc.start), message: "import is only allowed in a ${ }$ block, not in a prop value" });
					s.specifiers.forEach((sp) => staticNames.add(sp.local.name));
				} else if (s.type === "ExportNamedDeclaration") {
					if (place === "prop") errors.push({ position: at(node, s.loc.start), message: "export is only allowed in a ${ }$ block" });
					if (s.source) errors.push({ position: at(node, s.loc.start), message: "export ... from is not supported in ${ }$" });
					const names = new Set();
					if (s.declaration) patternNamesOf(s.declaration, names);
					else s.specifiers.forEach((sp) => names.add(sp.exported.name ?? sp.exported.value));
					names.forEach((n) => exportNames.add(n));
				} else if (s.type === "ExportDefaultDeclaration" || s.type === "ExportAllDeclaration") {
					errors.push({ position: at(node, s.loc.start), message: "only named exports are allowed in ${ }$" });
				}
				const decl = s.type === "ExportNamedDeclaration" ? s.declaration : s;
				if (decl && /Declaration$/.test(decl.type)) patternNamesOf(decl, staticNames);
			}
			continue;
		}

		// ###################
		// await in a live value: an error, as in the compiler (blocks may await at their top level)
		// ###################
		if (place === "live") {
			let waits = null;
			walk(tree, (n) => {
				if (!waits && (n.type === "AwaitExpression" || (n.type === "ForOfStatement" && n.await))) waits = n;
			}, null, true);
			if (waits) errors.push({ position: at(node, waits.loc.start, wrapped), message: `await can't be used in a live value (runtime \${ }$ ${entry.where}): live values update at once. Await in a runtime \${ }$ block at the top level of the file, and put the result in a signal` });
		}

		// ###################
		// Runtime rules: no export; imports must be browser code listed in bundle
		// ###################
		for (const s of statements) {
			if (/^Export/.test(s.type)) errors.push({ position: at(node, s.loc.start), message: "export is not allowed in runtime code" });
			if (s.type !== "ImportDeclaration") continue;
			const spec = s.source.value;
			const where = at(node, s.source.loc.start);
			// a URL import (ArcMoon 1.1) is loaded by the browser
			if (/^[./]/.test(spec) || /^https?:\/\//.test(spec) || spec === "arcmoon/reactive") continue;
			const pkg = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
			if (spec.startsWith("node:") || BUILTINS.has(pkg)) {
				errors.push({ position: where, message: `runtime import "${spec}" is a Node.js module, which doesn't exist in the browser` });
			} else if (!bundle.has(pkg) && !(spec in packages) && !(pkg in packages)) {
				errors.push({ position: where, message: `runtime import "${pkg}" is not listed in bundle (arcmoon.config.js). Add it to bundle to bundle it from node_modules, or to packages to load it from a URL` });
			}
		}
		runtime.push({ node, tree, wrapped, place, loop: entry.loop });
	}

	// ###################
	// Runtime code may only use exported build names; likely typos in live values
	// ###################
	// ###################
	// The file's own names come from the top level of its runtime blocks; a name declared
	// inside a function or block only hides a build name there (scope.js, as in the compiler)
	// ###################
	const declared = new Set();
	for (const r of runtime) if (r.place === "block") topDeclared(r.tree, declared);
	// ###################
	// A build-time [for-each]'s names (and i) only exist while the page is built
	// (a live one's names exist in the browser: skipped below)
	// ###################
	const loopNames = new Set();
	const loops = (nodes) => {
		for (const node of nodes ?? []) {
			if (node.type === N.FOR_EACH && node.source?.type !== N.RUNTIME_LOGIC) loopNames.add(node.as).add("i");
			if (node.body) loops(node.body);
		}
	};
	loops(model.ast);

	// ###################
	// "The runtime ${ x }$" in text: maybe the word "runtime" was meant
	// ###################
	const lines = model.text.split("\n");
	const wordHint = (node) => {
		const before = (lines[node.range.start.line] ?? "").slice(0, node.range.start.character);
		return /[A-Za-z][.,!?]?\s+$/.test(before) ? ` If you meant the word "runtime" before a build-time value, write \\runtime \${ … }$.` : "";
	};

	const reported = new Set();
	for (const r of runtime) {
		for (const [name, id] of freeNames(r.tree)) {
			if (r.loop?.has(name) || declared.has(name) || reported.has(name)) continue;
			if (!staticNames.has(name) && loopNames.has(name)) {
				reported.add(name);
				errors.push({
					position: at(r.node, id.loc.start, r.wrapped),
					message: `runtime code uses "${name}", a [for-each] name that only exists at build time. To use it in the browser, write it into the markup (for example data-${name}: \${ ${name} }$) and read it there.${r.place === "live" ? wordHint(r.node) : ""}`
				});
			} else if (staticNames.has(name) && !exportNames.has(name)) {
				reported.add(name);
				errors.push({
					position: at(r.node, id.loc.start, r.wrapped),
					message: `runtime code uses "${name}", which is not exported from \${ }$. Add "export" to its declaration, or write export { ${name} }, to send it to visitors' browsers.${r.place === "live" ? wordHint(r.node) : ""}`
				});
			} else if (r.place === "live" && !staticNames.has(name) && name !== "ArcMoon" && !(name in globalThis)) {
				const best = closest(name, [...declared]);
				if (best) {
					reported.add(name);
					warnings.push({ position: at(r.node, id.loc.start, r.wrapped), message: `"${name}" is not defined in this file's runtime code (did you mean "${best}"?)` });
				}
			}
		}
	}

	liveLoopErrors(model.ast, new Set((model.imports ?? []).map((imp) => imp.name)), errors);

	const toDiagnostic = (severity) => ({ position, message }) => ({ severity, range: markRange(model.text, position), message, source: SOURCE });
	return [...errors.map(toDiagnostic(DiagnosticSeverity.Error)), ...warnings.map(toDiagnostic(DiagnosticSeverity.Warning))];
}

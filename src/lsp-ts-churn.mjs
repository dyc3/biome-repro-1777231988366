#!/usr/bin/env node

import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const DEFAULTS = {
	files: 1,
	interval: 25,
	iterations: 1_000,
	seed: 0x1f2e3d4c,
	statements: 80,
	target: "lsp-stress.ts",
};

const HELP = `Usage: node scripts/lsp-ts-churn.mjs [options]

Rapidly rewrites one or more TypeScript files with deterministic pseudo-random,
syntactically valid TypeScript. This is intended for stressing LSP file-change
tracking and stale diagnostics.

Options:
  --target <path>       File to rewrite, or a directory when --files > 1
                        (default: ${DEFAULTS.target})
  --files <number>      Number of files to churn (default: ${DEFAULTS.files})
  --iterations <number> Number of rewrite rounds; use 0 to run forever
                        (default: ${DEFAULTS.iterations})
  --interval <ms>       Delay between rounds in milliseconds
                        (default: ${DEFAULTS.interval})
  --statements <number> Approximate generated statements per file
                        (default: ${DEFAULTS.statements})
  --seed <number>       Initial PRNG seed, useful for reproducing a run
                        (default: ${DEFAULTS.seed})
  --non-atomic          Write directly instead of temp-file + rename
  --help                Show this help

Examples:
  node scripts/lsp-ts-churn.mjs --target scratch/stress.ts --interval 5
  node scripts/lsp-ts-churn.mjs --target scratch/churn --files 20 --iterations 0
`;

const options = parseArgs(process.argv.slice(2));
const rng = createRng(options.seed);
const targets = getTargets(options);

await Promise.all(
	targets.map((target) => mkdir(dirname(target), { recursive: true })),
);

console.log(
	`Churning ${targets.length} TypeScript file${targets.length === 1 ? "" : "s"} ` +
		`every ${options.interval}ms for ${options.iterations || "unlimited"} iteration${options.iterations === 1 ? "" : "s"}.`,
);
console.log(`Seed: ${options.seed}`);
console.log("Press Ctrl-C to stop.");

let revision = 0;
while (options.iterations === 0 || revision < options.iterations) {
	await Promise.all(
		targets.map((target, fileIndex) =>
			writeTypeScript(
				target,
				generateTypeScript(rng, revision, fileIndex, options.statements),
				options.atomic,
			),
		),
	);
	revision += 1;

	if (revision % 100 === 0) {
		console.log(`Wrote revision ${revision}`);
	}

	if (options.interval > 0) {
		await sleep(options.interval);
	}
}

console.log(
	`Finished after ${revision} iteration${revision === 1 ? "" : "s"}.`,
);

function parseArgs(args) {
	const parsed = { ...DEFAULTS, atomic: true };

	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		switch (arg) {
			case "--help":
			case "-h":
				console.log(HELP);
				process.exit(0);
				return parsed;
			case "--target":
				parsed.target = readValue(args, ++index, arg);
				break;
			case "--files":
				parsed.files = readPositiveInteger(args, ++index, arg);
				break;
			case "--iterations":
				parsed.iterations = readNonNegativeInteger(args, ++index, arg);
				break;
			case "--interval":
				parsed.interval = readNonNegativeInteger(args, ++index, arg);
				break;
			case "--statements":
				parsed.statements = readPositiveInteger(args, ++index, arg);
				break;
			case "--seed":
				parsed.seed = readNonNegativeInteger(args, ++index, arg);
				break;
			case "--non-atomic":
				parsed.atomic = false;
				break;
			default:
				throw new Error(`Unknown option: ${arg}\n${HELP}`);
		}
	}

	return parsed;
}

function readValue(args, index, option) {
	const value = args[index];
	if (!value || value.startsWith("--")) {
		throw new Error(`Expected a value after ${option}`);
	}
	return value;
}

function readPositiveInteger(args, index, option) {
	const value = readNonNegativeInteger(args, index, option);
	if (value <= 0) {
		throw new Error(`${option} must be greater than 0`);
	}
	return value;
}

function readNonNegativeInteger(args, index, option) {
	const raw = readValue(args, index, option);
	const value = Number(raw);
	if (!Number.isInteger(value) || value < 0) {
		throw new Error(`${option} must be a non-negative integer`);
	}
	return value;
}

function getTargets({ files, target }) {
	let resolvedTarget = resolve(target);
	if (files === 1) {
		return [resolvedTarget];
	}
	if (resolvedTarget.endsWith(".ts")) {
		resolvedTarget = resolvedTarget.slice(0, -".ts".length);
	}

	return Array.from({ length: files }, (_, index) =>
		resolve(resolvedTarget, `stress-${String(index + 1).padStart(4, "0")}.ts`),
	);
}

async function writeTypeScript(target, contents, atomic) {
	if (!atomic) {
		await writeFile(target, contents);
		return;
	}

	const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
	await writeFile(temporary, contents);
	await rename(temporary, target);
}

function createRng(seed) {
	let state = seed >>> 0;
	return {
		next() {
			state = Math.imul(state, 1_664_525) + 1_013_904_223;
			return state >>> 0;
		},
		int(max) {
			return Math.floor((this.next() / 0x1_0000_0000) * max);
		},
		pick(values) {
			return values[this.int(values.length)];
		},
	};
}

function generateTypeScript(rng, revision, fileIndex, statements) {
	const moduleId = `${revision}_${fileIndex}_${rng.next().toString(36)}`;
	const lines = [
		`// Generated by scripts/lsp-ts-churn.mjs. Revision ${revision}, file ${fileIndex}.`,
		`${maybeExport(rng)}type Primitive_${moduleId} = string | number | boolean | null;`,
		`${maybeExport(rng)}interface Box_${moduleId}<T> { readonly id: string; value: T; tags: string[]; }`,
		`${maybeExport(rng)}type Result_${moduleId}<T> = { ok: true; value: T } | { ok: false; error: string };`,
		`${maybeExport(rng)}const revision_${moduleId} = ${revision} as const;`,
		"",
	];

	const names = [];
	for (let index = 0; index < statements; index += 1) {
		const name = `value_${index}_${rng.next().toString(36)}`;
		names.push(name);
		lines.push(generateStatement(rng, moduleId, name, index));
	}

	lines.push(
		"",
		`export const all_${moduleId} = [${names.slice(-20).join(", ")}] as const;`,
	);
	lines.push(`export default all_${moduleId};`);
	return `${lines.join("\n")}\n`;
}

function generateStatement(rng, moduleId, name, index) {
	switch (rng.int(8)) {
		case 0:
			return `${maybeExport(rng)}const ${name}: Box_${moduleId}<Primitive_${moduleId}> = { id: "${name}", value: ${literal(rng)}, tags: ["${word(rng)}", "${word(rng)}"] };`;
		case 1:
			return `${maybeExport(rng)}function ${name}<T extends Primitive_${moduleId}>(input: T): Result_${moduleId}<T> { return Math.random() > -1 ? { ok: true, value: input } : { ok: false, error: "${word(rng)}" }; }`;
		case 2:
			return `${maybeExport(rng)}type ${capitalize(name)} = { ${word(rng)}?: Primitive_${moduleId}; nested: Array<Box_${moduleId}<number>>; flag_${index}: boolean };`;
		case 3:
			return `${maybeExport(rng)}const ${name} = [${number(rng)}, ${number(rng)}, ${number(rng)}].map((item) => item + ${index});`;
		case 4:
			return `${maybeExport(rng)}class ${capitalize(name)} { constructor(readonly value: Primitive_${moduleId}) {} get label(): string { return String(this.value ?? "${word(rng)}"); } }`;
		case 5:
			return `${maybeExport(rng)}const ${name}: Record<string, Primitive_${moduleId}> = { ${word(rng)}: ${literal(rng)}, ${word(rng)}: ${literal(rng)} };`;
		case 6:
			return `${maybeExport(rng)}async function ${name}(): Promise<Result_${moduleId}<number>> { return { ok: true, value: await Promise.resolve(${number(rng)}) }; }`;
		default:
			return `${maybeExport(rng)}const ${name} = (${number(rng)} satisfies number) + (${number(rng)} satisfies number);`;
	}
}

function maybeExport(rng) {
	return rng.int(2) === 0 ? "" : "export ";
}

function literal(rng) {
	switch (rng.int(4)) {
		case 0:
			return String(number(rng));
		case 1:
			return rng.int(2) === 0 ? "true" : "false";
		case 2:
			return "null";
		default:
			return `"${word(rng)}"`;
	}
}

function number(rng) {
	return rng.int(10_000);
}

function word(rng) {
	const syllables = [
		"alpha",
		"bravo",
		"cedar",
		"delta",
		"ember",
		"fable",
		"glint",
		"harbor",
	];
	return `${rng.pick(syllables)}_${rng.int(1_000)}`;
}

function capitalize(value) {
	return value[0].toUpperCase() + value.slice(1);
}

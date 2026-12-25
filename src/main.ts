// The command line: `clank-right check` reports which repositories' AGENTS.md
// no longer match the template; `clank-right update` regenerates and commits
// the ones that don't; `clank-right chatbots` rewrites the chatbots'
// instructions in this checkout; `clank-right review-copy` prints the
// AGENTS.md that a reviewer of commits gets; `clank-right providers` prints
// which companies' reviewers a repository allows.

import { Console } from "node:console";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ansiColorFormatter, configureSync, getConsoleSink } from "@logtape/logtape";
import { CHATBOTS, chatbot_file, write_chatbot } from "./chatbots.ts";
import { OptionsError } from "./config.ts";
import { GitError, git } from "./git.ts";
import { config_home, tilde, untilde } from "./paths.ts";
import { run_process } from "./process.ts";
import { AGENTS_MD, ProjectError, commit_existing, inspect, providers_of, review_copy, update, type Status, type Updated } from "./project.ts";
import { TOOL_DIR } from "./render.ts";

const PROJECTS_FILE = join(config_home(), "clank-right", "projects.txt");

const USAGE = `clank-right check [--diff] [DIR...]
clank-right update [--commit-existing-changes MESSAGE] [DIR...]
clank-right chatbots
clank-right review-copy DIR
clank-right providers DIR

check        Report which repositories' ${AGENTS_MD} differ from what the template
             generates, or are not committed; --diff shows how. Exits 1 if any.
update       Regenerate each differing ${AGENTS_MD} and commit it, alone, amending
             the previous regeneration instead when that's an unpushed HEAD. One
             that already has uncommitted changes is refused, unless
             --commit-existing-changes first commits it as it is, alone, with MESSAGE.
chatbots     Rewrite chatbots/claude.md and chatbots/chatgpt.md in this checkout
             from templates/chatbot.vto, for pasting into each chatbot's settings.
review-copy  Print the ${AGENTS_MD} committed at DIR's HEAD as the template renders
             it for agents that review commits, which leaves out some
             instructions for making changes, as its header says. Exits 1 if
             that ${AGENTS_MD} is missing, or isn't what the template makes of it.
providers    Print the \`providers\` option of DIR's ${AGENTS_MD}, one per line, for
             review-commits and the skill think-and-decide. Exits 1 if that
             ${AGENTS_MD} doesn't have a valid header.

For check and update, DIR defaults to every repository listed in
${tilde(PROJECTS_FILE)}.
--verbose logs each git invocation, to stderr.`;

interface Cli {
	command: "check" | "update" | "chatbots" | "review-copy" | "providers";
	/** For every command but chatbots: the repositories named on the command line. */
	dirs: string[];
	diff: boolean;
	/** For update: the message to commit each AGENTS.md's existing changes with, first; undefined refuses such files. */
	commit_existing_changes: string | undefined;
	verbose: boolean;
}

/** Nothing can be run: the command line makes no sense, or the projects file is missing. The message says which. */
class UsageError extends Error {}

/**
 * @param argv Raw arguments after the program name.
 * @returns The parsed command line.
 * @throws UsageError for anything else.
 */
function parse_cli(argv: string[]): Cli {
	let parsed;
	try {
		parsed = parseArgs({
			args: argv,
			allowPositionals: true,
			options: {
				"diff":                    { type: "boolean", default: false },
				"commit-existing-changes": { type: "string" },
				"verbose":                 { type: "boolean", default: false },
				"help":                    { type: "boolean", default: false },
			},
		});
	} catch (error) {
		if (error instanceof Error && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS_")) {
			throw new UsageError(`${error.message}\n\n${USAGE}`);
		}
		throw error;
	}
	const { values, positionals } = parsed;
	const [command, ...dirs] = positionals;
	if (values.help || command === undefined) {
		throw new UsageError(USAGE);
	}
	if (command !== "check" && command !== "update" && command !== "chatbots" && command !== "review-copy" && command !== "providers") {
		throw new UsageError(`unknown command ${JSON.stringify(command)}\n\n${USAGE}`);
	}
	if (command === "chatbots" && dirs.length > 0) {
		throw new UsageError(`chatbots takes no DIR\n\n${USAGE}`);
	}
	if ((command === "review-copy" || command === "providers") && dirs.length !== 1) {
		throw new UsageError(`${command} takes one DIR\n\n${USAGE}`);
	}
	if (values.diff && command !== "check") {
		throw new UsageError(`--diff only applies to check\n\n${USAGE}`);
	}
	const commit_existing_changes = values["commit-existing-changes"];
	if (commit_existing_changes !== undefined && command !== "update") {
		throw new UsageError(`--commit-existing-changes only applies to update\n\n${USAGE}`);
	}
	if (commit_existing_changes?.trim() === "") {
		throw new UsageError(`--commit-existing-changes needs a commit message\n\n${USAGE}`);
	}
	return { command, dirs, diff: values.diff, commit_existing_changes, verbose: values.verbose };
}

/**
 * @param dirs Repositories named on the command line, as written.
 * @returns Absolute paths of the repositories to work on: `dirs`, or every entry of the projects file when there are none.
 * @throws UsageError when there are no `dirs` and no projects file.
 */
async function project_dirs(dirs: string[]): Promise<string[]> {
	if (dirs.length > 0) {
		return dirs.map(untilde);
	}
	let text: string;
	try {
		text = await readFile(PROJECTS_FILE, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			throw error;
		}
		throw new UsageError(`no ${tilde(PROJECTS_FILE)}; create it, one repository per line, or name the repositories on the command line`);
	}
	return text
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "" && !line.startsWith("#"))
		.map(untilde);
}

/**
 * @param dir The repository's working directory.
 * @param rendered What its AGENTS.md should contain.
 * @returns A unified diff from the current file to `rendered`, from diff(1).
 */
async function unified_diff(dir: string, rendered: string): Promise<string> {
	const labels = ["--label", `a/${AGENTS_MD}`, "--label", `b/${AGENTS_MD}`];
	const result = await run_process("diff", ["-u", ...labels, join(dir, AGENTS_MD), "-"], rendered);
	if (result.code > 1) {
		throw new Error(`diff failed: ${result.stderr.trim()}`);
	}
	return result.stdout;
}

/** @returns One line's worth of words about `status`. */
function describe_status(status: Status): string {
	if (status.kind === "clean") {
		return "clean";
	}
	if (status.kind === "uncommitted") {
		return `up to date but not committed; commit ${AGENTS_MD} yourself`;
	}
	if (status.kind === "error") {
		return `error: ${status.message}`;
	}
	return status.dropped.length > 0 ? `dirty (drops: ${status.dropped.join(", ")})` : "dirty";
}

/** @returns One line's worth of words about what `update` did. */
function describe_updated(updated: Updated): string {
	if (updated.kind === "committed") {
		return `committed ${updated.sha}`;
	}
	if (updated.kind === "replaced") {
		return `committed ${updated.sha}, replacing unpushed ${updated.replaced}`;
	}
	return `removed unpushed ${updated.replaced}; ${AGENTS_MD} is back to what its parent had`;
}

/**
 * @param dirs Repositories to inspect.
 * @param show_diff Whether to print each dirty repository's diff.
 * @returns The exit status: 0 only when every repository is clean.
 */
async function check(dirs: string[], show_diff: boolean): Promise<number> {
	let all_clean = true;
	for (const dir of dirs) {
		const status = await inspect(dir);
		console.log(`${tilde(dir)}: ${describe_status(status)}`);
		if (status.kind !== "clean") {
			all_clean = false;
		}
		if (status.kind === "dirty" && show_diff) {
			console.log(await unified_diff(dir, status.rendered));
		}
	}
	return all_clean ? 0 : 1;
}

/**
 * @param dirs Repositories to update.
 * @param existing_message When given, each AGENTS.md that differs from HEAD is first committed as it is, with this message.
 * @returns The exit status: 0 only when every repository is now clean.
 */
async function update_all(dirs: string[], existing_message: string | undefined): Promise<number> {
	let failures = 0;
	for (const dir of dirs) {
		try {
			if (existing_message !== undefined) {
				const existing = await commit_existing(dir, existing_message);
				if (existing !== null) {
					console.log(`${tilde(dir)}: committed ${existing} (existing changes)`);
				}
			}
			const status = await inspect(dir);
			if (status.kind !== "dirty") {
				console.log(`${tilde(dir)}: ${describe_status(status)}`);
				failures += status.kind === "clean" ? 0 : 1;
				continue;
			}
			// `--always --dirty`: enough to find this checkout's commit later, and whether its tree was clean. After
			// commit_existing, which may have just committed this checkout's own AGENTS.md.
			const version = await git(TOOL_DIR, "describe", "--always", "--dirty");
			const updated = await update(dir, status.rendered, version);
			const dropped = status.dropped.length > 0 ? ` (dropped: ${status.dropped.join(", ")})` : "";
			console.log(`${tilde(dir)}: ${describe_updated(updated)}${dropped}`);
		} catch (error) {
			if (!(error instanceof ProjectError || error instanceof GitError)) {
				throw error;
			}
			console.log(`${tilde(dir)}: error: ${error.message}`);
			failures++;
		}
	}
	return failures === 0 ? 0 : 1;
}

/** Rewrites every chatbot's instructions file from the template. */
async function write_chatbots(): Promise<void> {
	for (const chatbot of CHATBOTS) {
		const text = await write_chatbot(chatbot);
		console.log(`${tilde(chatbot_file(chatbot))}: ${text.length} characters`);
	}
}

/**
 * @param dir A checkout of a repository, as written on the command line.
 * @param text_for Makes the text to print from the path of that checkout.
 * @returns The process's exit status: 0 once the text is printed, 1 when AGENTS.md is such that text_for refuses to make it.
 */
async function print_for(dir: string, text_for: (repo: string) => Promise<string>): Promise<number> {
	const repo = untilde(dir);
	try {
		process.stdout.write(await text_for(repo));
		return 0;
	} catch (error) {
		if (error instanceof ProjectError || error instanceof OptionsError) {
			console.error(`${tilde(repo)}: ${error.message}`);
			return 1;
		}
		throw error;
	}
}

/** @returns The process's exit status. */
async function main(argv: string[]): Promise<number> {
	try {
		const cli = parse_cli(argv);
		configureSync({
			// To stderr, so that logs never mix with what a command prints, such as review-copy's AGENTS.md
			sinks:   { console: getConsoleSink({ formatter: ansiColorFormatter, console: new Console(process.stderr) }) },
			loggers: [
				{ category: ["clank-right"],     sinks: ["console"], lowestLevel: cli.verbose ? "debug" : "warning" },
				{ category: ["logtape", "meta"], sinks: ["console"], lowestLevel: "warning" },
			],
		});
		if (cli.command === "chatbots") {
			await write_chatbots();
			return 0;
		}
		if (cli.command === "review-copy") {
			return await print_for(cli.dirs[0]!, review_copy);
		}
		if (cli.command === "providers") {
			return await print_for(cli.dirs[0]!, async (repo) => (await providers_of(repo)).join("\n") + "\n");
		}
		const dirs = await project_dirs(cli.dirs);
		return cli.command === "check"
			? await check(dirs, cli.diff)
			: await update_all(dirs, cli.commit_existing_changes);
	} catch (error) {
		if (error instanceof UsageError) {
			console.error(error.message);
			return 2;
		}
		throw error;
	}
}

process.exitCode = await main(process.argv.slice(2));

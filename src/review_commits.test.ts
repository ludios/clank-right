import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { A } from "ayy";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_OPTIONS, PROVIDERS } from "./config.ts";
import { git } from "./git.ts";
import { AGENTS_MD, regenerate } from "./project.ts";
import { render } from "./render.ts";
import { until } from "./until.ts";

const SCRIPT = join(import.meta.dirname, "..", "bin", "review-commits");
const PROMPTS = join(import.meta.dirname, "..", "review-prompts");

/**
 * @param script The text of review-commits.
 * @param name The name of one of its arrays of reviewers.
 * @returns The words in that array, maybe none: models, or MODEL:FOCUS for codex and agy reviewers.
 */
function words_in(script: string, name: string): string[] {
	const list = new RegExp("^" + name + "=\\(([^)]*)\\)$", "m").exec(script)?.[1];
	A(list !== undefined, "review-commits must set " + name + " on a line of its own");
	const words = list === "" ? [] : list.split(" ");
	for (const word of words) {
		A.gt(word.length, 0, name + " must separate its reviewers by single spaces");
	}
	return words;
}

/**
 * @param script The text of review-commits.
 * @param name The name of one of its variables that hold a single word.
 * @returns The value that the script gives that variable.
 */
function value_in(script: string, name: string): string {
	const value = new RegExp("^" + name + "=(\\S+)$", "m").exec(script)?.[1];
	A(value !== undefined, "review-commits must set " + name + " on a line of its own");
	return value;
}

const SCRIPT_TEXT = await readFile(SCRIPT, "utf8");

/**
 * @param reviewer The word of a codex or agy reviewer.
 * @returns That word, its model, and the focus that picks its prompt.
 */
function triple(reviewer: string): readonly [string, string, string] {
	const parts = reviewer.split(":");
	A.eq(parts.length, 2, "a codex or agy reviewer must be MODEL:FOCUS, not " + reviewer);
	const [model, focus] = parts as [string, string];
	A.gt(model.length, 0);
	A.gt(focus.length, 0);
	return [reviewer, model, focus];
}

/** The words of codex_reviewers, MODEL:FOCUS each, which is how --extra and optional_reviewers name a codex reviewer */
const CODEX_WORDS = words_in(SCRIPT_TEXT, "codex_reviewers");
const CODEX_TRIPLES = CODEX_WORDS.map(triple);
const CLAUDE_REVIEWERS = words_in(SCRIPT_TEXT, "claude_reviewers");
/** The words of agy_reviewers, MODEL:FOCUS each */
const AGY_WORDS = words_in(SCRIPT_TEXT, "agy_reviewers");
const AGY_TRIPLES = AGY_WORDS.map(triple);
/** Every reviewer's word; each --extra takes one of these, and each fake reviewer goes by one */
const REVIEWERS = [...CODEX_WORDS, ...CLAUDE_REVIEWERS, ...AGY_WORDS];
A.eq(new Set(REVIEWERS).size, REVIEWERS.length);
/** The words of the reviewers that review only if an --extra names them; maybe none */
const OPTIONAL_WORDS = words_in(SCRIPT_TEXT, "optional_reviewers");
for (const word of OPTIONAL_WORDS) {
	A(REVIEWERS.includes(word), "optional_reviewers must have only words of reviewers, not " + word);
}
/** The word of a reviewer that reviews without an --extra */
const DEFAULT_WORD = REVIEWERS.find((word) => !OPTIONAL_WORDS.includes(word));
A(DEFAULT_WORD !== undefined, "some reviewer must review without an --extra");
/** The arguments that have every reviewer review, by naming each optional reviewer with an --extra */
const EVERY_EXTRA = OPTIONAL_WORDS.flatMap((word) => ["--extra", word]);
const CLAUDE_FALLBACK_MODEL = value_in(SCRIPT_TEXT, "claude_fallback_model");
const CLAUDE_FALLBACK_EFFORT = value_in(SCRIPT_TEXT, "claude_fallback_effort");
const CODEX_REFUSAL_MODEL = value_in(SCRIPT_TEXT, "codex_refusal_model");

/**
 * Stands in for `codex`, `claude` and `agy`. Takes its reviewer's WORD from the
 * name of the directory that its stderr is in (with the review), which is the
 * WORD with each `:` made `+`; it makes the first `+` a `:` again, which gives
 * back a codex or agy reviewer's MODEL:FOCUS. If $FAKE_HANG is set, starts a `sleep`
 * that it waits for at the end. Writes how it was run (with the options of the
 * fake bwrap that started it, if any), what `git status` says, and the third
 * line of AGENTS.md, followed by what it read from stdin, to $CALLS/WORD, all at
 * once, and prints a transcript line to stderr and a review to stdout. `agy`
 * prints the review in the JSON of its --output-format json, or if
 * $FAKE_AGY_STDOUT is set (even to nothing), prints that instead. If
 * $FAKE_HOLDS is set and the file $FAKE_HOLDS/WORD exists, it then waits until
 * that file is gone. It exits with status 1 if its WORD is $FAKE_FAIL. If its
 * WORD is $FAKE_STOPPED and its arguments don't have daybreak=true, it instead
 * prints $FAKE_ERROR to stderr, and exits with status 1 without a review.
 */
const FAKE_REVIEWER = `#!/usr/bin/env bash
reviewer=$(basename "$(dirname "$(readlink /proc/$$/fd/2)")")
reviewer=\${reviewer/+/:}
status=$(git status --porcelain) || exit 1
child=
if [[ -n $FAKE_HANG ]]; then
	sleep 30 &
	child=$!
fi
{
	printf 'arg %s\\n' "$@"
	echo "pwd $(pwd)"
	echo "head $(git rev-parse HEAD)"
	echo "stdin $(readlink /proc/self/fd/0)"
	echo "child $child"
	echo "status $(printf '%s' "$status" | tr '\\n' ' ')"
	echo "agents line 3: $(sed -n 3p AGENTS.md 2> /dev/null)"
	printf '%s' "$FAKE_SANDBOX"
	echo "stdin text:"
	cat
} > "$CALLS/.$reviewer"
mv "$CALLS/.$reviewer" "$CALLS/$reviewer"
echo "transcript of $reviewer" >&2
if [[ $reviewer == "$FAKE_STOPPED" && " $* " != *" daybreak=true "* ]]; then
	echo "$FAKE_ERROR" >&2
	exit 1
fi
if [[ \${0##*/} == agy ]]; then
	envelope='{"status": "SUCCESS", "response": "review by '$reviewer'"}'
	echo "\${FAKE_AGY_STDOUT-$envelope}"
else
	echo "review by $reviewer"
fi
wait
while [[ -n $FAKE_HOLDS && -e $FAKE_HOLDS/$reviewer ]]; do
	sleep 0.02
done
[[ $reviewer != "$FAKE_FAIL" ]]
`;

/** Stands in for bwrap: runs the command after `--`, giving it the options before `--` in $FAKE_SANDBOX, as a "sandbox OPTION" line each. */
const FAKE_BWRAP = `#!/usr/bin/env bash
options=
while [[ $1 != -- ]]; do
	options+="sandbox $1"$'\\n'
	shift
done
shift
FAKE_SANDBOX=$options exec "$@"
`;

/**
 * Stands in for `codex` inside a real sandbox, and prints what it can see: the
 * files in $HOME, the files in the test's directory (the parent of $TMPDIR),
 * the HEAD of its clone, codex's auth.json, how many processes there are, and
 * the start of its stdin.
 */
const PROBE_CODEX = `#!/usr/bin/env bash
echo "home $(cd "$HOME" && find . -mindepth 1 | LC_ALL=C sort | tr '\\n' ' ')"
echo "root $(ls -A "$(dirname "$TMPDIR")" | tr '\\n' ' ')"
echo "head $(git rev-parse HEAD)"
echo "auth $(cat "$HOME/.codex/auth.json")"
echo "processes $(ls /proc | grep -c '^[0-9]')"
echo "prompt $(head -c 120)"
`;

/**
 * Stands in for `claude` inside a real sandbox, and prints what it can see: the
 * entries in $HOME outside ~/.claude, the entries in ~/.claude, whether it can
 * read ~/.claude/history.jsonl and the files that ~/.claude/commands and
 * ~/.claude/todos link to, claude's login, and how many processes there are.
 * Then it saves a session file in ~/.claude/projects, and makes a directory in
 * ~/.claude, as claude does to lock its login while it refreshes it.
 */
const PROBE_CLAUDE = `#!/usr/bin/env bash
echo "home $(cd "$HOME" && find . -mindepth 1 -not -path './.claude/*' | LC_ALL=C sort | tr '\\n' ' ')"
echo "claude $(cd "$HOME/.claude" && find . -mindepth 1 | LC_ALL=C sort | tr '\\n' ' ')"
echo "history $(cat "$HOME/.claude/history.jsonl" 2> /dev/null || echo unreadable)"
echo "command $(cat "$HOME/.claude/commands/review.md" 2> /dev/null || echo unreadable)"
echo "todo $(cat "$HOME/.claude/todos/t.json" 2> /dev/null || echo unreadable)"
echo "login $(cat "$HOME/.claude/.credentials.json")"
echo "processes $(ls /proc | grep -c '^[0-9]')"
mkdir -p "$HOME/.claude/projects/p" "$HOME/.claude/.refresh.lock"
echo "own session" > "$HOME/.claude/projects/p/s.jsonl"
`;

/**
 * Stands in for `agy` inside a real sandbox, and prints what it can see, in the
 * JSON of `agy --output-format json`: the files in $HOME, agy's login, whether
 * it can write that, and how many processes there are. Then it saves a
 * transcript, as agy does.
 */
const PROBE_AGY = `#!/usr/bin/env bash
agy_dir=$HOME/.gemini/antigravity-cli
{
	echo "home $(cd "$HOME" && find . -mindepth 1 | LC_ALL=C sort | tr '\\n' ' ')"
	echo "login $(cat "$agy_dir/antigravity-oauth-token-unified")"
	(echo changed > "$agy_dir/antigravity-oauth-token-unified") 2> /dev/null || echo "login is read-only"
	echo "processes $(ls /proc | grep -c '^[0-9]')"
} | jq -Rs '{status: "SUCCESS", response: .}'
mkdir -p "$agy_dir/brain/id"
echo "own transcript" > "$agy_dir/brain/id/transcript.jsonl"
`;

/** Whether a real bwrap is on PATH, and can make a sandbox here (it needs unprivileged user namespaces). */
const REAL_BWRAP_WORKS = spawnSync("bwrap", ["--ro-bind", "/", "/", "--unshare-pid", "true"]).status === 0;

/** The test's directory, which holds every directory below. */
let root: string;
/** The repository whose commits get reviewed. */
let repo: string;
/** Where each fake reviewer writes how it was run. */
let calls: string;
/** The HOME of review-commits, so its reviews go to `home`/.ai-code-reviews. */
let home: string;
/** The TMPDIR of review-commits, where it makes its clone. */
let tmp: string;
/** Holds the fake `codex`, `claude`, `agy` and `bwrap`, ahead of the real ones on PATH. */
let fake_bin: string;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "clank-right-review-"));
	repo = join(root, "repo");
	calls = join(root, "calls");
	home = join(root, "home");
	tmp = join(root, "tmp");
	fake_bin = join(root, "bin");
	for (const dir of [repo, calls, home, tmp, fake_bin]) {
		await mkdir(dir);
	}
	for (const [name, text] of [["codex", FAKE_REVIEWER], ["claude", FAKE_REVIEWER], ["agy", FAKE_REVIEWER], ["bwrap", FAKE_BWRAP]] as const) {
		await writeFile(join(fake_bin, name), text);
		await chmod(join(fake_bin, name), 0o755);
	}

	await git(repo, "init", "--quiet", "--initial-branch=master");
	await git(repo, "config", "user.email", "test@example.com");
	await git(repo, "config", "user.name", "Test");
	await git(repo, "config", "commit.gpgsign", "false");
	for (const n of [1, 2, 3]) {
		await writeFile(join(repo, "f"), n + "\n");
		await git(repo, "add", "f");
		await git(repo, "commit", "--quiet", "--message", "Commit " + n);
	}
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

/**
 * @param fake More environment variables, for the fake reviewers (see FAKE_REVIEWER): FAKE_FAIL and FAKE_STOPPED (a reviewer's word each), FAKE_ERROR (what the reviewer FAKE_STOPPED prints to stderr), FAKE_HANG (set to anything), FAKE_HOLDS (a directory), and FAKE_AGY_STDOUT (what each fake `agy` prints, instead of a review).
 * @returns The environment for review-commits, with the fake reviewers on PATH.
 */
function script_env(fake: Record<string, string> = {}): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env, PATH: fake_bin + ":" + process.env["PATH"], HOME: home, TMPDIR: tmp, CALLS: calls, ...fake };
	// So that claude's and codex's directories are the ones in `home`, whatever the environment of the tests says
	delete env["CLAUDE_CONFIG_DIR"];
	delete env["CODEX_HOME"];
	return env;
}

/**
 * @param args The arguments for review-commits.
 * @param fail The word of the reviewer whose fake reviewer exits with status 1, or "" for none.
 * @param fake More environment variables for the fake reviewers, as script_env takes them.
 * @returns The exit status and output of review-commits, run in `repo`.
 */
function review_commits(args: string[], fail = "", fake: Record<string, string> = {}): { status: number | null; stdout: string; stderr: string } {
	// A test can't time out while spawnSync blocks, so spawnSync has a timeout of its own
	const result = spawnSync(SCRIPT, args, { cwd: repo, encoding: "utf8", env: script_env({ FAKE_FAIL: fail, ...fake }), timeout: 3_000 });
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * @param pid A process ID.
 * @returns Whether a process (or a zombie not yet reaped) has that ID.
 */
function exists(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/**
 * @param reviewer A reviewer's word.
 * @param name The name of the review, a full hash or a range of them.
 * @returns The path of that review, in the reviewer's directory: MODEL+FOCUS for a codex or agy reviewer, the model for a Claude reviewer.
 */
function review_path(reviewer: string, name: string): string {
	return join(home, ".ai-code-reviews", reviewer.replace(":", "+"), name);
}

/**
 * @param reviewer A reviewer's word.
 * @returns How the fake reviewer for `reviewer` was run: one `arg` line per argument, then its working directory, HEAD, stdin, the PID of its `sleep` (if any), what `git status` said, the third line of AGENTS.md, one `sandbox` line per option that the fake bwrap got, and the text it read from stdin.
 */
function call_of(reviewer: string): Promise<string> {
	return readFile(join(calls, reviewer), "utf8");
}

describe("review-commits", () => {
	it("reviews one commit with every reviewer, in a clone at that commit, then deletes the clone", async () => {
		const commit = await git(repo, "rev-parse", "HEAD~1");
		const result = review_commits([...EVERY_EXTRA, "HEAD~1"]);
		expect(result.stderr).toBe("");
		expect(result.status).toBe(0);
		for (const reviewer of REVIEWERS) {
			const call = await call_of(reviewer);
			expect(call).toContain("pwd " + tmp + "/review-commits.");
			expect(call).toContain("head " + commit + "\n");
			expect(await readFile(review_path(reviewer, commit), "utf8")).toContain("review by " + reviewer + "\n");
			expect(result.stdout).toContain("=== " + reviewer + " (exit status 0): " + review_path(reviewer, commit) + "\n");
		}
		for (const [reviewer, model, focus] of CODEX_TRIPLES) {
			const call = await call_of(reviewer);
			expect(call).toContain("arg exec\narg --color\narg never\narg -c\narg daybreak=false\narg -c\narg model=" + model + "\narg -c\narg model_reasoning_effort=xhigh\narg -\n");
			for (const option of ["--unshare-pid", "--tmpfs\nsandbox " + home, "--tmpfs\nsandbox /tmp", "--tmpfs\nsandbox " + tmp, "--dir\nsandbox " + home + "/.codex", "--ro-bind\nsandbox " + repo + "/.git/objects"]) {
				expect(call).toContain("sandbox " + option + "\n");
			}
			expect(call).toContain("sandbox --bind\nsandbox " + tmp + "/review-commits.");
			for (const file of ["auth.json", "auth.lock"]) {
				expect(call).toContain("sandbox --bind-try\nsandbox " + home + "/.codex/" + file + "\n");
			}
			const prompt = call.slice(call.indexOf("stdin text:\n") + "stdin text:\n".length);
			expect(prompt).toMatch(new RegExp("^You are reviewing code changes made by another engineer: commit " + commit + " \\(HEAD\\) in this repository\\."));
			expect(prompt).toContain(await readFile(join(PROMPTS, focus + ".md"), "utf8"));
			expect(prompt.endsWith(await readFile(join(PROMPTS, "common.md"), "utf8"))).toBe(true);
			expect(await readFile(review_path(reviewer, commit), "utf8")).toBe("review by " + reviewer + "\n");
			expect(await readFile(review_path(reviewer, commit) + ".log", "utf8")).toBe("transcript of " + reviewer + "\n");
		}
		for (const model of CLAUDE_REVIEWERS) {
			const call = await call_of(model);
			expect(call).toContain("stdin /dev/null\n");
			for (const option of ["--unshare-pid", "--tmpfs\nsandbox " + home, "--tmpfs\nsandbox /tmp", "--bind-try\nsandbox " + home + "/.claude\nsandbox " + home + "/.claude"]) {
				expect(call).toContain("sandbox " + option + "\n");
			}
			// The reviewer's sessions go to a directory of this run's own
			expect(call).toMatch(new RegExp("\nsandbox --bind\nsandbox [^\n]*/" + model + "/" + commit + "\\.transcript/review-commits\\.\\w+\nsandbox " + home + "/\\.claude/projects\n"));
			expect(call).not.toContain("sandbox " + home + "/.codex");
			expect(call).toContain("arg --model\narg " + model + "\narg --fallback-model\narg " + CLAUDE_FALLBACK_MODEL + "\n");
			const settings = { env: { CLAUDE_CODE_SUBAGENT_MODEL: model }, modelSettings: { [CLAUDE_FALLBACK_MODEL]: { maxEffortLevel: CLAUDE_FALLBACK_EFFORT } } };
			expect(call).toContain("arg --settings\narg " + JSON.stringify(settings) + "\n");
			expect(call).toContain("arg --effort\narg xhigh\n");
			expect(call).toContain("arg /code-review xhigh commit " + commit + "\n");
		}
		for (const [reviewer, model, focus] of AGY_TRIPLES) {
			const call = await call_of(reviewer);
			expect(call).toContain("arg --model\narg " + model + "\n");
			expect(call).toContain("arg --output-format\narg json\n");
			const settings = JSON.parse(/^arg --settings\narg (.*)$/m.exec(call)![1]!);
			expect(settings).toMatchObject({ agentMode: "", toolPermission: "proceed-in-sandbox", enableTerminalSandbox: true });
			// In the sandbox that agy runs commands in, git needs the objects that the clone borrows
			expect(settings.permissions.allow).toEqual(expect.arrayContaining(["read_file(" + home + ")", "read_file(" + repo + "/.git/objects)"]));
			for (const option of ["--unshare-pid", "--tmpfs\nsandbox " + home, "--tmpfs\nsandbox /tmp", "--setenv\nsandbox AGY_CLI_FORCE_FILE_TOKEN_STORAGE\nsandbox 1", "--ro-bind-try\nsandbox " + home + "/.gemini/antigravity-cli/antigravity-oauth-token-unified"]) {
				expect(call).toContain("sandbox " + option + "\n");
			}
			const prompt = call.slice(call.indexOf("stdin text:\n") + "stdin text:\n".length);
			expect(prompt).toMatch(new RegExp("^You are reviewing code changes made by another engineer: commit " + commit + " \\(HEAD\\) in this repository\\."));
			expect(prompt).toContain(await readFile(join(PROMPTS, focus + ".md"), "utf8"));
			expect(prompt).toContain(await readFile(join(PROMPTS, "common.md"), "utf8") + "\nYour shell commands run in a sandbox that can't access the network. Its `hostname` is `sandbox`, but this machine is `" + hostname() + "`: where AGENTS.md says to check what `hostname` outputs, go by that name.");
			expect(await readFile(review_path(reviewer, commit), "utf8")).toBe("review by " + reviewer + "\n");
			expect(await readFile(review_path(reviewer, commit) + ".log", "utf8")).toBe("transcript of " + reviewer + "\n");
		}
		expect(await readdir(tmp)).toEqual([]);
	});

	it("shows every reviewer the copy of a current AGENTS.md for agents that review commits, which git doesn't count as a change", async () => {
		const { rendered } = await regenerate("<!-- clank-right\n-->\n");
		await writeFile(join(repo, AGENTS_MD), rendered);
		await git(repo, "add", AGENTS_MD);
		await git(repo, "commit", "--quiet", "--message", "Add AGENTS.md");
		const result = review_commits([...EVERY_EXTRA, "HEAD"]);
		expect(result.stderr).toBe("");
		expect(result.status).toBe(0);
		for (const reviewer of REVIEWERS) {
			const call = await call_of(reviewer);
			expect(call).toContain("agents line 3: # This copy is for an agent that reviews commits");
			expect(call).toContain("status \n");
		}
	});

	it("shows every reviewer AGENTS.md as committed when the template doesn't make it, and says so", async () => {
		await writeFile(join(repo, AGENTS_MD), "<!-- clank-right\n# old\n-->\n\n# Project map\n");
		await git(repo, "add", AGENTS_MD);
		await git(repo, "commit", "--quiet", "--message", "Add AGENTS.md");
		const result = review_commits([...EVERY_EXTRA, "HEAD"]);
		expect(result.stderr).toContain("AGENTS.md at HEAD isn't what the template makes of it");
		expect(result.stderr).toContain("review-commits: so the reviewers get AGENTS.md as committed\n");
		expect(result.status).toBe(0);
		for (const reviewer of REVIEWERS) {
			expect(await call_of(reviewer)).toContain("agents line 3: -->\n");
		}
	});

	it("shows every reviewer, without a word, an AGENTS.md that clank-right doesn't manage", async () => {
		await writeFile(join(repo, AGENTS_MD), "# Notes\n\nhand-written\n");
		await git(repo, "add", AGENTS_MD);
		await git(repo, "commit", "--quiet", "--message", "Add AGENTS.md");
		const result = review_commits([...EVERY_EXTRA, "HEAD"]);
		expect(result.stderr).toBe("");
		expect(result.status).toBe(0);
		for (const reviewer of REVIEWERS) {
			expect(await call_of(reviewer)).toContain("agents line 3: hand-written\n");
		}
		expect(await readdir(tmp)).toEqual([]);
	});

	it("leaves out every optional reviewer that no --extra names, and changes nothing for an --extra that names a reviewer that isn't optional", async () => {
		const commit = await git(repo, "rev-parse", "HEAD");
		const result = review_commits(["--extra", DEFAULT_WORD, "HEAD"]);
		expect(result.stderr).toBe("");
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("review-commits: started " + (REVIEWERS.length - OPTIONAL_WORDS.length) + " reviews of " + commit + " in ");
		expect((await readdir(calls)).toSorted()).toEqual(REVIEWERS.filter((reviewer) => !OPTIONAL_WORDS.includes(reviewer)).toSorted());
		for (const reviewer of OPTIONAL_WORDS) {
			expect(result.stdout).not.toContain("=== " + reviewer + " ");
		}
	});

	it.each([
		[["openai"], CODEX_WORDS],
		[["anthropic"], CLAUDE_REVIEWERS],
		[["google"], AGY_WORDS],
		[["google", "anthropic"], [...CLAUDE_REVIEWERS, ...AGY_WORDS]],
		[PROVIDERS, REVIEWERS],
	])("runs only the reviewers of the providers %j in the header of AGENTS.md, committed or not, though every optional reviewer is named by an --extra", async (providers, reviewers) => {
		await writeFile(join(repo, AGENTS_MD), "<!-- clank-right\nproviders = " + JSON.stringify(providers) + "\n-->\n");
		const result = review_commits([...EVERY_EXTRA, "HEAD"]);
		expect(result.stderr).toBe("");
		expect(result.status).toBe(0);
		expect((await readdir(calls)).toSorted()).toEqual(reviewers.toSorted());
	});

	it("refuses to run with status 2, starting no reviewer, when it can't read the providers in the header of AGENTS.md", async () => {
		await writeFile(join(repo, AGENTS_MD), "<!-- clank-right\nproviders = [\"agy\"]\n-->\n");
		const result = review_commits(["HEAD"]);
		expect(result.stderr).toContain("`providers` must be one of");
		expect(result.stderr).toContain("review-commits: can't tell which providers may review this repository, so nothing reviews it\n");
		expect(result.status).toBe(2);
		expect(await readdir(calls)).toEqual([]);
		expect(await readdir(tmp)).toEqual([]);
	});

	it.each([
		["a codex reviewer's model without its focus", [CODEX_TRIPLES[0]![1]], ["review-commits: --extra got names that no reviewer has: " + CODEX_TRIPLES[0]![1] + "; the reviewers are: " + REVIEWERS.join(" ") + ". If AGENTS.md gave this command, ask the user to fix reviewers_extra in its header"]],
		["two words that no reviewer has, among reviewers' words", ["gpt-x:general", CLAUDE_REVIEWERS[0]!, CODEX_WORDS[0]!, "gpt-y:general"], ["review-commits: --extra got names that no reviewer has: gpt-x:general gpt-y:general; the reviewers are: "]],
	])("refuses with status 2, starting no reviewer, when --extra names %s", async (_, extras, messages) => {
		const result = review_commits([...extras.flatMap((extra) => ["--extra", extra]), "HEAD"]);
		for (const message of messages) {
			expect(result.stderr).toContain(message);
		}
		expect(result.status).toBe(2);
		expect(await readdir(calls)).toEqual([]);
		expect(await readdir(tmp)).toEqual([]);
	});

	it("reviews the commits after BASE up to and including LAST, as BASE..LAST", async () => {
		const base = await git(repo, "rev-parse", "HEAD~2");
		const last = await git(repo, "rev-parse", "HEAD");
		const name = base + ".." + last;
		const result = review_commits([...EVERY_EXTRA, "HEAD~2..HEAD"]);
		expect(result.status).toBe(0);
		for (const reviewer of REVIEWERS) {
			expect(await call_of(reviewer)).toContain("head " + last + "\n");
			expect(await readFile(review_path(reviewer, name), "utf8")).toContain("review by " + reviewer + "\n");
		}
		for (const reviewer of [...CODEX_WORDS, ...AGY_WORDS]) {
			expect(await call_of(reviewer)).toContain("stdin text:\nYou are reviewing code changes made by another engineer: the commits after " + base + " up to and including " + last + " (HEAD) in this repository.");
		}
		for (const model of CLAUDE_REVIEWERS) {
			expect(await call_of(model)).toContain("arg /code-review xhigh commits " + name + "\n");
		}
	});

	it.each([CODEX_WORDS[0]!, AGY_WORDS[0]!])("prints every review and the end of the log of %s, which failed, then exits with status 1", async (failing) => {
		const commit = await git(repo, "rev-parse", "HEAD");
		const result = review_commits([...EVERY_EXTRA, "HEAD"], failing);
		expect(result.status).toBe(1);
		expect(result.stdout).toContain(
			"=== " + failing + " (exit status 1): " + review_path(failing, commit) + "\n" +
			"review by " + failing + "\n" +
			"--- the end of its log, " + review_path(failing, commit) + ".log:\n" +
			"transcript of " + failing + "\n",
		);
		for (const reviewer of REVIEWERS) {
			expect(result.stdout).toContain("review by " + reviewer + "\n");
		}
		expect(await readdir(tmp)).toEqual([]);
	});

	it.each([
		["OpenAI's wording", "content was", "that review succeeds", "", 0],
		["Codex's wording", "request has been", "that review succeeds", "", 0],
		["OpenAI's wording", "content was", "that review fails, without starting another one", CODEX_WORDS.at(-1)!, 1],
	])("has codex_refusal_model review with Daybreak on where OpenAI refused a codex reviewer's review, in %s (%s), and prints that review when %s", async (_, wording, __, failing, status) => {
		const refused = CODEX_WORDS.at(-1)!;
		const commit = await git(repo, "rev-parse", "HEAD");
		const path = review_path(refused, commit);
		const error = "ERROR: This " + wording + " flagged for possible cybersecurity risk. If\ntokens used\n1,234";
		// The log of an earlier run, which this run replaces
		await mkdir(join(path, ".."), { recursive: true });
		await writeFile(path + ".log", "earlier\n");
		const result = review_commits([...EVERY_EXTRA, "HEAD"], failing, { FAKE_STOPPED: refused, FAKE_ERROR: error });
		expect(result.stderr).toBe("");
		expect(result.status).toBe(status);
		const notice = "\nreview-commits: OpenAI refused " + refused + " (cybersecurity), trying again with " + CODEX_REFUSAL_MODEL + " -c daybreak=true\n";
		expect(result.stdout.split(notice).length).toBe(2);
		expect(result.stdout.split("\n=== " + refused).length).toBe(2);
		expect(result.stdout).toContain("\n=== " + refused + " (by " + CODEX_REFUSAL_MODEL + ") (exit status " + status + "): " + path + "\nreview by " + refused + "\n");
		for (const reviewer of REVIEWERS) {
			expect(result.stdout).toContain("review by " + reviewer + "\n");
		}
		const call = await call_of(refused);
		expect(call).toContain("arg exec\narg --color\narg never\narg -c\narg daybreak=true\narg -c\narg model=" + CODEX_REFUSAL_MODEL + "\n");
		const prompt = call.slice(call.indexOf("stdin text:\n") + "stdin text:\n".length);
		expect(prompt.startsWith("You are reviewing code changes made by another engineer: commit " + commit + " (HEAD) in this repository.")).toBe(true);
		expect(prompt).toContain(await readFile(join(PROMPTS, CODEX_TRIPLES.at(-1)![2] + ".md"), "utf8"));
		expect(prompt.endsWith(await readFile(join(PROMPTS, "common.md"), "utf8"))).toBe(true);
		const transcript = "transcript of " + refused + "\n";
		expect(await readFile(path + ".log", "utf8")).toBe(transcript + error + "\n" + transcript);
		expect(await readdir(tmp)).toEqual([]);
	});

	it("counts a codex reviewer as failed, without a second review, when its log only quotes a refusal before another error", async () => {
		const stopped = CODEX_WORDS.at(-1)!;
		const error = "ERROR: This content was flagged for possible cybersecurity risk. If\nend of the quoted file\nERROR: You've hit your usage limit.\ntokens used\n1,234";
		const result = review_commits([...EVERY_EXTRA, "HEAD"], "", { FAKE_STOPPED: stopped, FAKE_ERROR: error });
		expect(result.status).toBe(1);
		expect(result.stdout).not.toContain("trying again with");
		expect(result.stdout).toContain("\n=== " + stopped + " (exit status 1): ");
		expect(await call_of(stopped)).toContain("arg daybreak=false\n");
	});

	it.each([
		["says that it denied a command", JSON.stringify({ status: "SUCCESS", response: "I will run", denied_actions: [{ action: "command" }] }), "agy ended the review early: {"],
		["says that it didn't succeed", JSON.stringify({ status: "ERROR", response: "I will run" }), "agy ended the review early: {"],
		["didn't get any text from the model", JSON.stringify({ status: "SUCCESS", response: "" }), "agy ended the review early: {"],
		["doesn't print anything", "", ""],
	])("counts an agy reviewer as failed when agy exits with status 0 but %s", async (_, stdout, message) => {
		const commit = await git(repo, "rev-parse", "HEAD");
		const result = review_commits([...EVERY_EXTRA, "HEAD"], "", { FAKE_AGY_STDOUT: stdout });
		expect(result.status).toBe(1);
		for (const reviewer of AGY_WORDS) {
			expect(result.stdout).toMatch(new RegExp("=== " + reviewer + " \\(exit status [1-9]"));
			expect(await readFile(review_path(reviewer, commit) + ".log", "utf8")).toContain(message);
		}
		for (const reviewer of REVIEWERS.filter((word) => !AGY_WORDS.includes(word))) {
			expect(result.stdout).toContain("=== " + reviewer + " (exit status 0)");
		}
	});

	it("prints each review as soon as its reviewer exits, then names the reviewers whose reviews aren't printed yet", async () => {
		const commit = await git(repo, "rev-parse", "HEAD");
		// The two reviewers that review-commits starts first; this test makes them exit last, the second one before the first one
		const [first, second] = REVIEWERS;
		A(first);
		A(second);
		const holds = join(root, "holds");
		await mkdir(holds);
		await writeFile(join(holds, first), "");
		await writeFile(join(holds, second), "");
		const script = spawn(SCRIPT, [...EVERY_EXTRA, "HEAD"], { cwd: repo, env: script_env({ FAKE_HOLDS: holds }) });
		let stdout = "";
		let stderr = "";
		script.stdout.setEncoding("utf8").on("data", (chunk: string) => {
			stdout += chunk;
		});
		script.stderr.setEncoding("utf8").on("data", (chunk: string) => {
			stderr += chunk;
		});
		// "close" comes after all of the output, unlike "exit"
		const exit_status = new Promise<number | null>((resolve) => {
			script.on("close", (code) => {
				resolve(code);
			});
		});
		try {
			await until(() => stdout.includes("\nreview-commits: waiting for the reviews of: " + first + " " + second + "\n"), "every other review is printed");
			for (const reviewer of REVIEWERS) {
				expect(stdout.includes("review by " + reviewer + "\n")).toBe(reviewer !== first && reviewer !== second);
			}
			await rm(join(holds, second));
			await until(() => stdout.includes("\nreview-commits: waiting for the reviews of: " + first + "\n"), "the review by " + second + " is printed");
			expect(stdout).toContain("review by " + second + "\n");
			expect(stdout).not.toContain("review by " + first + "\n");
		} finally {
			// So that every held reviewer exits, and review-commits with them, before afterEach deletes the test's directory, even if the test fails
			await rm(holds, { recursive: true, force: true });
			await exit_status;
		}
		expect(await exit_status).toBe(0);
		expect(stderr).toBe("");
		expect(stdout.endsWith("\n=== " + first + " (exit status 0): " + review_path(first, commit) + "\nreview by " + first + "\n")).toBe(true);
	});

	it("on SIGTERM, stops every reviewer and what it started, deletes the clone, and exits with status 143", async () => {
		const script = spawn(SCRIPT, [...EVERY_EXTRA, "HEAD"], { cwd: repo, env: script_env({ FAKE_HANG: "1" }), stdio: "ignore" });
		const exit_status = new Promise<number | null>((resolve) => {
			script.on("exit", (code) => {
				resolve(code);
			});
		});
		await until(async () => (await readdir(calls)).filter((file) => !file.startsWith(".")).length === REVIEWERS.length, "every reviewer has started");
		script.kill("SIGTERM");
		expect(await exit_status).toBe(143);
		expect(await readdir(tmp)).toEqual([]);
		for (const reviewer of REVIEWERS) {
			const child = /^child (\d+)$/m.exec(await call_of(reviewer));
			A(child !== null, "the fake reviewer for " + reviewer + " must have started a sleep");
			// A killed `sleep` exists as a zombie until its new parent reaps it
			await until(() => !exists(Number(child[1])), "the sleep of " + reviewer + " has exited");
		}
	});

	it.each([
		["bwrap", []],
		["jq", ["bwrap"]],
	])("refuses to run with status 2 when %s is not on PATH", async (missing, present) => {
		const bare_bin = join(root, "bare-bin");
		await mkdir(bare_bin);
		for (const name of present) {
			await symlink(join(fake_bin, name), join(bare_bin, name));
		}
		// The script's `#!/usr/bin/env bash` wouldn't find bash on that PATH
		const bash = execFileSync("bash", ["-c", "echo \"$BASH\""], { encoding: "utf8" }).trim();
		const result = spawnSync(bash, [SCRIPT, "HEAD"], { cwd: repo, encoding: "utf8", env: { ...script_env(), PATH: bare_bin }, timeout: 3_000 });
		expect(result.stderr).toContain("review-commits: " + missing + " is not on PATH");
		expect(result.status).toBe(2);
	});

	it.each([
		["bash is too old", (script: string) => script.replace("< 503 ))", "< 99999 ))"), "this is bash " + execFileSync("bash", ["-c", "echo $BASH_VERSION"], { encoding: "utf8" }).trim() + ", but"],
		["a codex reviewer isn't MODEL:FOCUS", (script: string) => script.replace(/^codex_reviewers=\(\S+/m, "codex_reviewers=(gpt-x"), "a codex or agy reviewer must be MODEL:FOCUS, not gpt-x\n"],
		["an agy reviewer isn't MODEL:FOCUS", (script: string) => script.replace(/^agy_reviewers=\([^\s)]+/m, "agy_reviewers=(gemini-x"), "a codex or agy reviewer must be MODEL:FOCUS, not gemini-x\n"],
		["a reviewer is listed twice", (script: string) => script.replace(/^claude_reviewers=\(/m, "claude_reviewers=(" + CLAUDE_REVIEWERS[0] + " "), "reviewers " + CLAUDE_REVIEWERS[0] + " and " + CLAUDE_REVIEWERS[0] + " would both save their reviews in ~/.ai-code-reviews/" + CLAUDE_REVIEWERS[0] + "\n"],
		["two reviewers' words differ only in `:` and `+`", (script: string) => script.replace(/^claude_reviewers=\(/m, "claude_reviewers=(" + CODEX_WORDS[0]!.replace(":", "+") + " "), "reviewers " + CODEX_WORDS[0] + " and " + CODEX_WORDS[0]!.replace(":", "+") + " would both save their reviews in ~/.ai-code-reviews/" + CODEX_WORDS[0]!.replace(":", "+") + "\n"],
		["a focus has no prompt", (script: string) => script.replace(/^codex_reviewers=\(\S+/m, "codex_reviewers=(gpt-x:nonexistent"), "no prompt $ROOT/clank-right/bin/../review-prompts/nonexistent.md\n"],
		["common.md is missing", (script: string) => script, "no prompt $ROOT/clank-right/bin/../review-prompts/common.md\n"],
		["optional_reviewers has a word that no reviewer has", (script: string) => script.replace(/^optional_reviewers=\(/m, "optional_reviewers=(gpt-x:general "), "optional_reviewers has gpt-x:general, which is not a word of codex_reviewers, claude_reviewers or agy_reviewers\n"],
		["claude_fallback_effort isn't a level", (script: string) => script.replace(/^claude_fallback_effort=.*$/m, "claude_fallback_effort=highest"), "claude_fallback_effort must be low, medium or high, not highest\n"],
		["claude_fallback_effort is a level that would cap nothing", (script: string) => script.replace(/^claude_fallback_effort=.*$/m, "claude_fallback_effort=max"), "claude_fallback_effort must be low, medium or high, not max\n"],
		["every reviewer is optional", (script: string) => script.replace(/^optional_reviewers=\(.*$/m, "optional_reviewers=(" + REVIEWERS.join(" ") + ")"), "nothing would review HEAD: every reviewer is either optional and not named by an --extra, or of a provider that isn't in `providers` in the header of AGENTS.md\n"],
	])("refuses to run with status 2, starting no reviewer, when %s", async (description, edit, message) => {
		// A copy of the script, edited, that finds review-prompts/ next to its bin/: the real one, or a copy without common.md
		const bin = join(root, "clank-right", "bin");
		await mkdir(bin, { recursive: true });
		if (description === "common.md is missing") {
			await cp(PROMPTS, join(root, "clank-right", "review-prompts"), { recursive: true });
			await rm(join(root, "clank-right", "review-prompts", "common.md"));
		} else {
			await symlink(PROMPTS, join(root, "clank-right", "review-prompts"));
		}
		await writeFile(join(bin, "review-commits"), edit(SCRIPT_TEXT));
		await chmod(join(bin, "review-commits"), 0o755);
		const result = spawnSync(join(bin, "review-commits"), ["HEAD"], { cwd: repo, encoding: "utf8", env: script_env(), timeout: 3_000 });
		expect(result.stderr).toContain("review-commits: " + message.replace("$ROOT", root));
		expect(result.status).toBe(2);
		expect(await readdir(calls)).toEqual([]);
		expect(await readdir(tmp)).toEqual([]);
	});

	it.skipIf(!REAL_BWRAP_WORKS).each([
		["the repository is in the directory that holds the clone", false],
		["the repository borrows its objects from another one", true],
	])("lets every reviewer read the commits when %s", async (_, borrowing) => {
		const home_bin = join(home, "bin");
		await mkdir(home_bin);
		for (const name of ["codex", "claude"]) {
			await writeFile(join(home_bin, name), "#!/usr/bin/env bash\necho \"subject $(git log -1 --format=%s)\"\n");
			await chmod(join(home_bin, name), 0o755);
		}
		await writeFile(join(home_bin, "agy"), "#!/usr/bin/env bash\ngit log -1 --format='subject %s' | jq -Rs '{status: \"SUCCESS\", response: rtrimstr(\"\\n\")}'\n");
		await chmod(join(home_bin, "agy"), 0o755);
		let reviewed = repo;
		if (borrowing) {
			reviewed = join(root, "borrower");
			execFileSync("git", ["clone", "--quiet", "--shared", repo, reviewed]);
		}
		const commit = await git(reviewed, "rev-parse", "HEAD");
		// With TMPDIR at the test's directory, the sandbox hides the directory that holds the repository too
		const env = { ...script_env(), PATH: home_bin + ":" + process.env["PATH"], ...(borrowing ? {} : { TMPDIR: root }) };
		const result = spawnSync(SCRIPT, [...EVERY_EXTRA, "HEAD"], { cwd: reviewed, encoding: "utf8", env, timeout: 10_000 });
		expect(result.status).toBe(0);
		for (const reviewer of REVIEWERS) {
			expect(await readFile(review_path(reviewer, commit), "utf8")).toBe("subject Commit 3\n");
		}
	});

	it.skipIf(!REAL_BWRAP_WORKS)("hides other reviews, transcripts, files in /tmp and other processes from every reviewer", async () => {
		// PATH dirs in the home directory are visible in the sandbox, so the probes go there
		const home_bin = join(home, "bin");
		await mkdir(home_bin);
		await writeFile(join(home_bin, "codex"), PROBE_CODEX);
		await writeFile(join(home_bin, "claude"), PROBE_CLAUDE);
		await writeFile(join(home_bin, "agy"), PROBE_AGY);
		const settings = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "bash \"$HOME/hooks/firewall\" --strict" }, { type: "command", command: "~/top-hook" }] }] }, permissions: { deny: ["~/.codex/auth.json", "~/.gemini/config/config.json"] } };
		for (const [file, text] of [
			[".ai-code-reviews/m/old", "old review"], [".codex/sessions/s.jsonl", "transcript"], [".codex/auth.json", "token"], [".codex/config.toml", "x = 1"],
			[".claude/projects/p/s.jsonl", "transcript"], [".claude/sessions/1.json", "session"], [".claude/history.jsonl", "prompts"], [".claude/.credentials.json", "claude token"],
			[".claude/settings.json", JSON.stringify(settings)], ["hooks/firewall", "#!/bin/sh"], ["hooks/other", "other"], ["top-hook", "#!/bin/sh"], [".config/claude-outbound-firewall/blocked-strings", "name"], [".config/gh/hosts.yml", "secret"],
			[".gemini/antigravity-cli/antigravity-oauth-token-unified", "agy token"], [".gemini/antigravity-cli/antigravity-oauth-token-unified-session", ""],
			[".gemini/antigravity-cli/brain/old/transcript.jsonl", "transcript"], [".gemini/config/config.json", "{}"],
			[".claude/.oauth_refresh.lock/held", ""], ["dotfiles/commands/review.md", "cmd"], ["dotfiles/todos/t.json", "todo"],
		] as const) {
			await mkdir(join(home, file, ".."), { recursive: true });
			await writeFile(join(home, file), text);
		}
		for (const file of ["bin/codex", "bin/claude", "bin/agy", "hooks/firewall", "top-hook"]) {
			await chmod(join(home, file), 0o755);
		}
		// Links like those that home-manager or a dotfiles repository makes: one to an entry that the reviewer sees, one to an entry that it doesn't
		await symlink(join(home, "dotfiles/commands"), join(home, ".claude/commands"));
		await symlink(join(home, "dotfiles/todos"), join(home, ".claude/todos"));
		const commit = await git(repo, "rev-parse", "HEAD");
		const result = spawnSync(SCRIPT, [...EVERY_EXTRA, "HEAD"], { cwd: repo, encoding: "utf8", env: { ...script_env(), PATH: home_bin + ":" + process.env["PATH"] }, timeout: 10_000 });
		expect(result.status).toBe(0);
		for (const reviewer of CODEX_WORDS) {
			const review = await readFile(review_path(reviewer, commit), "utf8");
			// The home directory has only the PATH dirs in it, codex's own files, and the directories of claude and agy, empty
			expect(review).toContain("home ./.claude ./.codex ./.codex/auth.json ./.codex/auth.lock ./.codex/config.toml ./.gemini ./bin ./bin/agy ./bin/claude ./bin/codex \n");
			// Of the test's directory in /tmp, only the clone's directory and the objects that it borrows are there
			expect(review).toContain("root home repo tmp \n");
			expect(review).not.toContain("calls");
			expect(review).toContain("head " + commit + "\n");
			expect(review).toContain("auth token\n");
			expect(review).toContain("prompt You are reviewing code changes made by another engineer: commit " + commit);
			const processes = /^processes (\d+)$/m.exec(review);
			A(processes !== null, "the probe must count the processes it sees");
			A.lte(Number(processes[1]), 10);
		}
		for (const model of CLAUDE_REVIEWERS) {
			const review = await readFile(review_path(model, commit), "utf8");
			// Outside ~/.claude, the home directory has only the directories of codex and agy, empty; the PATH dirs; the hook scripts, without
			// their neighbors; claude_hook_files; the target of the link to commands; and the target of the link to todos, empty
			expect(review).toContain("home ./.claude ./.codex ./.config ./.config/claude-outbound-firewall ./.config/claude-outbound-firewall/blocked-strings ./.gemini ./bin ./bin/agy ./bin/claude ./bin/codex ./dotfiles ./dotfiles/commands ./dotfiles/commands/review.md ./dotfiles/todos ./hooks ./hooks/firewall ./top-hook \n");
			// In ~/.claude, other files can't be read, and other directories are empty; the refresh lock is the real one
			expect(review).toContain("claude ./.credentials.json ./.oauth_refresh.lock ./.oauth_refresh.lock/held ./commands ./history.jsonl ./projects ./sessions ./settings.json ./todos \n");
			expect(review).toContain("history unreadable\n");
			expect(review).toContain("command cmd\n");
			expect(review).toContain("todo unreadable\n");
			expect(review).toContain("login claude token\n");
			const processes = /^processes (\d+)$/m.exec(review);
			A(processes !== null, "the probe must count the processes it sees");
			A.lte(Number(processes[1]), 10);
			const runs = await readdir(review_path(model, commit) + ".transcript");
			expect(runs).toHaveLength(1);
			expect(await readFile(join(review_path(model, commit) + ".transcript", runs[0]!, "p/s.jsonl"), "utf8")).toBe("own session\n");
		}
		for (const reviewer of AGY_WORDS) {
			const review = await readFile(review_path(reviewer, commit), "utf8");
			// The home directory has only the PATH dirs in it, agy's login and an empty brain/, and the directories of claude and codex, empty
			const agy_files = ["", "/antigravity-oauth-token-unified", "/antigravity-oauth-token-unified-session", "/brain"].map((file) => "./.gemini/antigravity-cli" + file).join(" ");
			expect(review).toContain("home ./.claude ./.codex ./.gemini " + agy_files + " ./bin ./bin/agy ./bin/claude ./bin/codex \n");
			expect(review).toContain("login agy token\nlogin is read-only\n");
			const processes = /^processes (\d+)$/m.exec(review);
			A(processes !== null, "the probe must count the processes it sees");
			A.lte(Number(processes[1]), 10);
			const runs = await readdir(review_path(reviewer, commit) + ".transcript");
			expect(runs).toHaveLength(1);
			expect(await readFile(join(review_path(reviewer, commit) + ".transcript", runs[0]!, "id/transcript.jsonl"), "utf8")).toBe("own transcript\n");
		}
		// The lock that claude makes in its directory is in the real one, which every claude shares
		expect(await readdir(join(home, ".claude", ".refresh.lock"))).toEqual([]);
		expect(await readFile(join(home, ".claude/projects/p/s.jsonl"), "utf8")).toBe("transcript");
	});

	it.each([
		[[]],
		[["HEAD", "HEAD~1"]],
		[["nonexistent"]],
		[["HEAD~2...HEAD"]],
		[["HEAD..HEAD~1"]],
		[["HEAD..HEAD"]],
		[["..HEAD"]],
		[["--extra"]],
		[["--extra", "", "HEAD"]],
		[["--extra", CLAUDE_REVIEWERS[0]!]],
		[["HEAD", "--extra", CLAUDE_REVIEWERS[0]!]],
		[["--skip", CLAUDE_REVIEWERS[0]!, "HEAD"]],
	])("refuses the arguments %j with status 2, starting no reviewer", async (args: string[]) => {
		const result = review_commits(args);
		expect(result.status).toBe(2);
		expect(result.stderr).toContain("Usage: review-commits [--extra REVIEWER]... COMMIT, or review-commits [--extra REVIEWER]... BASE..LAST\n");
		expect(await readdir(calls)).toEqual([]);
		expect(await readdir(tmp)).toEqual([]);
	});
});

it("names the same models for asking Astra in AGENTS.md as in review-commits", async () => {
	const text = await render({ options_text: "", options: DEFAULT_OPTIONS, project_sections: [], web_design_body: "", in_code_review: false });
	const [, astra_model] = CODEX_TRIPLES[0]!;
	expect(text).toContain("\tcodex exec -c model=\"" + astra_model + "\" ");
	expect(text).toContain("`-c model=\"" + CODEX_REFUSAL_MODEL + "\" -c daybreak=true` in place of `-c model=\"" + astra_model + "\"`");
});

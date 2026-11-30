import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { A } from "ayy";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = join(import.meta.dirname, "..", "bin", "rejoin");

/**
 * The command that the tests run through rejoin, as `sh -c HELD sh COUNT HOLD`:
 * appends a line to the file COUNT, so that COUNT tells how many times it ran,
 * prints "held" to stdout and "to stderr" to stderr, waits while the file HOLD
 * exists, then prints "done".
 */
const HELD = 'echo run >> "$1"; echo held; echo to stderr >&2; while [ -e "$2" ]; do sleep 0.02; done; echo done';

/** The test's directory, which holds every path below. */
let root: string;
/** The XDG_STATE_HOME of rejoin, so its jobs go to `state`/rejoin. */
let state: string;
/** The directory that rejoin runs in. */
let work: string;
/** The file that HELD appends a line to each time it runs. */
let count: string;
/** The file that HELD waits on while it exists. */
let hold: string;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "clank-right-rejoin-"));
	state = join(root, "state");
	work = join(root, "work");
	count = join(root, "count");
	hold = join(root, "hold");
	await mkdir(work);
	await writeFile(hold, "");
});

afterEach(async () => {
	try {
		// So that every job ends before its directory goes, even if the test failed
		await rm(hold, { force: true });
		await until(async () => (await jobs()).every((job) => job.pid !== "" && !group_exists(Number(job.pid))), "every job has ended");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

/** The arguments for rejoin that run HELD. */
function held_args(): string[] {
	return ["sh", "-c", HELD, "sh", count, hold];
}

/**
 * @param args The arguments for rejoin.
 * @param cwd The directory to run it in.
 * @returns The exit status and output of rejoin, run to completion.
 */
function rejoin(args: string[], cwd = work): { status: number | null; stdout: string; stderr: string } {
	// A test can't time out while spawnSync blocks, so spawnSync has a timeout of its own
	const result = spawnSync(SCRIPT, args, { cwd, encoding: "utf8", env: { ...process.env, XDG_STATE_HOME: state }, timeout: 5_000 });
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** A rejoin that runs in the background. */
interface Running {
	/** Its process ID, which is also the ID of its process group. */
	pid: number;
	/** What it printed to stdout so far. */
	stdout: () => string;
	/** What it printed to stderr so far. */
	stderr: () => string;
	/** Its exit status (null if a signal killed it), after all of its output. */
	closed: Promise<number | null>;
}

/**
 * @param args The arguments for rejoin.
 * @param cwd The directory to run it in.
 * @returns The rejoin, started in a process group of its own.
 */
function start(args: string[], cwd = work): Running {
	const child = spawn(SCRIPT, args, { cwd, env: { ...process.env, XDG_STATE_HOME: state }, detached: true });
	A(child.pid !== undefined, "rejoin must start");
	let stdout = "";
	let stderr = "";
	child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
		stdout += chunk;
	});
	child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
		stderr += chunk;
	});
	// "close" comes after all of the output, unlike "exit"
	const closed = new Promise<number | null>((resolve) => {
		child.on("close", (code) => {
			resolve(code);
		});
	});
	return { pid: child.pid, stdout: () => stdout, stderr: () => stderr, closed };
}

/**
 * Checks `condition` every 20 ms until it holds.
 *
 * @param condition What to wait for.
 * @param what Describes `condition`, for the error if it never holds.
 * @throws Error if `condition` doesn't hold within 3 seconds, which is less than a test may take.
 */
async function until(condition: () => boolean | Promise<boolean>, what: string): Promise<void> {
	const deadline = Date.now() + 3_000;
	while (!(await condition())) {
		if (Date.now() > deadline) {
			throw new Error("timed out waiting until " + what);
		}
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

/**
 * @param pgid A process group ID.
 * @returns Whether a process (or a zombie not yet reaped) is in that group.
 */
function group_exists(pgid: number): boolean {
	try {
		process.kill(-pgid, 0);
		return true;
	} catch {
		return false;
	}
}

/** A job in `state`/rejoin. */
interface Job {
	dir: string;
	/** What its file `pid` holds, maybe "". */
	pid: string;
	/** What its file `status` holds, maybe "". */
	status: string;
}

/**
 * @returns Each job in `state`/rejoin, except any that a rejoin deletes meanwhile.
 */
async function jobs(): Promise<Job[]> {
	let names: string[];
	try {
		names = await readdir(join(state, "rejoin"));
	} catch {
		return [];
	}
	const all = await Promise.all(
		names.map(async (name) => {
			const dir = join(state, "rejoin", name);
			try {
				return {
					dir,
					pid:    (await readFile(join(dir, "pid"), "utf8")).trim(),
					status: (await readFile(join(dir, "status"), "utf8")).trim(),
				};
			} catch {
				return undefined;
			}
		}),
	);
	return all.filter((job) => job !== undefined);
}

/**
 * @returns The name of everything in `state`/rejoin: jobs, and anything that a rejoin left behind.
 */
async function entries(): Promise<string[]> {
	try {
		return await readdir(join(state, "rejoin"));
	} catch {
		return [];
	}
}

/**
 * @returns How many times HELD has run.
 */
async function runs(): Promise<number> {
	try {
		return (await readFile(count, "utf8")).split("\n").length - 1;
	} catch {
		return 0;
	}
}

/**
 * @returns The only job, once HELD has started in it.
 */
async function the_held_job(): Promise<Job> {
	await until(async () => (await runs()) === 1 && (await jobs())[0]?.pid !== "", "HELD has started");
	const all = await jobs();
	A.eq(all.length, 1, "exactly one job must exist");
	const [job] = all;
	A(job !== undefined);
	return job;
}

describe("rejoin", () => {
	it("runs COMMAND in the current directory, prints its stdout and stderr, exits with its status, then deletes the job", async () => {
		const result = rejoin(["sh", "-c", "pwd; echo to stderr >&2; exit 3"]);
		expect(result.status).toBe(3);
		// The job's shell gets its directory from getcwd, which resolves symbolic links
		expect(result.stdout).toBe((await realpath(work)) + "\nto stderr\n");
		expect(result.stderr).toMatch(/^rejoin: started the job in /);
		expect(await entries()).toEqual([]);
	});

	it("runs COMMAND as a program, with only the descriptors 0, 1 and 2, even when rejoin has more", () => {
		const fds = spawnSync(SCRIPT, ["sh", "-c", "ls /proc/$$/fd; true"], { cwd: work, encoding: "utf8", env: { ...process.env, XDG_STATE_HOME: state }, stdio: ["pipe", "pipe", "pipe", "pipe"], timeout: 5_000 });
		expect(fds.status).toBe(0);
		expect(fds.stdout).toBe("0\n1\n2\n");
		const builtin = rejoin(["cd", "/"]);
		expect(builtin.status).toBe(127);
		expect(builtin.stdout).toContain("cd");
	});

	it("keeps the job running when rejoin's process group is killed, and the same command rejoins it rather than starting it again", async () => {
		const first = start(held_args());
		await the_held_job();
		process.kill(-first.pid, "SIGKILL");
		expect(await first.closed).toBe(null);

		const second = start(held_args());
		await until(() => second.stderr().includes("rejoin: rejoined the job that started at "), "the second rejoin has rejoined the job");
		await until(() => second.stdout() === "held\nto stderr\n", "the second rejoin has printed the output so far");
		await rm(hold);
		expect(await second.closed).toBe(0);
		expect(second.stdout()).toBe("held\nto stderr\ndone\n");
		expect(await runs()).toBe(1);
		expect(await entries()).toEqual([]);
	});

	it("prints at once the output of a job that ended before any rejoin came for it, then starts the command anew", async () => {
		const first = start(held_args());
		const job = await the_held_job();
		process.kill(-first.pid, "SIGKILL");
		await first.closed;
		await rm(hold);
		await until(async () => (await jobs())[0]?.status === "0", "the job has ended");

		const second = rejoin(held_args());
		expect(second.status).toBe(0);
		expect(second.stdout).toBe("held\nto stderr\ndone\n");
		expect(second.stderr).toMatch(/^rejoin: here is the output of the run that started at [-0-9]+ [:0-9]+, which had ended before this rejoin came; to run the command anew, run it again\n$/);
		expect(await runs()).toBe(1);
		expect(await entries()).toEqual([]);

		const third = rejoin(held_args());
		expect(third.status).toBe(0);
		expect(third.stderr).toContain("rejoin: started the job in " + job.dir + "\n");
		expect(await runs()).toBe(2);
	});

	it("gives every rejoin that waits for the job its output, and runs the command once", async () => {
		const first = start(held_args());
		await the_held_job();
		const second = start(held_args());
		await until(() => second.stderr().includes("rejoin: rejoined the job"), "the second rejoin has rejoined the job");
		await rm(hold);
		for (const waiter of [first, second]) {
			expect(await waiter.closed).toBe(0);
			expect(waiter.stdout()).toBe("held\nto stderr\ndone\n");
		}
		expect(await runs()).toBe(1);
		expect(await entries()).toEqual([]);
	});

	it("gives every one of many rejoins of a quick command, started at once, the command's output and status", async () => {
		// A rejoin that comes after another rejoin's job has ended and gone starts the command anew, so this can't count the runs
		for (let round = 0; round < 20; round++) {
			const waiters = Array.from({ length: 20 }, () => start(["sh", "-c", "echo quick; exit 7"]));
			for (const waiter of waiters) {
				expect(await waiter.closed).toBe(7);
				expect(waiter.stdout()).toBe("quick\n");
			}
		}
		expect(await entries()).toEqual([]);
	});

	it("runs a job of its own for the same command in another directory, and for other arguments", async () => {
		const other = join(root, "other");
		await mkdir(other);
		const waiters = [start(held_args()), start(held_args(), other), start([...held_args(), "extra"])];
		await until(async () => (await runs()) === 3, "every job has started");
		expect(new Set((await jobs()).map((job) => job.dir)).size).toBe(3);
		await rm(hold);
		for (const waiter of waiters) {
			expect(await waiter.closed).toBe(0);
		}
	});

	it("stops the job with the kill command that it prints, and exits with the status that the job records", async () => {
		const waiter = start(held_args());
		const job = await the_held_job();
		await until(() => waiter.stderr().includes("this does: "), "rejoin has said how to stop the job");
		const [, kill, pgid] = /this does: (kill -- -([0-9]+))\n/.exec(waiter.stderr()) ?? [];
		A(kill !== undefined, "rejoin must end a line with a kill command for a process group");
		expect(pgid).toBe(job.pid);
		expect(spawnSync("bash", ["-c", kill]).status).toBe(0);
		expect(await waiter.closed).toBe(143);
		expect(waiter.stdout()).toBe("held\nto stderr\n");
		expect(await entries()).toEqual([]);
	});

	it("exits with status 125, after the output, when something killed the job's shell before it recorded the status", async () => {
		const waiter = start(held_args());
		const job = await the_held_job();
		process.kill(-Number(job.pid), "SIGKILL");
		expect(await waiter.closed).toBe(125);
		expect(waiter.stdout()).toBe("held\nto stderr\n");
		expect(waiter.stderr()).toContain("rejoin: the job ended without recording the exit status of its command, so something killed the job's shell\n");
		expect(await entries()).toEqual([]);
	});

	it("exits with status 125 when it isn't given a COMMAND, or when it fails itself", async () => {
		const result = rejoin([]);
		expect(result.status).toBe(125);
		expect(result.stderr).toBe("rejoin: expected a COMMAND\nUsage: rejoin COMMAND [ARG]...\n");
		// mkdir fails under a file
		await writeFile(join(root, "file"), "");
		const failed = spawnSync(SCRIPT, ["true"], { cwd: work, encoding: "utf8", env: { ...process.env, XDG_STATE_HOME: join(root, "file") }, timeout: 5_000 });
		expect(failed.status).toBe(125);
	});
});

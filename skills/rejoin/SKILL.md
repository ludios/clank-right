---
name: rejoin
description: Run a long command (review-commits, a benchmark, a long build, a test suite) as a job that outlives a reload of the editor window, which kills background tasks; get the job's output after such a reload. Use before running such a command with run_in_background.
---

# rejoin

`rejoin COMMAND [ARG]...` runs COMMAND in the current directory as a job in a process session of its own, which a reload of the editor window doesn't kill. `rejoin` streams the job's combined stdout and stderr to stdout, and exits with COMMAND's exit status (125 if `rejoin` itself fails).

Run it in one Bash call with `run_in_background`, for example `rejoin cargo test`. Pass one executable and its arguments; for a pipeline or `&&`, use `rejoin sh -c '…'`. The job's stdin is `/dev/null`, so don't use `rejoin` for a command that reads its input from stdin, such as `codex exec -` with a heredoc.

- Stopping `rejoin` with `TaskStop` leaves the job running. To stop the job, run the `kill` command that `rejoin` prints on stderr.
- After an interruption, repeat the exact `rejoin` command in the same directory. If the job is still running, `rejoin` prints the output from the beginning and follows new output until the job ends. If the job has ended and its record still exists, `rejoin` prints the saved output and exits with the saved status.
- `rejoin` removes the job's record once the job has ended and `rejoin` has printed all of its output. After that, the same command starts a fresh job.
- Agent sessions share one job for each directory and command. When `rejoin` says on stderr that it rejoined a job, or that it printed the output of an earlier run, check the start time that it gives: a run that started before your latest edits might not see them, so let that run end, then run the command again.

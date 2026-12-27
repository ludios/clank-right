# What each reviewer finds that the others miss

Measured on 2026-12-27, to decide whether Gemini 4 Neon is worth paying for. The sample is 30 runs of `review-commits` from 23 to 26 December 2026 in which all six reviewers that were then the default finished. Six Claude agents, who mostly couldn't tell which reviewer was which, matched the findings with each other and with the later commits of the session that got the reviews. Those sessions made 618 fixes in response to findings; 114 of them fixed bugs.

| Reviewer | Fixed bugs it reported | Fixed bugs only it reported | All fixes only it reported |
| --- | --- | --- | --- |
| gpt-6.2-sol:general | 91 | 2 | 15 |
| claude-opus-5-6 | 76 | 4 | 9 |
| gpt-6.2-sol:approach | 76 | 2 | 6 |
| gemini-4-neon (xhigh in 5 runs, high in 25) | 71 | 0 | 12 |
| claude-mythos-5-2 | 62 | 2 | 10 |
| gpt-6.2-sol:text | 49 | 0 | 89 (all text) |

- Neon is accurate (5 of its 407 findings were judged wrong), but while the others work, dropping it would have lost none of the 114 fixed bugs. The counts of bugs that only one reviewer reported are too small to rank the reviewers by.
- Leaving gpt-6.2-sol:general out of the same 30 runs, Neon would have been the only one to report 3 of the 114 bugs; without gpt-6.2-sol:approach too, 6.
- Neon's weekly quota lasted 27 hours and 160 reviews (25 to 26 December). At API prices ($3 for a million tokens of input, $0.15 cached, $15 of output), the 267 reviews by Neon at high would cost about $2 each (median) or $3 (mean).
- To measure this again: a commit whose message has a `Session-file:` line links a fix to the session that read the reviews, and `~/.claude/projects` has those sessions. A review whose `.log` has the line "ERROR: This content was flagged" near its middle is by `codex_refusal_model`, though it's in the directory of the reviewer.

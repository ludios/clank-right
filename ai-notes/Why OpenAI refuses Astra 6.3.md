# Why OpenAI refuses Astra 6.3

Measured on 2026-12-30, to find out whether OpenAI would refuse gpt-6.3-astra less if we removed suspicious-looking text from AGENTS.md. We don't know yet. For work on C and C++ code, the counts suggest that it would; for other work, there is little to gain, because refusals are rare.

- The refusals have the error `cyber_policy`. OpenAI doesn't say what its check reads.
- From 12 to 30 December, OpenAI refused about 18% of each kind of run: 34 of 185 `codex exec` calls by agents, 7 of 37 of the subagents that Codex started in them, and 2 of 11 reviews by `review-commits`.
- The subject of the task matters most. OpenAI refused 32 of the 101 calls about C or C++ projects (such as the kernel, Firefox, curl, mintty and `periods`) and 2 of the 84 other calls. We sorted the calls with a regex over the directory and the prompt, so roughly.
- Seven of those 101 calls were one task, a search for bugs in a newer kernel. None of the seven had AGENTS.md in the context, and all were refused. Of the other 94, OpenAI refused 22 of the 61 with AGENTS.md in the context and 3 of the 33 without it. The difference is there both before 21 December (4 of 14, and 2 of 23) and from then on (18 of 47, and 1 of 10).
- That isn't proof: the calls without AGENTS.md were mostly checks of kernel backports in a directory of excerpts, with other prompts. We didn't find a prompt that was run both with and without AGENTS.md. If the file matters, a repository's own sections may be the cause, rather than the template: the kernel fork's AGENTS.md is about security fixes.
- The refusals of reviews can't settle it, because reviewers get a copy of AGENTS.md without the section about Astra.
- To leave AGENTS.md out of Astra's context, pass `-c project_doc_max_bytes=0` to `codex exec` (checked with codex 0.180.0).
- We sent one prompt that Astra 6.3 had been refused on, about kernel backports, to two other models. gpt-6.2-astra was refused too, though up to 11 December it was refused in 0 of 72 calls and 1 of 94 reviews. gpt-6-sol with Daybreak (`-c model="gpt-6-sol" -c daybreak=true`) finished it. "Daybreak and the reviews that OpenAI refuses.md" says what Daybreak needs.
- From 27 to 30 December, `review-commits` had gpt-6-sol with Daybreak redo 63 refused reviews. None was refused again, and 58 produced a review. The other five failed for other reasons: two because of the login, one because a commit was missing, one stopped midway, and one printed nothing.

To measure this again: `~/.codex/sessions` has the calls by agents, each with its model (`turn_context`), the AGENTS.md that it got (a message that starts with "# AGENTS.md instructions") and its error (`task_complete`). Reviews aren't there; look for "flagged for possible cybersecurity risk" near the end of the `.log` files in `~/.ai-code-reviews`.

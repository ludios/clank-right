# Why OpenAI refuses Astra 6.3

Measured on 2026-12-30, to find out whether removing suspicious-looking text from AGENTS.md would make OpenAI refuse gpt-6.3-astra less. It probably wouldn't: what the task is about decides most of it. The refusals come from OpenAI's filter (`"codex_error_info": "cyber_policy"` in `~/.codex/sessions`), not from the model.

- Almost all refusals of Astra 6.3 are of direct `codex exec` calls: 34 of 185, from 12 to 30 December (not counting Codex's own subagents, of which 7 of 37 were refused). Of its reviews by `review-commits`, 2 of 11 were refused.
- By subject (sorted with a regex over the directory and the prompt, so roughly): 32 of 101 calls about C or C++ code were refused (the kernel, Firefox, curl, mintty, `periods`), and 2 of 84 others.
- Of the calls about C or C++, 22 of 61 were refused with AGENTS.md in the context, and 10 of 40 without it. Seven calls about a kernel upgrade were all refused without it, six of them before Astra did anything.
- Reviews by gpt-6.2-sol:general, which all have the template's text in the context: 16 of 811 were refused outside linux, firefox, mintty, newlib-cygwin, qbittorrent, libtorrent, less, tig, js/postgres, exastash and nixpkgs (not counting 205 reviews of commits that are in no repository any more), and that didn't jump after the template got its line about `ip_reminder` (2 December). In Firefox, it was 0 of 34 before 21 December and 33 of 62 after.
- What this doesn't rule out: that AGENTS.md tips some borderline tasks. Apart from the seven calls about the upgrade, calls about the kernel were refused more often with it (10 of 29) than without it (3 of 28), but those were mostly about other commits, with other prompts. Nobody has run the same prompt with and without it.
- Rewording a refused prompt helped once (a kernel backport, on 14 December) and failed for kernel swap, curl, mintty and `periods`.
- An older Astra doesn't help any more. Up to 11 December, gpt-6.2-astra was refused in 0 of 72 direct calls and 1 of 94 reviews (of the same commits, gpt-6.2-sol:general was refused in 18). On 30 December, it was refused on a prompt that Astra 6.3 had just been refused on.
- gpt-6-sol with Daybreak finished that same prompt (`codex exec -c model="gpt-6-sol" -c daybreak=true ...`). In `review-commits`, it finished all 63 reviews that it had to redo from 27 to 30 December.

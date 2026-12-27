# Daybreak and the reviews that OpenAI refuses

What we saw with codex 0.180.0 in December 2026, logged in with a ChatGPT account that has Daybreak Blue. The comment at `codex_refusal_model` in `bin/review-commits` says what the script does about refusals.

- Up to 27 December, OpenAI refused 230 of 1547 reviews by gpt-6.2-sol:general, 91 of 1547 by gpt-6.2-sol:approach and 17 of 1547 by gpt-6.2-sol:text, but 0 of 415 by gpt-5.6-sol and 2 of 415 by gpt-6.1-sol (in earlier weeks, of other commits). A refusal can come after 200,000 tokens; codex then exits with status 1, without printing a review.
- `codex debug models` has a `daybreak_availability` for each model. With Blue it is "available" for gpt-6-sol, gpt-6-luna and the gpt-5.6 models, and "unavailable_for_model" for gpt-6.1, gpt-6.2, gpt-6-astra and gpt-6.3-astra; those need an organization that is approved for Daybreak Red, which is by invitation (https://help.openai.com/en/articles/20001258-openai-daybreak-trusted-access).
- `codex exec -c daybreak=true` with an "unavailable_for_model" model fails at once. `/daybreak` in the TUI also saves the choice as the default in `~/.codex/config.toml`, which would make every codex reviewer fail that way if `review-commits` didn't pass `-c daybreak=false`.
- OpenAI's article says that Codex will turn Daybreak on and lock it for eligible users on supported models from 2027-01-04, and remove the toggle on 2027-01-19. Check then that `-c daybreak=true` still works.
- We tried gpt-6-sol with Daybreak, at xhigh, on four commits (or ranges) whose review by gpt-6.2-sol:general had been refused, in firefox, mintty, nixpkgs and patch-claude-code. It finished all four, in 7 to 12 minutes, with 6 to 13 findings each; gpt-6.2-sol:general averages 28 (over other commits).

# Running agy as a reviewer

What we saw with agy 1.6.2 in December 2026, logged in with a Google Workspace account on the "Antigravity Starter Quota". The comments at `agy_note`, `agy_filter` and `agy_home_options` in `bin/review-commits` say what the script does about it.

- The Workspace's admin policy (`TERMINAL_COMMAND_AUTO_EXECUTION_POLICY_PROCEED_IN_SANDBOX` in agy's `--log-file`) overrides `--dangerously-skip-permissions`. `--mode auto` isn't available to such accounts: it worked in some runs and not in others, because agy resets the mode while it starts. Commands in agy's own sandbox are what the policy allows.
- On NixOS, that sandbox starts only if `read_file` rules show it `/nix` and `/run/current-system`. `read_file(/)` breaks it ("sandbox setup: exec /proc/self/exe: no such file or directory").
- If the model asks to run a command outside that sandbox, print mode denies it and ends the turn, with exit status 0. We didn't find a rule that makes the model get an error instead: agy ignores an `unsandboxed(*)` rule as invalid.
- With text output, agy doesn't always warn about a denial on stderr; the JSON output has `denied_actions`. Its `response` holds every message of the model, not only the last one.
- Commands in that sandbox can't see agy's login file, though `read_file` allows the home directory.
- With the login mounted read-only, agy still refreshes an expired access token; it only logs that it couldn't save the new one.
- Quota: one xhigh review of 4 commits used about 15% of the five-hour limit and 4% of the weekly limit (`agy usage`). A review of one commit took 10 minutes.

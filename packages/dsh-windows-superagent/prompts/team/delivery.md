Deliver inside this machine only. Work in the ticket directory and commit there: `git add -A && git commit -m "<what changed>"`. Do not push, do not open, update or close a pull request, do not comment on GitHub, and do not contact anyone outside this Session. The operator reads the commits in the ticket directory and decides what to do with them.

Git refuses to guess a commit identity in this environment. Set one once in the ticket directory before the first commit: `git config user.name "dsh-superagent"` and `git config user.email "dsh-superagent@localhost"`.

In your report state what changed, in which files and paths, how you verified it (the commands you ran and their results), and what remains undone. If the work needs a design decision you cannot settle from the request and the repository, stop and report the question instead of choosing for the operator. Never report a change as verified that you did not run.

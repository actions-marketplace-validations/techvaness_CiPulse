# Security policy

## Supported versions

Only the latest minor release receives security fixes.

## Reporting a vulnerability

Please **do not open a public issue**. Report it privately through [GitHub security advisories](https://github.com/techvaness/CiPulse/security/advisories/new).

You can expect a first reply within 3 working days and a fix or a plan within 14 days.

## Design guarantees

cipulse holds a GitHub token and prints data that other people control (job and step names come from workflow
files, which anyone can change in a fork pull request). So it is built to these rules:

- **The token stays secret.** It comes from `GITHUB_TOKEN`, `GH_TOKEN` or `gh auth token`, is sent only as an
  `Authorization` header, and is never printed or logged. Every error message is scrubbed of it (raw, URL-encoded
  and base64 forms) before it is shown. Cache files are named by a hash of the URL and never contain it.
- **Only api.github.com.** Every request, including pagination links GitHub sends back, is checked to be
  `https://api.github.com` before it is made. There is no telemetry and no other network call.
- **Read only.** cipulse only reads runs and jobs. It never writes to GitHub. A token with read access to Actions
  is enough.
- **Untrusted names stay inert.** Job and step names reach the terminal without control characters or escape
  sequences, and the JSON report escapes DEL, C1 controls and line separators as well.
- **No shell.** `git` and `gh` are run with argument arrays, never through a shell. The repository and workflow
  arguments are validated before they reach a URL.
- **Cache.** `~/.cache/cipulse` (or `$XDG_CACHE_HOME/cipulse`) holds API answers so repeat runs are fast; files are
  created readable by you only. Delete the folder at any time, or pass `--no-cache`.

A way to break any of these guarantees counts as a vulnerability.

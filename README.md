# review-agent

S1, the Claude pull request review, as one reusable GitHub Actions workflow. Each repository that
uses it keeps a small caller workflow, its own `.github/review-rules.md` and its own
`CLAUDE_CODE_OAUTH_TOKEN` secret. The review runs in the calling repository, on its runner, with its
token, and posts to its pull request. This repository sees no runs, logs or code from the callers.

## What a review does

1. **Guard.** Skips a draft, closed, fork or bot pull request, one that already has its first review
   under this marker, and, when the caller turns routing on, one its `scripts/review-route.mjs` on
   `main` sends to Greptile first. Without the token secret it skips with a warning (a manual run
   fails instead).
2. **Change.** Checks out the pull request's head without credentials and writes GitHub's diff to a
   file, leaving out files the base branch's `.gitattributes` marks `linguist-generated` when they
   are only modified or deleted. Added files and both sides of a rename are always shown.
3. **Guidance.** Copies the base branch's `CLAUDE.md`, `AGENTS.md` and `.github/review-rules.md`
   beside the change. Claude runs with `--setting-sources user`, so a pull request cannot rewrite
   the guidance it is reviewed against or load its own hooks.
4. **Finder** (high effort) lists candidate defects. **Checker** (extra-high effort) votes
   CONFIRMED, UNSURE or REFUTED on each one against the code. Neither pass can edit, run code,
   comment or reach the web.
5. **Post.** `scripts/claude-review.mjs` posts one review: confirmed and unsure findings inline,
   the rest listed in the summary, with model text sanitized and secrets redacted.

The script is fetched from this repository at the commit the caller pinned
(`job.workflow_repository` at `job.workflow_sha`), never from the pull request's checkout.

## Calling it

Save this as `.github/workflows/claude-review.yml` in the calling repository. Pin the workflow to
the full commit of a release, with the release on the same line, so Dependabot can raise a pull
request for each new release.

```yaml
name: claude-review
run-name: "${{ github.event_name == 'workflow_dispatch' && format('Manual review of pull request #{0}', inputs.pr) || '' }}"

on:
  pull_request:
    types: [opened, ready_for_review, reopened]
  workflow_dispatch:
    inputs:
      pr:
        description: Pull request number to review at its current head
        required: true
        type: number

permissions: {}

jobs:
  review:
    permissions:
      contents: read
      pull-requests: write
    uses: showduhtung-labs/review-agent/.github/workflows/review.yml@<full commit of the release> # v1.0.0
    with:
      runner: ubuntu-24.04
      marker: my-repo
      pr: ${{ format('{0}', inputs.pr) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
```

Pass the secret by name. `secrets: inherit` works only inside one organization, and naming the one
secret keeps every other secret out of the called workflow.

Add Dependabot's `github-actions` ecosystem in `.github/dependabot.yml`:

```yaml
version: 2
updates:
  - package-ecosystem: github-actions
    directory: /
    schedule:
      interval: weekly
```

### Inputs

| Input              | Required | Meaning                                                                                                                                                                                                                        |
| ------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `runner`           | yes      | Runner label for the review job. A caller owned by another user or organization than `showduhtung-labs` cannot use its self-hosted runners (Blacksmith included) here and passes a GitHub-hosted label such as `ubuntu-24.04`. |
| `marker`           | yes      | Names this repository's reviews: `<!-- <marker>:claude-first-review -->` and the run markers a review gate reads. Lowercase letters, digits, `.`, `_` and `-`, at most 40 characters.                                          |
| `pr`               | no       | The pull request a manual run reviews. Pass `${{ format('{0}', inputs.pr) }}`, which is empty on automatic runs; they read the number from the event.                                                                          |
| `greptile-route`   | no       | `true` to run the caller's `scripts/review-route.mjs` from `main` with `--first-only` and leave pull requests it routes to Greptile. Default `false`.                                                                          |
| `greptile-credits` | no       | The caller's `GREPTILE_CREDITS` variable, handed to `review-route.mjs`.                                                                                                                                                        |

### Secret

`CLAUDE_CODE_OAUTH_TOKEN`: a token made with `claude setup-token` on the owner's Claude
subscription, never an API key. Set it in each calling repository with
`gh secret set CLAUDE_CODE_OAUTH_TOKEN -R <owner>/<repo>`.

### The calling repository's own files

- `.github/review-rules.md`: what to review, which defects reach this repository most often, and
  which checks its CI already runs, so the review never reports what those catch.
- `.gitattributes`: mark lockfiles and other files tools write `linguist-generated=true`.
- `claude-mention.yml`, for reviews on an `@claude` mention, stays in the calling repository.

## This repository

`self-review.yml` calls `review.yml` from this repository for its own pull requests, the same way a
calling repository does. It runs only on pull requests from branches here, never from forks, and
skips with a warning until `CLAUDE_CODE_OAUTH_TOKEN` is set here.

`pnpm test` runs the tests in `scripts/claude-review.test.mjs`, which pin the workflow's
permissions, triggers, guards, Claude flags and prompts, and run the guard, change and post steps
against fixtures. CI runs them with `pnpm lint` on every pull request.

Releases are tags `vX.Y.Z` on `main`. Callers move to a release through Dependabot's pull request.

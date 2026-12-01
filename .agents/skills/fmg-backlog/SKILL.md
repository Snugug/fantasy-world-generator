---
name: fmg-backlog
description: >-
  Manage GitHub Issues and the FMG Backlog GitHub Project (Project #3) for
  Snugug/fantasy-world-generator using the gh CLI. Use whenever checking what
  to work on next, inspecting Todo/Backlog/Icebox columns, drafting and adding
  issues with priority and labels, moving started work to In Progress, or
  closing issues on merge.
---

# FMG Backlog & GitHub Issues Workflow

## Project & Repository Identifiers

- **Repository:** `Snugug/fantasy-world-generator`
- **GitHub Project:** `FMG Backlog` — Owner: `Snugug`, Number: `3`, ID: `PVT_kwHOAAXBZM4BuFRo`
- **Status Field (`PVTSSF_lAHOAAXBZM4BuFRozhsLbfQ`) — exact `--value` strings:**
  - `Todo` (`61e4505c`)
  - `In Progress` (`47fc9ee4`)
  - `In Review` (`df73e18b`)
  - `Backlog` (`f75ad846`)
  - `Icebox` (`61bc3534`)
  - `Done` (`98236657`)
- **Priority Field (`PVTSSF_lAHOAAXBZM4BuFRozhsLbkw`) — exact `--value` strings:**
  - `P0` (`79628723`), `P1` (`0a877460`), `P2` (`da944a9c`), `P3` (`e430cb27`)
- **Repository Labels:**
  - `bug` — Something isn't working
  - `enhancement` — New feature or request
  - `accessibility` — Barrier affecting people with disabilities
  - `documentation` — Improvements or additions to documentation
  - Triage / disposition labels: `duplicate`, `good first issue`, `help wanted`, `invalid`, `question`, `wontfix`

## Execution Notes (`gh` CLI)

- Follow sandbox rules (try standard sandbox first unless whitelisted; `gh` commands accessing `~/.config/gh` and `api.github.com` require `BypassSandbox: true`).
- Project operations require `read:project` (for reads) and `project` (for writes) scopes on the `gh` token. If `gh` reports missing scopes, ask the user to run `gh auth refresh -s project`.

## 1. Checking "What's Next" or Listing Columns

List all project items in board order:

```bash
gh project item-list 3 --owner Snugug --limit 100 --format json
```

- Filter items where `status == "Todo"`.
- Rank by `priority` (`P0` first, then `P1`, `P2`, `P3`; unprioritized last), preserving the returned board order as tie-breaker.
- **Never** report `"In Progress"` items as the next item to work on.

## 2. Adding an Issue to `Todo`, `Backlog`, or `Icebox`

1. **Draft & Confirm Priority:**
   - Draft the issue title, markdown body, and relevant label(s) (`bug`, `enhancement`, `accessibility`, `documentation`, etc.).
   - Present the draft concisely and ask the user for **Priority (`P0`, `P1`, `P2`, or `P3`)** (unless already given in the prompt). Do not create the GitHub issue until priority is confirmed.
2. **Create the GitHub Issue with Labels:**
   ```bash
   gh issue create --repo Snugug/fantasy-world-generator --title "<title>" --body "<body>" --label "<label1>" --label "<label2>"
   ```
   Capture the returned issue URL (e.g., `https://github.com/Snugug/fantasy-world-generator/issues/28`).
3. **Attach to FMG Backlog:**
   ```bash
   gh project item-add 3 --owner Snugug --url <issue-url> --format json
   ```
4. **Set Status Column and Priority** (one field per `item-edit` call):
   ```bash
   gh project item-edit 3 --owner Snugug --url <issue-url> --field "Status" --value "<Todo|Backlog|Icebox>"
   gh project item-edit 3 --owner Snugug --url <issue-url> --field "Priority" --value "<P0|P1|P2|P3>"
   ```

## 3. Starting Work on an Issue

Before or at the start of implementation on issue `<N>`:

```bash
gh project item-edit 3 --owner Snugug --url https://github.com/Snugug/fantasy-world-generator/issues/<N> --field "Status" --value "In Progress"
```

## 4. Merging Code & Closing the Issue

When merging feature work (or committing directly to `main`), include a closing reference in the commit message body or footer:

```text
Closes #<N>
```

Verify after push/merge (if pushed) or note in completion summary that the merge commit carries `Closes #<N>`.

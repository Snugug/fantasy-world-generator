---
name: fmg-backlog
description: >-
  Manage GitHub Issues and the FMG Backlog GitHub Project (Project #3) for
  Snugug/fantasy-world-generator using the gh CLI. Use whenever checking what
  to work on next, inspecting Backlog/New Issues/Icebox columns, drafting and adding
  issues with priority, size, type and labels, splitting epics into
  sub-issues, linking blockers, moving started work to In Progress and finished work to In Review, or
  closing issues on merge.
---

# FMG Backlog & GitHub Issues Workflow

## Project & Repository Identifiers

- **Repository:** `Snugug/fantasy-world-generator`
- **GitHub Project:** `FMG Backlog` — Owner: `Snugug`, Number: `3`, ID: `PVT_kwHOAAXBZM4BuFRo`
- **Status Field (project field, `PVTSSF_lAHOAAXBZM4BuFRozhsLbfQ`) — exact `--value` strings:**
  - `Backlog` (`61e4505c`)
  - `In Progress` (`47fc9ee4`)
  - `In Review` (`df73e18b`)
  - `New Issues` (`f75ad846`)
  - `Icebox` (`61bc3534`)
  - `Done` (`98236657`)
- **What the columns mean:**
  - `Backlog` — triaged, ready to be taken on now; ranked by Priority.
  - `In Progress` — being worked on.
  - `In Review` — work is done and awaiting review.
  - `New Issues` — not yet triaged; the default queue for `fmg-triage`.
  - `Icebox` — things the owner knows they want to get to, but that aren't ready to be taken on yet (for example, blocked by another open issue, or waiting on a design decision). Icebox is **not** "won't do": things that won't be done are closed as `not planned`.
  - `Done` — closed.
- **Blockers:** issues can be marked *blocked by* other issues (GitHub issue dependencies). Read and add them with the REST API; `issue_id` is the blocking issue's database `id`, not its number:
  ```bash
  gh api repos/Snugug/fantasy-world-generator/issues/<N>/dependencies/blocked_by -q '.[] | "\(.number) \(.state) \(.title)"'
  gh api -X POST repos/Snugug/fantasy-world-generator/issues/<N>/dependencies/blocked_by -F issue_id=$(gh api repos/Snugug/fantasy-world-generator/issues/<M> -q .id)
  gh api -X DELETE repos/Snugug/fantasy-world-generator/issues/<N>/dependencies/blocked_by/<blocking-issue-id>
  ```
- **Priority and Size are issue fields, not project fields.** They live on the issue itself (the owner's standard fields) and show on the project cards. Never use `gh project item-edit --field Priority|Size`: the project has no such fields any more. Set them with the helper in this skill's folder (run it with `bash`, since the user's shell is zsh):
  ```bash
  bash .agents/skills/fmg-backlog/set-issue-field.sh <N> Priority <P0|P1|P2|P3>
  bash .agents/skills/fmg-backlog/set-issue-field.sh <N> Size <XS|S|M|L|XL>
  bash .agents/skills/fmg-backlog/set-issue-field.sh <N> Type <Task|Bug|Feature|Epic>
  ```
  - `Priority` (`IFSS_kgDOAwV-tA`): `P0`, `P1`, `P2`, `P3`.
  - `Size` (`IFSS_kgDOAwYHAQ`): `XS` (hours), `S` (about a day), `M` (a few days), `L` (a week or more), `XL` (several weeks; consider splitting into an Epic).
- **Issue types:** `Task`, `Bug`, `Feature`, `Epic`. An `Epic` is a parent issue whose work is split into sub-issues:
  ```bash
  gh api -X POST repos/Snugug/fantasy-world-generator/issues/<parent>/sub_issues -F sub_issue_id=$(gh api repos/Snugug/fantasy-world-generator/issues/<child> -q .id)
  ```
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

List all project items in board order, with Status, issue Priority/Size, type, parent and blockers (`board.graphql` is in this skill's folder):

```bash
gh api graphql -F query=@.agents/skills/fmg-backlog/board.graphql \
  -q '.data.user.projectV2.items.nodes[] | select(.content.state=="OPEN") | "#\(.content.number) [\(.status.name)] \([.content.issueFieldValues.nodes[] | "\(.field.name)=\(.name)"]|join(" ")) blockedBy=\([.content.blockedBy.nodes[] | select(.state=="OPEN") | .number]) \(.content.title)"'
```

- Filter items whose Status is `Backlog`.
- Rank by the issue's `Priority` (`P0` first, then `P1`, `P2`, `P3`; unprioritized last), preserving the returned board order as tie-breaker.
- **Never** report `"In Progress"` items as the next item to work on.
- Skip any `Backlog` item that is blocked by a still-open issue (check its `blocked_by` list, see **Blockers** above); it is not workable yet. Mention it was skipped and why.

## 2. Adding an Issue to `Backlog`, `New Issues`, or `Icebox`

1. **Draft & Confirm Priority:**
   - Draft the issue title, markdown body, relevant label(s) (`bug`, `enhancement`, `accessibility`, `documentation`, etc.), issue type, and a proposed Size.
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
4. **Set Status (project), and Priority, Size and Type (issue):**
   ```bash
   gh project item-edit 3 --owner Snugug --url <issue-url> --field "Status" --value "<Backlog|New Issues|Icebox>"
   bash .agents/skills/fmg-backlog/set-issue-field.sh <N> Priority <P0|P1|P2|P3>
   bash .agents/skills/fmg-backlog/set-issue-field.sh <N> Size <XS|S|M|L|XL>
   bash .agents/skills/fmg-backlog/set-issue-field.sh <N> Type <Task|Bug|Feature|Epic>
   ```

## 3. Starting Work on an Issue

Before or at the start of implementation on issue `<N>`:

```bash
gh project item-edit 3 --owner Snugug --url https://github.com/Snugug/fantasy-world-generator/issues/<N> --field "Status" --value "In Progress"
```

## 4. Finishing Work → `In Review`

As soon as you believe the work on issue `<N>` is complete (implemented and verified, and ready for the owner to look at), move it to **`In Review`**. Don't wait for the merge, and don't leave finished work sitting in `In Progress`:

```bash
gh project item-edit 3 --owner Snugug --url https://github.com/Snugug/fantasy-world-generator/issues/<N> --field "Status" --value "In Review"
```

Tell the owner it's in review and what to look at. If review sends it back for more work, move it back to `In Progress`.

## 5. Merging Code & Closing the Issue

When merging feature work (or committing directly to `main`), include a closing reference in the commit message body or footer:

```text
Closes #<N>
```

Verify after push/merge (if pushed) or note in completion summary that the merge commit carries `Closes #<N>`.

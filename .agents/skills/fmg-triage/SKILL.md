---
name: fmg-triage
description: >-
  Interactively triage open GitHub issues and FMG Backlog (Project #3) columns
  (defaulting to New Issues, or Backlog/Icebox/etc. when specified) one by one
  against the current codebase. Use whenever the user asks to triage issues,
  review or clean up New Issues/Backlog/Icebox, audit open issues for relevance, or
  promote/re-prioritize/close items.
---

# FMG Open-Issue & Column Triage Workflow

Use this skill to walk through open issues in **FMG Backlog** (`Project #3`) **one by one**, verifying each against the actual codebase and the other open issues (blockers) before proposing an action. Column meanings (`Backlog`, `New Issues`, `Icebox`, …) are defined in the `fmg-backlog` skill. In short, `Icebox` holds things the owner wants to get to but that aren't ready to be taken on yet. Defaults to **`New Issues`** (+ untriaged open repo issues), or targets another column (such as **`Backlog`** or **`Icebox`**) when requested by the user.

## 1. Determine Target Column & Build the Triage Queue

Fetch **FMG Backlog** project items (Priority and Size are issue fields, so use `fmg-backlog`'s `board.graphql` query when you need them) (and open repository issues when running default `New Issues` triage, since external open-source contributors may open issues not yet attached to Project #3):

```bash
gh project item-list 3 --owner Snugug --limit 100 --format json
gh issue list --repo Snugug/fantasy-world-generator --state open --limit 100 --json number,title,body,labels,url
```

- **Default (no specific column requested, or user asks to triage `New Issues` / open issues):**
  1. Open repository issues **not yet attached** to `FMG Backlog` (Project #3), or attached with **no `Status`**.
  2. Open issues in `FMG Backlog` whose `status == "New Issues"` (in board order).
- **Explicit column requested (e.g., user asks to triage `Backlog` or `Icebox`):**
  - Queue open issues in `FMG Backlog` whose `status == "<Requested Column>"` (in board order), without mixing in other columns unless asked.

> **Strict One-by-One Rule:** Never dump verdicts for the whole queue at once. Investigate, present, and resolve **one issue at a time** with the user before moving to the next.

## 2. Per-Issue Codebase Audit

For the current issue `#<N>`:
1. Read the full issue body, checklist items, current Priority/Status, and labels.
2. Search and read the relevant source files, tests, and recent `git log` history in the workspace to verify:
   - Is the problem or feature request still present/unimplemented in current code?
   - If the issue has multiple checkboxes/bullets, which ones are still relevant vs. already resolved?
   - Are appropriate labels (`bug`, `enhancement`, `accessibility`, `documentation`) already applied, or should any be added?
   - Does it have a **Size** (and is it still right)? If it is `XL` and covers several separable pieces, propose making it an **Epic** with sub-issues.
3. **Check blockers against the other open issues.** See the `fmg-backlog` skill for the column meanings and the `blocked_by` API calls.
   - Read the issue's existing `blocked_by` list. Note any blocker that is now closed, since it no longer blocks.
   - Compare the issue against every other **open** issue (all columns, including `In Progress`). Is it actually blocked by one: would the other issue's work rewrite, replace, or be a prerequisite for this one, or make this work wasted if it were done first? If so, propose adding the missing `blocked_by` link and say concretely why.
   - Also check the reverse: does this issue block another open issue that isn't marked yet? Propose that link too.
   - Don't propose a link just because two issues touch the same area. The test is whether one must land before the other is worth doing.

## 3. Present Assessment & Ask for Disposition

Present a concise summary for `#<N>` (`[#<N> — <Title>](<url>)`, noting current column & priority if set):

- **If STILL RELEVANT (fully or partially):**
  - Explain concretely *why* it is still relevant, citing the specific files/functions/tests checked (and noting any sub-items already done).
  - Propose a **Priority (`P0`, `P1`, `P2`, or `P3`)** and **Size** (and any missing labels):
    - When triaging `New Issues`, `Icebox`, or unattached issues: propose promoting to **`Backlog`** with that Priority (unless the user prefers keeping it in `Icebox` / `New Issues` or moving elsewhere).
    - When triaging `Backlog`: propose keeping it in **`Backlog`** with the confirmed/adjusted Priority (or demoting to `New Issues` / `Icebox` if appropriate).
    - If it is blocked by a still-open issue, it isn't ready to be taken on. Usually propose **`Icebox`** (wanted, not ready yet), with the blocker linked. The owner may still keep a blocked issue in `Backlog` to mark it as next once its blocker closes. That's fine: "what's next" skips blocked `Backlog` items until then.
  - List any blockers you propose adding or removing.
  - Wait for the user to approve, adjust the priority/column, or reject the issue.
- **If NO LONGER RELEVANT (already solved or superseded in code):**
  - Explain concretely *why* it is already resolved/obsolete, citing the code or commits that addressed it.
  - Propose closing it as **Done** (`completed`) and wait for the user's agreement before closing.

## 4. Execute the Confirmed Disposition

Only after the user confirms how to handle `#<N>`:

### A. Relevant → Update Priority, Labels & Column (`Backlog` by default, or user-chosen column)
1. If `#<N>` is not yet on `FMG Backlog`, attach it first:
   ```bash
   gh project item-add 3 --owner Snugug --url <issue-url> --format json
   ```
2. Apply any approved labels if missing:
   ```bash
   gh issue edit <N> --repo Snugug/fantasy-world-generator --add-label "<label1>,<label2>"
   ```
3. Set the confirmed **Priority** and **Size** (issue fields) and target **Status** column (`Backlog` by default, or `New Issues` / `Icebox` if directed):
   ```bash
   bash .agents/skills/fmg-backlog/set-issue-field.sh <N> Priority <P0|P1|P2|P3>
   bash .agents/skills/fmg-backlog/set-issue-field.sh <N> Size <XS|S|M|L|XL>
   gh project item-edit 3 --owner Snugug --url <issue-url> --field "Status" --value "<Backlog|New Issues|Icebox>"
   ```
4. Add or remove the approved blockers (`fmg-backlog` → **Blockers**). Read the `blocked_by` list back to confirm.

### B. Already Solved / Superseded → Close as `Done` (`completed`)
```bash
gh issue close <N> --repo Snugug/fantasy-world-generator --reason completed --comment "<brief summary of how/where this is already addressed>"
gh project item-edit 3 --owner Snugug --url <issue-url> --field "Status" --value "Done"
```

### C. Open-Source Rejection / Won't Do / Invalid / Duplicate
When the user decides an open issue won't be done, isn't valid, or duplicates another issue, close it with the matching GitHub reason and label (and set Project #3 `Status` to `Done` if the issue is on the board):

- **Won't do / out of scope (`not planned` + `wontfix`):**
  ```bash
  gh issue edit <N> --repo Snugug/fantasy-world-generator --add-label "wontfix"
  gh issue close <N> --repo Snugug/fantasy-world-generator --reason "not planned" --comment "<brief polite rationale>"
  ```
- **Invalid / not reproducible (`not planned` + `invalid`):**
  ```bash
  gh issue edit <N> --repo Snugug/fantasy-world-generator --add-label "invalid"
  gh issue close <N> --repo Snugug/fantasy-world-generator --reason "not planned" --comment "<brief polite rationale>"
  ```
- **Duplicate of `#<M>` (`duplicate` + `--duplicate-of`):**
  ```bash
  gh issue edit <N> --repo Snugug/fantasy-world-generator --add-label "duplicate"
  gh issue close <N> --repo Snugug/fantasy-world-generator --duplicate-of <M> --comment "Closing as a duplicate of #<M>."
  ```
- If `#<N>` is on `FMG Backlog`, also ensure its board status reflects closure:
  ```bash
  gh project item-edit 3 --owner Snugug --url <issue-url> --field "Status" --value "Done"
  ```

## 5. Advance to the Next Issue

Once `#<N>` is updated, immediately audit and present the next issue in the queue until the queue is empty or the user stops triage.

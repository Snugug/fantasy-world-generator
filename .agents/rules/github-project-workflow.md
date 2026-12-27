---
trigger: always_on
description: >-
  Enforces GitHub Issues and FMG Backlog (Project #3) workflow for triage,
  issue creation across Backlog/New Issues/Icebox, In Progress transitions, labels,
  and closing commit messages.
---

# GitHub Issues & FMG Backlog Workflow

This repository tracks bugs and features in GitHub Issues (`Snugug/fantasy-world-generator`) and the **FMG Backlog** GitHub Project (`Project #3`). Load `fmg-backlog` for board/issue operations and `fmg-triage` when triaging issues.

1. **"What's next to work on?" = Top Priority Unblocked Open Issue in `Backlog`:**
   - **Never** treat items in `In Progress` as "what's next to work on."
   - Always identify the highest-priority open issue (`P0` > `P1` > `P2` > `P3`, breaking ties by top-to-bottom board order) in the **`Backlog`** column of **FMG Backlog**.
   - **Skip any issue that is blocked by a still-open issue** (its GitHub `blocked_by` dependencies). It may sit in `Backlog` but is not workable until its blockers close. Say which issues were skipped and what blocks them.
2. **Adding Issues (`Backlog`, `New Issues`, or `Icebox`):**
   - When asked to add an item to **Backlog**, **New Issues**, or **Icebox**:
     1. Draft the issue (clear title, structured body, and relevant repository labels such as `bug`, `enhancement`, `accessibility`, `documentation`).
     2. **Ask the user for the Priority (`P0`–`P3`)** before creating the issue (unless already specified).
     3. Create the GitHub issue with those labels, add it to **FMG Backlog**, and set its **Status** (`Backlog`, `New Issues`, or `Icebox`) and **Priority**.
3. **Triaging Issues (Default `New Issues`, or Any Specified Column):**
   - When asked to triage open issues or any project column (`New Issues` by default, or `Backlog`, `Icebox`, etc. when named), load and follow the `fmg-triage` skill to inspect issues against the codebase **one by one**, confirming priority/column updates or closing with the appropriate status/reason upon user agreement.
4. **Starting Work:**
   - Whenever starting work on a tracked issue, move its **FMG Backlog** `Status` to **`In Progress`**.
5. **Finishing Work:**
   - As soon as you believe the work on a tracked issue is complete (implemented and verified), move its **FMG Backlog** `Status` to **`In Review`**. Do this before merging.
6. **Merging Code:**
   - When merging code for a tracked issue, include `Closes #<number>` (or `Fixes #<number>`) in the merge commit message so the issue closes automatically.

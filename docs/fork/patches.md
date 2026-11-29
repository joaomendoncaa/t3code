# The patches branch

`jm/patches` is this fork's whole delta against upstream: roughly two dozen commits replayed onto
`origin/main`. Upstream is never merged in. Every rule here exists to keep that replay mechanical.

## What may diverge

Branding (product name, icons, desktop identity, CLI binary name), the differ panel, a handful of
UX changes, and the operations documents that name them. Everything else should stay upstream's.

## Committing

This is what makes the next rebase cheap, so it applies to every change made on this branch.

- **One behaviour per commit.** Squash the scratch history of a feature before you stop. Five
  commits editing `DiffPanel.tsx` means five conflicts the next time upstream touches that file.
- **Commit as soon as the change passes `vp run typecheck` and its own test**, and end every session
  with a clean tree. Uncommitted work cannot be rebased, and gets resolved twice.
- **Prefer new files to edits.** `apps/web/src/components/differ/*` is code upstream never touches;
  every edit to an upstream file is a conflict waiting for upstream's next commit to it.
- **Keep mechanical rebranding separate from behaviour.** A rename and a feature in one file conflict
  on two axes at once, and the rename usually wins the merge by accident.
- **Never hand-edit generated output** (`agentContextBudget.json`, i18n catalogs, brand PNGs).
  Regenerate it, then commit the result.
- **Put fork tooling in `scripts/fork/`** and invoke it by path, so upstream's `package.json` stays
  untouched. The one exception is `knip.jsonc`, whose scripts entry list needs the new path (one
  list line; conflicts there are trivial).
- Titles follow upstream's conventions (`fix(web): …`), so a replay reads like project history.

## Rebasing

```
node scripts/fork/patches.ts start      # fetch, replay onto origin/main, then check
node scripts/fork/patches.ts continue   # after resolving one commit's conflicts
node scripts/fork/patches.ts check      # format, invariants, typecheck, check:changed
```

Use `start`/`continue` instead of raw git. They pin `GIT_EDITOR=true`, because `git rebase
--continue` can amend a commit with `commit -e` and a real editor with no TTY blocks forever (that
stall has already cost half an hour once). They also refuse to start on a dirty tree and run the
same gates every time.

Resolve one commit at a time, `git add -A`, `continue`. The rebase is done when `check` passes and
`git status` is clean.

Before resolving, read the commit being replayed (`cat "$(git rev-parse --git-path rebase-merge)/stopped-sha"`
then `git show` it): the intent in its message and diff is what the resolution must preserve.

Rebase while the branch is young. Every upstream week you wait is another week of upstream commits
to conflict against; a branch that is a month stale is a day's work, and one that is two days stale
is a coffee break. Upstream lands commits all day, so `start` can stop on conflicts minutes after a
clean rebase: that is the branch aging, not a broken tool.

If upstream implemented a patch outright, drop it (`git rebase --skip`) rather than resolving it
into a second copy of the same feature.

## Conflict rules

Take **upstream's structure and re-apply our intent**. Never "keep ours" wholesale: that silently
drops the upstream feature the conflict arrived with, and it is the failure that survives a review.

| File                                                              | Rule                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `persistence/Migrations.ts`                                       | Our migrations are numbered above upstream's head and never reuse an id. On a collision, move ours to `upstreamHead + 1`, update the import and the manifest, and keep the name in `MOVED_MIGRATION_NAMES` so the live database replays it (the pin migration is idempotent). Never renumber upstream's. |
| `DiffPanel.tsx`                                                   | Keep both sides: upstream's states (loading, hidden test files, truncation) first, then our differ branches.                                                                                                                                                                                             |
| `DesktopWindow.ts`, `apps/server/src/cli/*`                       | Take upstream's flow, then re-add what it dropped: fork-only services (`ElectronApp`) and the Clankers binary name.                                                                                                                                                                                      |
| Tests asserting user copy (`cli/*.test.ts`, `*.browser.test.tsx`) | Take upstream's new test, apply the Clankers copy. Never delete an upstream test to make the rebrand pass.                                                                                                                                                                                               |
| `agentContextBudget.json`                                         | Resolve either way, then run `AgentContextBudget.test.ts` and write the values it measures.                                                                                                                                                                                                              |
| Brand assets, `docs/user/keybindings.md` (no quit shortcut)       | Ours.                                                                                                                                                                                                                                                                                                    |
| Files an auto-merge left unformatted                              | `vp format <files>`, in the fallout commit.                                                                                                                                                                                                                                                              |
| i18n catalogs (`apps/*/src/i18n/translations/*.json`)             | Never merge JSON by hand. Take upstream's file (`git checkout origin/main -- <file>`), regenerate that app's catalogs (`vp run i18n:generate`), and let `i18n:check` confirm.                                                                                                                            |

## After the rebase

1. `vp i` when `pnpm-lock.yaml` moved; a build otherwise runs without the new dependencies.
2. `node scripts/fork/patches.ts check` until green. The driver carries a short allowlist of failures
   it has proven on `origin/main` on this machine; add to it only with that proof
   (`git checkout --detach origin/main` and run the same test), never to make a red branch pass.
3. Rebuild the app with your rebuild script (`clankers-rebuild --fast`). It stages the build, boots
   the new server against a copy of the live database, and only then restarts the app. That startup
   check is the only proof the branch can still open the database; never install around it.
4. Push to `fork/jm/patches` when asked. Never open a PR: this branch is not upstream's.

## Failure catalogue

- **Migration ids** — the only failure that can corrupt the live database. `check` refuses fork
  migrations at or below upstream's head; the table above says how to move one safely.
- **Missing dependencies** — typecheck reports unknown modules right after a rebase that added
  imports: run `vp i`.
- **Green typecheck, red everything else** — `check:changed` gates format, lint, knip and the
  changed tests too.
- **The startup check refused the build** — migrations do not apply to a copy of the live database.
  Fix the branch; never edit the database to match it.

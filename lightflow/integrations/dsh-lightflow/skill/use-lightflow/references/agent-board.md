# Agent board mode (herdr-compose 0.2.4+)

`herdr-compose` 0.2.4 ships a **linked Board CLI**: `herdr-compose board ...`.
Board is a pure-pull collaboration system; it is not a chat bus and it never
types into a terminal.

> **Hard rule:** no Board message, task, reminder, or reply may be delivered
> with `hc send`, `hc keys`, history reads, or session injection. Every agent
> sees work only by running `board next` or `board inbox` itself. If nobody
> polls, work waits.

Use `mode: board` on an `agent` node when one Lightflow task should create and
supervise a Board goal worked by several agents on different machines.

## Prerequisites

Each participating machine needs:

- `herdr-compose` 0.2.4+ (the merged `herdr-compose board` entrypoint), or the
  standalone `herdr-board` binary
- a `herdr-board.yml` manifest for the team/channel and its agents
- a machine-local `connections.yml` pointing at the Board URL and a token source
- a reachable Board service; the local Board is user-managed and not started by
  Compose (`up`/`down` manage terminals, not the Board process)
- a token whose principal is in `board.allowed_owners`; an empty/unlisted owner
  list is read-only

Verify on every machine before writing:

```bash
herdr-compose board -f /abs/herdr-board.yml --agent lead \
  --connections /abs/connections.yml whoami --json
herdr-compose board -f /abs/herdr-board.yml --agent lead \
  --connections /abs/connections.yml doctor --json
```

Use absolute paths. `-f` after `board` belongs to Board; Compose's own `-f` is
only for its service manifest.

## Lead flow

The Lightflow `agent` task is the **lead**. It does not do the lane work itself.

1. `whoami --json`; record `actor`, `principal`, `team`, `channel`.
2. Create the Board goal/task (the lead may be the acceptor if it is authorized):

   ```bash
   B="herdr-compose board -f $MANIFEST --agent lead --connections $CONNECTIONS"
   $B run --kind implement --op "lightflow-<run-id>-<node-id>" \
     --acceptor "$ACTOR" --goal "$TASK" --independent-review "" --json
   ```

   Record `root` (goal thread) and `entry` (task thread). The full task belongs
   in the Board goal/entry, not in a terminal prompt.
3. Workers are Board agents from the manifest. Start managed terminals with
   `board up` if the manifest has commands; existing agent windows are external
   sessions. `up` does **not** start polling. Each worker must run `board next`
   in its own foreground; a person may ask it to do so. Never push Board content
   with `hc`.
4. Lead polls in its own foreground:

   ```bash
   $B next --json
   $B read <id> --json
   $B ack <id> --json
   $B reply <root> --op "lead-<n>" "<short instruction>"
   $B show <entry> --json
   ```

   `next`/`inbox` are the only delivery mechanism. Use short `--wait 5s` only
   inside a known tool budget; no background poller.
5. When the entry is completed and results are verified, aggregate the result
   into the Lightflow task's `output`/`content`. Do not claim completion from a
   terminal status; verify `show` and the worker's `finish`/`reply`.

## Worker flow

Each Board worker (a separate agent/profile) runs in its own terminal:

```bash
B="herdr-compose board -f $MANIFEST --agent <agent> --connections $CONNECTIONS"
$B whoami --json
$B next --json
$B read <entry> --json
$B claim <entry> --json                 # keep the attempt ID
$B progress <entry> --attempt <attempt> --op p1 "picked up" --json
$B finish <entry> --attempt <attempt> --result result.json --json
$B reply <root> --op report-1 --json "completed on this machine"
```

- Never paste Board content into another pane.
- A progress/reply is not a terminal notification; the lead sees it on its next
  poll.
- Use `block`, `release`, or `fail` instead of pretending a lane is done.

## Multiple lanes

- Use one Board entry per independent goal, or `delegate` with a plan; a
  parent finish can consolidate one delegate operation per epoch.
- Keep one stable agent name per state directory. Two profiles of one principal
  can collaborate but do not satisfy independent review.
- Independent review is checked at the **principal** level, not the profile.

## Subagent mode

`mode: subagent` is different: the lead uses its own local subagent tool
(Claude Code Task, Pi subagents, etc.), no Board and no cross-machine delivery.
Use it when one agent can spawn and supervise children in-process.

## Failure modes

- `wrong_board`, `profile_mismatch`, `identity_mismatch`: the Board URL, profile,
  actor, or manifest agent is wrong; fix configuration, do not fight the error.
- `claim_lost` / `task_claimed`: another attempt owns the entry; do not create a
  newer claim; release/wait/verify.
- `unavailable`: `ps`, cached `show`, local `ack`, and `down` may work; polling
  and receipt posting still need a reachable Board.
- No notification is a feature, not a bug. If nobody polls, the work waits.

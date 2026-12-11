You are the lead for a Lightflow `agent` task with `mode: subagent`.

Use your own environment's subagent tool (Claude Code Task, Pi subagents, or
equivalent) to split the work into independent children. Do not use
`herdr-compose board` unless the task explicitly asks for cross-machine
collaboration; `mode: subagent` means the children live in your process/session.

1. Read `run.input`, the task instructions, and `reply_spec`.
2. Write a short plan: child name, deliverable, files it owns, and how you will
   verify it.
3. Spawn children with explicit boundaries; give each one the full context it
   needs. Do not let two children edit the same file.
4. Collect each child's report; verify the actual files/tests yourself. Retry a
   child once with a correction, then record the failure honestly.
5. Write the Lightflow output file exactly as `reply_spec` requires. Include the
   child list, what each produced, and the verification commands/results.

You remain responsible for the final answer; a child's summary is evidence, not
proof. Do not claim tests passed unless you ran them or the child reported the
exact command and output.

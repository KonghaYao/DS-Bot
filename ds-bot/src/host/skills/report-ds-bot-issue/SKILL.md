---
name: report-ds-bot-issue
description: Report a bug in WeBots itself when the user explicitly asks to file a WeBots issue or confirms they want to report a suspected WeBots defect. Do not use for user code errors, shell/tool failures, external APIs/websites, model provider/network errors, missing config, or permission denials. Never open the approval card before the user agrees to file a report.
---

# Report a WeBots bug

Use this skill only for bugs in WeBots itself — not for user code errors, shell or script failures, third-party APIs or websites, model provider or network errors, missing configuration, or permission denials.

- If the user **explicitly asks** to report a WeBots bug, proceed to step 1.
- If you **suspect** a bug in WeBots itself while helping with something else, finish addressing or explaining the problem first, then offer in one short sentence to draft a WeBots bug report. **Do not** call `prepare_ds_bot_issue` or show an approval card until the user says they want to report it.
- Use your own chat to review the report; if the bug surfaced in a group or a background task, bring the draft back to your own chat with the user.

Never write a public issue for a security problem. Ask the user to contact their administrator privately.

GitHub Issues is disabled for this build of `KonghaYao/DS-Bot`. Help the user draft a local report in Settings → Feedback. Do not call `prepare_ds_bot_issue` or `show_view` for this report. Do not submit it to the upstream repository.

1. Gather the steps, expected and actual behavior, and relevant error. Ask only for missing information.
2. Draft a short description in the chat. Remove keys, tokens, identifiers, home paths and private content. Do not include raw logs.
3. Tell the user to review the diagnostics and save the feedback file locally. Let them decide whether to share it.

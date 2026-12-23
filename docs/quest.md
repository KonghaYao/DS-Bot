# Quest mode

Quest mode organizes a DSH Session into quests.

A prompt sent without a quote starts a new quest. A prompt that quotes an earlier
message continues the quest that contains that message. Each quest has its own
id, for example `q_1a2b3c4d`.

## Where it lives

Quest mode was originally the standalone `dsh-quest` 1.0.0 bundle and is now
merged into the `ds-bot` package:

- Host: `ds-bot/src/quest/index.js`, exported as `ds-bot/quest` and mounted by
  the `quest` row in `ds-bot/cordis.patch.yml`. It needs no extra installation.
- Browser (DSH Web): `ds-bot/src/client/quest.js`, bundled into `ds-bot/client.js`
  and applied by the ds-bot client entry for the DSH Web page.
- Browser (DS Bot desktop app, Bot chat): `app/ui/src/quest-mode.js` (host RPC
  switch), `quest-mode-button.js` (the **Quest mode** toggle in the Bot chat
  header), `quest-model.js` (tag parsing and grouping) and `quest-chat.js` (the
  grouped Quest view). The view renders the real Chat rows through the normal
  desktop transcript renderer, so user bubbles, Markdown, tool cards, widgets
  and attachments stay native. While a turn is running, a prompt sent in Quest
  mode is queued and delivered one prompt at a time at the next step boundary,
  without interrupting the running model or shell call.
- Mode state is stored in `$DSH_PROFILE_DIR/quest/state.json`.

A browser-side change needs a page reload; a Host-side change needs the Host or
plugin reloaded. Rebuild `client.js` with `npm run build` in `ds-bot` after
changing `src/client/quest.js`.

## Package contents

- `src/quest/index.js` — Host half: Quest mode state, prompt tagging, quote
  routing, the `/quest/rpc` route, and the system-prompt section.
- `src/client/quest.js` — browser half: Quest mode buttons, the Quest view,
  quoting, archiving, status, and entrance motion.
- `cordis.patch.yml`, `package.json`, `locale/*.json`, `icon.svg`, `README.md`.

While Quest mode is on for a session:

- the Host adds a quest protocol section to that session's system prompt;
- every ordinary user prompt is tagged with its quest id, e.g. `[q_1a2b3c4d]`;
  an unquoted prompt gets a new id, while a quoted prompt gets the id of the
  quest it continues;
- the model is instructed to start every user-facing reply with
  `[reply:q_1a2b3c4d]`, using the quest tag on the latest user prompt;
- the **Quest** view groups the session into collapsible quest sections, ordered
  by latest activity, and streams agent replies as they arrive; an expanded
  quest's header stays sticky while its content scrolls, and a newly created
  quest fades/slides in with a brief title accent so new arrivals are easy to
  recognize;
- the **◇ Quest** marker in each quest header carries color status: gray when
  inactive, accent while that quest is running, and error/warning tone colors
  preserved; while it runs, a spinner plus Working text appears in the rear
  status area of the header;
- while a turn is running, a new human prompt sent in Quest mode waits in the
  queue (`next-turn`) and the Host promotes at most one queued human prompt into
  the next step (`next-step`) at a time, so the running model call is never cut
  and each prompt gets its own step and quest tag; the running turn continues
  step by step until the queue is empty;
- the Quest view follows the DS Bot / DSH chat presentation: user prompts are
  right-aligned bubbles, agent replies are plain full-width Markdown, and sent
  user quotes are hidden from the Quest chat stream (the message still carries
  the full quote for routing and model context); per-message role labels are
  exposed as accessible group names rather than visible text;
- selecting transcript text in the Quest view offers a **Quote text** action that
  inserts the selection into the composer;
- each quest header has a **Quote** icon button on the right (with a tooltip)
  that inserts that quest's latest completed user or agent message into the
  composer;
- each active quest header also has an **Archive** icon button (with a tooltip);
  archived quests are hidden from the active list and collected in a small
  icon/count archive footer at the bottom of the Quest view, where they can be
  restored;
- when the composer holds a quote, a line above the input shows the source quest
  (its title and quest id);
- the **Chat** view stays available for the raw transcript.

The mode is per session. It is not a global setting: one session can be a quest
while another session stays in ordinary Chat mode. All quests in a session share
the same Session history and model context. Quest mode does not create a separate
context, Session type, or database; quests are a grouping of the Session's turns.

## Use it

1. Start or open a session.
2. Click the **Quest mode** button. With a New Session it appears in the row
   above the composer; with an existing session it is in the session title
   row's utility buttons. The button shows the current on/off state.
   It is disabled while a turn is running; mode changes are accepted only
   between turns so a single turn cannot start or stop halfway.
3. Send a message. Without a quote it starts a new quest. The prompt is tagged
   and the Quest view opens automatically. If a turn is already running, Quest
   mode queues the new prompt and delivers it at the next step boundary, one
   prompt per step; it does not cut the running model call or shell call.
4. To continue an earlier quest, either click the quote icon at the right of
   its header (this quotes the quest's latest completed user or agent message), or
   select text from one of its messages and choose **Quote text** (in the Quest
   view or the Chat view), then send. The new prompt carries the quoted text and
   the original quest's id. Its quest moves to the bottom, opens, and scrolls
   into view. While the quote is in the composer, the line above the input shows
   which quest it came from.
5. By default only the current quest is expanded; the other quests start
   closed. A new prompt opens the quest it belongs to and closes the others.
   Each quest header also has a disclosure control; click it to expand or
   collapse that quest manually. The latest quest sits at the bottom. Continuing
   an earlier quest moves it to the bottom as the current quest.
6. Click the archive icon at the right of a quest header to hide that quest.
   Archived quests collect in a small archive-icon/count disclosure at the
   bottom of the view, below the active quests and history sections. Expand it
   and click **Unarchive** to restore one. A new user prompt that continues an
   archived quest restores it automatically. A running quest cannot be archived.
7. To leave Quest mode for that session, click **Quest mode** again. The
   protocol stops applying to later turns, and the view returns to Chat when
   it was the active view.

You can also open the Quest view tab directly. Opening that view for an idle
session turns Quest mode on; if a turn is running, the view waits for the turn
to end before enabling it. Each quest header shows the quest's first prompt (or
an attachment label when the first prompt has no text) and its quest id, plus a
state when useful: Working for a live reply, Error/Warning when the quest's
latest entry is a turn notice, or Ready for the latest idle quest.

## How it works

- **Host.** `index.js` keeps a per-session on/off map in
  `$DSH_PROFILE_DIR/quest/state.json`. It contributes a system-prompt section
  only for sessions whose mode is on. In `agent/pre-step`, each human prompt is
  tagged with its quest id before it enters the model request, so when one step
  claims a single queued prompt that prompt gets its own quest id and reply tag.
  The Host also provides the read-only `dsBotQuestMode` service (`isOn(sessionId)`).
  The steer layer reads it for Quest sessions: it normalizes prompt `steer`
  requests to queue (`next-turn`), disables the model `STEER_CUT` abort and the
  shell steer-detach (the normal `backgroundAfterSec` promotion still applies),
  and treats an explicit queue steer as queue semantics. While a foreground turn
  runs, the Host moves at most one queued human prompt from `next-turn` to
  `next-step` whenever `next-step` has no human prompt left (on inbox insertion
  and claim events); the movement is marked so `agent/inbox/discarded` listeners
  keep the message's admission and pending state instead of treating it as a
  cancel. Stop still clears both inbox lists; DSH's durable inbox restores queued
  prompts across a host restart or reconnect.
- **New quests.** An unquoted prompt gets a new quest id derived from its user
  message id, so the same message always maps to the same quest id across
  reloads and retries.
- **Quote continuation.** DSH serializes a quoted selection as ordinary Markdown
  blockquote lines and does not retain the source message id. The Quest view's
  quote actions (the Quote text selection action and the quest-header quote icon
  button) keep a local hint with the source message's display quest and send the
  host quest id through the local `/quest/rpc` route; the Host uses
  that hint when the prompt is sent. The same local hint lets the input line show
  the source quest before sending. For quotes without a hint (for example, those
  inserted from the Chat view), the Host and the client both match the quoted
  text against earlier user, assistant, and tool text in the same session (plus
  earlier new prompts in the same step). Matching ignores quest tags and common
  Markdown syntax; the most recent matching message wins. If nothing matches, the
  prompt continues the latest quest; if there is no earlier quest, it gets a new
  id. An already tagged message is left unchanged. Fenced code blocks are ignored
  when looking for quote lines.
- **Client.** `client.js` contributes the mode buttons, the Quest view target,
  the Quest view, the composer quote-source line, the Quest-view quote actions,
  and the archive controls. The view reads the existing Chat target (including
  streamed assistant text), groups entries by their tags, and strips the protocol
  tags for display. If one quest tag covers multiple unquoted prompts (for
  example, a session created before the Host reloaded the per-message protocol),
  the client splits those turns into display quests and resolves quote
  continuations from local hints or quoted text. Prompts sent while a turn is
  running stay queued and are surfaced in the normal queue; the Host moves them
  one at a time into the next step (the DSH Web dock no longer turns Quest prompts
  into steer). It does not add model requests of its own.
- **Collapsible quests.** Each quest is a disclosure section. By default only
  the latest active quest (the one currently being processed) is expanded; the
  others start collapsed. A new user prompt opens its quest and collapses the
  others. Manual collapse choices are kept per session in browser memory, so
  switching views keeps them; a page reload resets them and returns to the
  default. A new reply after a tagged user prompt is assigned to the current
  quest while the tag is still pending. An expanded quest's header is pinned to
  the top of the scrollport until that quest ends, so its title, status, quote,
  and archive actions stay reachable while reading a long quest.
- **Status and errors.** The **◇ Quest** label in each quest header carries
  color status: gray for an inactive quest, accent while that quest is running,
  and the error/warning tone color when its latest notice is an error or
  warning. While a quest is running, the rear status area shows a loading
  spinner and Working text; the latest quest header shows Ready when idle, and
  an error/warning quest keeps that label, including while collapsed.
- **Unmarked output.** If the model forgets `[reply:...]` on a visible reply,
  that reply is not treated as a quest reply. It is kept visible under
  **Unmarked messages**, not dropped. The section opens automatically while an
  untagged reply is streaming. Thinking/reasoning blocks and untagged text that
  accompanies a tool call are process material, not unmarked replies, and are
  never counted. Runtime/system context messages (time context, runtime/skill
  context, subagent notifications, compaction checkpoints) are not quest content
  either; they are ignored, and untagged assistant output triggered by them
  after the current human reply is complete is also excluded from Unmarked. The
  raw Chat view still shows those system messages. Untagged assistant and tool
  messages that remain visible in the Quest view still inherit the current quest
  for quote matching, so quoting them can continue that quest.
- **Earlier history.** Messages that predate Quest mode are not protocol
  failures. They are grouped separately under **Earlier history**; the Quest
  view only starts a quest at the first tagged prompt.
- **Context.** Every quest in a session shares the Session's model history. A
  quoted continuation changes which quest owns the new turn; it does not fork or
  isolate the model context.

## Data and safety

- The RPC route is `/quest/rpc`, same-origin and gated by the DSH browser
  session cookie and an origin check, matching the pattern used by other local
  DSH plugins.
- The Host persistently stores only the mode map: session ids mapped to on/off.
  Quest ids and tags live in the Session messages. There is no quest database or
  id allocation table. The browser additionally stores archived quest ids in
  `localStorage` (key `dsh-quest:archived-quests:v1`) so archived quests stay
  hidden across reloads; this archive state is not synchronized with the Host.
- Quest-view quote hints (selected text plus source quest id) live only in memory:
  the Host clears its copy when the next user prompt is processed, and the
  browser keeps its display copy for the session tab. They are not written to
  disk.
- The plugin itself makes no network requests. Quote matching uses the local
  Session history, and the Quest-view quote action inserts text through the
  composer's standard input actions. The quest protocol and message tags travel
  inside the Session's normal model requests to the configured provider. The raw
  Chat view shows those tags; the Quest view strips them for display.
- The protocol adds system-prompt text and a short tag on user messages, which
  consumes model tokens.

## Known limits

- Quote hints are exact only for quotes inserted with the Quest view's Quote
  text action or quest-header Quote button. Quotes without a hint (for example,
  inserted from the Chat view) are matched by text; formatting-heavy selections
  may not match, and when the
  same text appears in several messages the most recent match wins. An unmatched
  quote continues the latest quest. Any nonblank Markdown blockquote outside a
  fenced code block is treated as a quote, including one typed by hand. The
  input line shows Source not found and the latest quest when it cannot resolve
  the source.
- The Quest-view Quote text action is offered only for a selection inside one
  settled user or agent message. Selections spanning messages, notices,
  attachment chips, or a streaming reply are not offered; use the Chat view's
  Quote text action for those.
- The quest-header Quote button quotes the latest completed user or agent text in
  that quest. It skips notices, empty attachment-only entries, and pending or
  streaming replies; when no such message exists, the button is disabled. Use a
  selection or the Chat view to quote a specific older message.
- Sent user quotes are not rendered in the Quest chat stream. The composer still
  shows the quote while composing and the line above the input still identifies
  its source. A quote-only prompt with no typed text renders no user bubble, but
  the full quote is still sent and routed. The raw Chat view still shows the
  quoted block.
- The Quest view shows user text and agent text. Tool calls, reasoning, command
  rows, and rich image/file rendering remain in the Chat and Trajectory views;
  thinking/reasoning, tool-call process text, runtime/system context, and
  untagged output triggered by that context after the human reply is complete
  are not counted as unmarked replies. Attachments currently appear as
  placeholders in the Quest view.
- The mode switch is stored in the profile, not in the Session log. A fork of a
  quest session therefore starts with Quest mode off; exported transcripts do
  not carry the mode. The prompt and tags already committed to a Session remain
  in its history.
- Text-based quote matching uses the Session's derived model history. Messages
  hidden from that history by compaction are not available to the matcher, so a
  hintless quote of an older, compacted-out message may fall back to the latest
  quest.
- Archiving is browser-local and hides the quest only in the Quest view; the
  messages remain in the Session history and Chat view. Archived quest ids are
  stored in `localStorage`, so other browsers or devices do not see the same
  archive state. The bottom archive disclosure lists titles and ids; unarchive
  a quest to read or quote it again.
- The mode map is shared by the Host but the browser UI does not poll for
  changes made by another browser tab. A mode change made elsewhere is picked
  up the next time the view or a toggle refreshes.
- The protocol depends on the model following the injected system prompt. The
  view reports untagged output separately rather than guessing an association.
- If the first prompt is sent before Quest mode is enabled, that prompt and its
  reply have no quest tags and remain under **Earlier history**. Send the
  first prompt after the mode button has settled on its on state.
- Mode changes are accepted only while no turn is running. The mode button is
  disabled during a turn and the Quest view waits for the turn to finish before
  auto-enabling. A prompt sent while the mode request is still settling can
  start a turn in the previous mode; the Host then rejects the mode change for
  that turn.
- Sessions created by the earlier one-session-one-quest version carry the old
  session-derived tag on all their messages. The client detects a tag shared by
  multiple unquoted prompts and splits those turns into display quests, using
  deterministic client-local display ids; the raw Chat view still shows the host
  tags. New prompts after the Host update use real per-message ids.
- Quest ordering follows latest activity, and collapse state is kept only in
  browser memory for the tab. A page reload resets the collapse choices and
  returns to the default: only the current quest expanded.
- DSH's busy-Enter preference is global, not per session. In Quest mode a prompt
  sent while a turn runs is always queued (`next-turn`) and delivered at the next
  step boundary, one human prompt per step, whatever the composer's queue/steer
  preference says; sessions with Quest mode off (including Chat-mode sessions)
  keep the normal steer/cut behavior. An explicit steer action on a queued row in
  a Quest session leaves the row queued in FIFO order instead of jumping ahead,
  and a running shell call is not detached by a steer: it follows the normal
  `backgroundAfterSec` backgrounding. Stop clears the queued prompts.
- The Quest view renders a reduced Markdown subset: headings, lists, block
  quotes, inline emphasis/code/links, and fenced code work; tables, task lists,
  strikethrough, and rich images are not rendered. Full Markdown, tool calls,
  reasoning, command rows, and images stay in the Chat and Trajectory views.
- The deterministic first-prompt session-title fallback reads the logged user
  message, so before a model-generated title replaces it, the sidebar title can
  begin with a quest tag. Quest view titles strip that leading tag from the
  first prompt.

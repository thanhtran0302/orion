# Features

What the Orion apps do on Mac, iPhone, iPad and in the browser, and what each feature needs from your server.

- **One app, every device.** The iPhone and iPad app runs the Mac app's code as is, in a web view; Orion Web runs it in a browser. Unless a section says **Mac only** or **iOS only**, a feature exists everywhere.
- **Two pieces on your server.** Hermes Agent runs the agents; Orion Sync sits in front of it. Many features need Orion Sync to announce them: see [What depends on the server](#what-depends-on-the-server).
- **Some features need an OrionSpace account** (connected apps, agents' mail addresses, quick decisions). They are marked *OrionSpace account* below; without one, they simply don't appear. See [Architecture](architecture.md#optional-orionspace-services).
- **Nothing technical on screen**: no file paths, server, model or provider names, commands or raw errors.

## Signing in

- **Your own server**: built from this repository, the only way in. The server's address and your Hermes API key. The server exchanges the key for a key of this device only (`ord_…`), kept in the Keychain. See [Self-hosting](self-hosting.md#_6-sign-in).
- **With an OrionSpace account** (*OrionSpace account*, in OrionSpace's own builds only): an e-mail address, then a 6-digit code. Builds from this repository don't show it.
- **Settings, Devices**: every signed-in device, newest first. Disconnect one, or this one. A device disconnected from elsewhere returns to the sign-in page, with the reason.

## The main screen

- **The list on the left** (on iPhone, the list first, then the conversation slides in): **Pinned** (Orion first, then the agents, groups and conversations you pinned), and **"2 running"** when something is working on any device.
- **The menu at the bottom left**: Today, Routines, Documents, Brain, Projects (when the server has them), Connected apps, Settings (⌘,).
- **"+" at the bottom right**: a free conversation, an agent, a group. A free conversation has no agent: Orion's assistant answers, and you can bring in any agent or group with an @mention.
- **Collapsed list** (Mac, **⌘B**): a narrow column of avatars, to leave room for the conversation.

## Conversations

### Sending, following, stopping

- **Enter** sends, **Shift + Enter** adds a line. The field formats as you type: bold, italic, `code`, lists.
- **The answer streams live**, with what the agent is doing in plain words ("Reading your e-mails") and its progress notes. Time spent shows at the end.
- **Stop** stops everything: the current answer, and in a group the following ones.
- **Nothing hangs forever.** A task still running when the app closes resumes at next launch. If Hermes restarts mid-answer, the bubble says "Interrupted", with what was already written. **Retry** redoes the last answer in the same bubble.
- **Fallback engine**: when the agent's model is saturated, a fallback model (set on the server) answers, and a discreet line says so, without naming a model. If everything is saturated, the message waits and resends itself (2, 5, 10, 20, 30 minutes, then every 30 minutes, for up to 6 hours).

```mermaid
sequenceDiagram
    participant U as You
    participant App as Orion app
    participant Sync as Orion Sync
    participant H as Hermes

    U->>App: writes and sends
    App->>Sync: POST /v1/runs, the conversation's session
    Sync->>H: relays, with the Hermes key
    H-->>App: run id
    App->>Sync: POST /orion/v1/runs/watch, to notify even with the app closed
    loop While working
        H-->>App: event stream: text, tools, requests
    end
    H-->>App: run.completed
    App->>Sync: the answer, through sync
```

Each conversation has its own Hermes session, so the agent keeps context from one message to the next. In a group, each member has its own.

### Writing while the agent works

- **By default**, your message reaches the agent right away without interrupting it: Hermes applies it after its next tool.
- **⌘ + Enter** (Mac) or **Later** (iOS): the message waits for the current answer to finish.

### Approvals and questions

- **An approval**: when the agent wants to do something sensitive, a card says what in plain words. Allow once, for the whole conversation (when Hermes allows it), or refuse. The command stays folded under "Show details".
- **A question** (Hermes's `clarify` tool): a card with the question and up to 4 choices, its advice first. One click answers; the task resumes.
- An approval answered on another device, or from the iPhone's lock screen, closes everywhere.

### Trust levels

Needs `trust`. What each agent can do without asking you:

| Level | What still asks for your approval |
|---|---|
| **Ask me before acting** | reading (once per conversation and account), changing, sending, risky actions on its computer; even reading on your Mac |
| **Read without asking** (the default) | changing, deleting, sending, risky actions |
| **Ask me only before sending** | sending, publishing, paying |
| **Let me act** | paying with a vault card, storing a secret |

- Set it in the agent's card (**Trust** tab), or per conversation. A send never gets an "always": below **Let me act**, the "Before it goes" window opens.
- **Always allow exactly this command** for one agent: the same command, character for character, then passes for that agent only.
- **Settings, Permissions**: what you allowed for good, per agent, with **Remove**, effective at once on every device.
- **Settings, What your agents did**: the journal, by day and agent, with a CSV export. It records recipients and titles, never a message body or a secret.

### Replying, quoting, copying, listening

- **Reply** to an agent's answer (hover on Mac, long press or swipe right on iPhone): the message leaves with the quote.
- **A selected passage**: Quote, Explain, Shorten, Tone, Copy. Quote as many passages as you like, from several answers, and answer each under its quote before sending.
- **Copy** keeps formatting (headings, bold, lists, links, tables) when pasted into Mail, Notes, Docs, Notion or Slack, and gives clean text elsewhere. **Copy as Markdown** keeps the signs.
- **Listen**: the device's own voice reads the answer, rewritten for speech, offline. Each agent can have its own voice.

### Reactions

- **React to an answer** (👍 ❤️ 😂 😮 🙏 👎): nothing is sent to the agent on the spot, so it costs nothing. The agent learns it with your next message.
- **A "thank you" right after a finished answer** doesn't make the agent work: it reacts with ❤️ instead of replying. **Make it reply** is there if you wanted an answer. Never instead of an answer when the previous one asked a question or waits for approval.

### Attachments, voice, mentions

- **Attachments**: "+", paste, or drag and drop (Mac). Images are resized; text is extracted on the device from PDF, Word, RTF, ODT, HTML and text files. Every file sent is also kept in [Documents](#documents), when the server keeps them.
- **Voice messages** (iOS only): with the field empty, the mic replaces Send; Apple's speech recognition transcribes on the iPhone.
- **Talk to Orion with a gesture**: the Action button, "Hey Siri, talk to Orion", or the Shortcuts action on iPhone and iPad; a global shortcut or the `orion://parler` link on Mac.
- **@mentions**: agents, groups, and connected apps.

## Rich answers

- **Clear Markdown**: headings, bold key figures, tables to compare, callouts, the real link of every source. Wide tables scroll sideways and open full-size.
- **Cards**: listings, products, places or offers as cards with photo, price and badges (`orion-cards` block).
- **Action cards** the agent writes in a code block, which the app turns into buttons. Nothing happens without a click:

| Card | Block | What the click does |
|---|---|---|
| A file to download | `orion-file`, or a path in the text | Mac: to Downloads. iOS: the share sheet |
| "Create the agent…", "Create the group…" | `orion-agent`, `orion-group` | creates what Orion proposed |
| "Connect Gmail" | `orion-connect` | opens the authorization, then tells the agent to continue |
| "Your turn" | `orion-screen` | opens [the agents' screen](#the-agents-screen) and hands you control |
| "Remembered: …" | `orion-memory` | a line under the answer, with Undo |
| "Lesson to keep" | `orion-lesson` | keeps it in the agent's [mistakes notebook](#the-mistakes-notebook) |
| "Changes · 3 files · +42 −7" | `orion-changes` | see the diff, commit, push ([Projects](#projects-and-the-dev-agent)) |

## Views in the conversation

When an answer has a shape (a list, e-mails, appointments, research, places, an order, a person, files, figures), the agent also gives it as a **view**: a live interface inside the answer. What only touches the view (check, add, keep, fill in) happens at once, without making the agent work. At the next message, the agent receives the views' current state.

| View | Block | What you do with it |
|---|---|---|
| List | `orion-list` | check, add, edit, reorder, due dates, notes, groups |
| Form | `orion-form` | prefilled, validated fields sent as one message; never a password or a card |
| Cards | `orion-cards` with a `key` | keep, discard, rate, compare side by side, be told when a price drops |
| Mail | `orion-mail` | read the whole thread, archive, mark as read, reply with Orion |
| Draft | `orion-draft` | edit by hand, send (with approval), save in Gmail, have it rewritten |
| Calendar | `orion-agenda` | the week or the day, proposed slots, "Book this slot" |
| Reminders | `orion-reminders` | done, later, delete |
| Research | `orion-research` | the report with numbered references to each source, versions, dig deeper, follow, export |
| Places, trip | `orion-places`, `orion-trip` | a schematic map drawn by the app, each day's timeline, directions in Maps |
| Order | `orion-order` | steps, lines and total, parcel tracking; never a payment from the view |
| Person | `orion-person` | call, text, e-mail, last exchanges |
| Files, images | `orion-files`, `orion-images` | download, open; a gallery |

- **Composed views** (`orion-ui`): for everything else (weather, a budget, a score), the agent assembles safe building blocks the app draws: key figures, text, sortable table, charts, timeline, tabs, buttons, fields. No code or HTML ever comes from the agent.
- Views sync across devices with `views`; without it, they stay on the device.

## Side question

**⌘J** (Mac), or the conversation menu (iOS): ask about the conversation ("What's FTTH?") in a side panel, even while the agent works, without leaving anything in the conversation. It runs in a throwaway Hermes session with the end of the conversation; the conversation's own session is never touched. If the agent tries to act, it is stopped and the app offers to ask in the conversation. Closing the panel erases everything.

## Threads

**Continue in a thread** on a message: a separate conversation with the same agent, which answers right away while the original one keeps working. It starts with the end of the original conversation, up to the chosen message. Up to three threads per conversation. **Bring back to the conversation** puts its last answer in the original conversation's field.

## Agents

- **Orion, the main agent**, can do everything with the server's tools. It also proposes agents and groups, as cards to approve.
- **An agent** has a first name, a role, a mission (its instructions) and a colour. Its card has Identity, Memory, Library, Trust and Advanced tabs.
- **A dedicated profile** (optional, Advanced): the agent gets its own Hermes profile, with its own memory, tools and computer. The app tests the profile before keeping it.
- **Missions**: an agent hands part of the work to a better-placed agent ("I'm asking Marc to compare the three quotes"). The card shows progress, with **Show thread** and **Stop**.
- **Ready-made teams**: job search, personal admin, travel, small business, family life. Each comes with its agents, a group with shared instructions, suggested routines and apps to connect.
- **Share a team** as a readable `Name.orion.md` file (agents, group, instructions, routines). Never the conversations, memory or documents; passwords, keys, card numbers and IBANs are always stripped. **Import a team** shows the same review screen, flags risky wording, and starts at "Ask me before acting" with routines paused.
- **"Set me up"**: an agent created with a first name only asks up to four questions, then proposes its own card.
- **Deleting an agent** removes its direct conversations on every device, and it leaves its groups.

## An agent's library

Everything an agent gave you, in one place (its card, **Library** tab; groups have one too): files it prepared, images, links (once each), your documents that went through its conversations, pinned views. Filters, search, **Pinned** at the top (synced with `library`), then by week and month. Computed on the device, even offline.

## Memory

| Memory | Whose | Where it lives | Who writes it |
|---|---|---|---|
| **General** | Orion (every agent uses it as context) | on the server, Hermes's `MEMORY.md` and `USER.md` | the agent, with Hermes's `memory` tool |
| **Profile** | an agent with a dedicated profile | the same, in its profile's folder | the agent |
| **Own** | any other agent | on the device, synced | the agent (`orion-memory` block), and you |

- **Reading** the server's memory goes through `hermes serve`, without making the agent work (`memory`). **Adding or removing** always goes through the agent's `memory` tool, which locks the files and refuses a full memory.
- **See, correct, undo**: each change shows under the answer ("Remembered: …", "Forgot: …", "Updated: … → …") with **Undo** and **See its memory**. Every memory item has a date, who added it, an optional end date and a pin.
- **Safeguards**: nothing is remembered if the answer is stopped or fails; at most a fifth of memories forgotten per answer; a pinned memory can't be forgotten by the agent; something you removed isn't put back; a secret (password, code, key, card, IBAN) is never remembered.
- **The essentials** go with every task (up to 4 KB, pinned first); the rest is searched with `memory_search` when the server has `memory-search`.
- With `memory-journal`, the server keeps the history of Orion's and profiles' memories, undoes what a stopped task added, and removes what you removed.
- **Import your memory** from ChatGPT, Claude or Grok: copy a prompt into the old assistant, paste its answer, Orion sorts it, you review and check. Secrets are never kept or sent to the model; lines that look like instructions are set aside; health is never checked by default.

## The mistakes notebook

Memory keeps facts; the notebook keeps mistakes. Each agent has one: one lesson per mistake, "what I did, why it was wrong, what I do now". When you correct an agent, it proposes a lesson as a card; **Keep** stores it. With the nightly review on, the server proposes up to 3 lessons for corrections left without one. Lessons go with each of the agent's tasks. At most 20 per agent. Needs `lessons`.

## Groups

Several agents in one conversation. You choose the members, the mode, and the maximum answers per message (3, 6 or 10).

- **Round table**: each concerned member answers in turn, Orion last to coordinate. A member with nothing to add answers PASS, hidden.
- **On mention**: only @mentioned members answer, otherwise Orion.
- **"stop @Lea"**: only Lea stops and stays paused in this group until your next @mention, or "resume @Lea". Messages to her while paused wait for her return.
- **No loops**: one message gives one round, with at most 4 participants; an @mention written by an agent wakes no one.
- **Shared instructions** (optional): what every member must know in this group.
- **Led by the server** (`groups`): Orion Sync leads the rounds, so every device shows exactly the same thing. When several members are concerned, they consult privately (folded under the answer) and the best-placed one answers for the group.

```mermaid
flowchart TD
    M["Your message"] --> Q{"@mention?"}
    Q -- "yes" --> Named["The named members, in order"]
    Q -- "no, On mention mode" --> Orion["Orion answers"]
    Q -- "no, round table" --> Pick["The group picks who is concerned"]
    Pick -- "no one (thanks)" --> None["No answer"]
    Pick -- "one member" --> One["It answers"]
    Pick -- "several" --> Who{"Led by the server?"}
    Who -- "yes" --> Consult["Private consultation, folded under the answer"]
    Consult --> Write["The best-placed member answers for the group"]
    Who -- "no" --> Turns["Each answers in turn, Orion last"]
```

## Background work

- **Subtasks**: an agent can launch subtasks that continue after its answer (Hermes's `delegate_task`). A card shows them with a timer and **Stop**; on their return, the agent picks up on its own. With `delegations`, even with the app closed.
- **Waiting**: an agent waiting for a reply by e-mail shows it under its answer ("Waiting: Hexa's reply · until 19 Nov · Cancel"). When the reply arrives, the agent resumes in the conversation. Needs Gmail, so *OrionSpace account*.
- **Reminders and scheduled tasks**: "remind me tomorrow at 8:45", "a summary every Monday". Their result comes back in the conversation where they were created, with a notification.

## Today: the morning brief

*OrionSpace account* (it reads Gmail and Google Calendar through connected apps). Needs `brief`.

A **Today** page with what needs you today: your agents' approvals and questions, sends waiting for your go-ahead, a routine that failed, today's appointments (with **Join** for a video call, and **To prepare** for the next ones), important e-mails with **Prepare a reply**, promises to keep, and what your agents are waiting for. A notification in the morning (8:00 by default), only when there's something, with numbers. Nothing is read before you say yes; nothing is sent or written in Gmail on its own.

## Routines

What agents do on their own, at a set time: a **reminder** ("Call the garage", written as is) or a **task** ("review my e-mails", which the agent really does). The result arrives in a conversation, in the agent's name, with a notification. Timed routines are Hermes's scheduled tasks: Orion shows and manages them.

- **Create one** by asking an agent ("every Monday at 8, review my e-mails"; a **Scheduled** card shows the time and next run, with **Edit**, **Pause** and **Cancel**), from the **Routines** page, or from a conversation's menu.
- **A routine's card**: name, reminder or task, when (once, daily, some weekdays, every N minutes or hours, with the sentence it gives), where the result arrives. Plus the last runs, **Pause**, **Run now**, **Delete**.
- **The Routines page**: a list (To check, Active, Paused, Done) and a week view.
- **When it goes wrong**: a message from the agent, a red line and a notification; a discreet line when it's back. Missed runs (the server was down) get one quiet line.
- **Your time zone**, not the server's: when travelling, Orion asks once whether to keep home time or switch.
- **When something happens** (`triggers`): run a routine each time an e-mail arrives (*OrionSpace account*), a message arrives on the Mac, or another service calls it (*OrionSpace account*). With a per-hour cap, automatic pause on runaway, and **Try**.
- **When a reminder arrives**: **Done** and **Later** under its bubble and on its notification (`reminder-actions`).

```mermaid
flowchart LR
    Agent["An agent creates a routine"] --> Hermes["Hermes scheduled tasks"]
    Card["The card, the Routines page"] -- "create, edit, pause, delete" --> Sync["Orion Sync"]
    Sync -- "hermes serve" --> Hermes
    Hermes -- "every minute: the task list" --> Sync
    Sync -- "synced routine records" --> Apps["Apps: card, page, week"]
    Hermes -- "a run" --> Sync
    Sync -- "the result, in its conversation" --> Conv["The conversation"]
    Sync -- "notification" --> Push["Mac, iPhone"]
```

Needs `routines` (Orion Sync 0.21.0+). Without it, reminders still come back in their conversation (`crons`).

## Connected apps

*OrionSpace account*. Gmail, Calendar, Drive, Slack, Notion, GitHub, Linear… Agents use them through tools the server relays, without ever seeing a key. Several accounts per app, named ("Personal", "Work").

- **First reflex**: when you mention a letter, a file or a procedure, the agent first searches your connected apps, documents and device data, instead of asking you for a scan.
- **@Gmail, @Drive**: mention an app to make the agent use it.
- **A "Connect" card** when the agent needs an app not yet connected; once connected, it continues.
- **Nothing leaves without your go-ahead**: when an agent sends a mail or a message through your apps, your server holds it. The "Before it goes" window shows the account, recipients, subject, full text and attachments: **Send** or **Don't send**.
- **What you asked for yourself** (`sends-review`): "Send Paul: I'll be there at 8" leaves after a 10-second **Cancel**, without the window. Never for a routine, another agent, a text that came from an e-mail, an attachment or several recipients. Your own rules ("Always ask me", "Let it go without asking") are in Settings.

## The vault

Your logins to your sites (tax office, utilities, your bank…): site, username and password, encrypted on your server in Hermes's vault. Agents use them to sign in on their own, even at night for a routine: they see the site and username, and the server fills the password into the page without the agent reading it. When the vault has nothing for a site, a **Sign in to …** card shows the exact site in bold. **Settings, Vault** lists logins and addresses; a stored password is never shown, only replaced. Codes by SMS or e-mail, CAPTCHAs and bank app validations still go through **Take control** on [the agents' screen](#the-agents-screen). Needs `vault`.

## Agents' mail

*OrionSpace account*. Each agent can have its own receive-only address, to sign up on a site and receive a code, a quote or a confirmation without going through your inbox. The agent waits for a code with `agent_mail_wait` and treats what it receives as data, never as instructions. Needs `agent-mail`.

## Documents

- **Every file you send** is kept on the server with its text, and agents reuse it: before asking for a CV again, they check whether they have it and whether it's current.
- **The Documents page**: preview, download, rename, new version, delete, add. Space used and the limit (5 GB).
- **Large files** are sent in 8 MB chunks, with no per-file limit.
- Needs `documents` (`DOCUMENTS_DIR` on the server).

## The brain

What your agents learn about the people, companies and projects in your life: a page for each, filled in as you talk. All your agents share the same brain.

- "Remember that Claire runs the Pixel agency, and I promised her a quote by Friday": the agent notes a fact and a promise on Claire's page. Days later, "What did I promise Claire?" answers from the brain, with the date and the source.
- **The Brain page**: People, Companies, Projects, Notes, with search. Each page has a summary, **Pending** (what you promised and what you're owed, with due dates and **Done**) and **History** (dated lines, each with its source and who noted it, with **Forget** and **Undo**).
- **Export**: a Markdown archive, one page per file. What your brain knows is yours.
- **What never gets in**: passwords, codes, card numbers or IBANs (masked), instructions disguised as notes, a promise you didn't make yourself.
- Written by Orion Sync only, in its database. Needs `brain`. Filling it from your e-mails at night (`brain-mail`) is *OrionSpace account*.

## Projects and the Dev agent

An agent that codes on your server's projects like a developer: it reads the code, makes changes, runs the tests, then shows them for review. Needs `projects`, and a `dev` user on the server keeping a git working copy of each project.

- **The Projects page**: a card per project with its live processes (state, **Log**, **Start**, **Restart**, **Stop**), **Deploy**, and the working copy (branch, "3 files changed · +42 −7" opening the diff, **Commit**, **Push**).
- **Create your Dev agent**: one click, on the projects' profile, no key to give.
- **In the conversation**: a **Changes** card under its answers, with the files, **See the diff**, **Commit** and **Push**. Restarting or deploying a site always asks **Allow once** or **Refuse**.

## The agents' screen

Agents browse in a real browser, on a screen of the server. The **Screen** button shows it full-size, live. **Take control** gives you the keyboard and mouse (for a sign-in, an SMS code, a CAPTCHA); the agent can't act meanwhile. An agent can ask for it itself with a **Your turn** card. On iOS, tap to click, two fingers to scroll, pinch to zoom. Needs `screen` (`hermes serve`).

## The Mac for agents

**Mac only**, while the app is open. Two settings in **Settings, This Mac**, off by default. Needs `mac` (`ORION_MCP_TOKEN`).

- **The Mac terminal**: agents run commands on your Mac. Either reading passes and the rest asks, or everything asks. Allow once, always, or refuse; "always" is removed in one click. Sensitive files ask even to read.
- **The Mac browser**: agents browse in your own browser (Chrome 144+, Dia, or the same family), in their own window, with your accounts already signed in. You can take control in that window. While an agent browses, a small band at the top of the screen shows it, with **Take control** and **Stop**.

## What agents can read on your devices

**Mac, iPhone and iPad.** One switch per kind of data in **Settings, What your agents can read**, plus macOS's or iOS's own permission. Read-only, except a message, which only leaves after **Send**. A log on each device. Needs `device`.

| Data | Mac | iPhone, iPad |
|---|---|---|
| Location | yes | yes |
| Contacts | yes | yes |
| Calendar (every calendar on the device) | yes | yes |
| Reminders | yes | yes |
| Photos | yes | yes |
| Files, in shared folders only | yes, with Spotlight | folders chosen in Files |
| Notes | yes | no: iOS opens them to no app |
| Messages (iMessage, SMS), codes masked; send after your approval | yes, with Full Disk Access | no |
| Calls (history, start a call macOS asks you to confirm) | yes, with Full Disk Access | no |
| Sign-in codes, typed by the Mac itself into the agents' page on the site that sent them | yes, with Full Disk Access | no |

## Sync between devices

Agents, groups, conversations, agents' own memories, pins, your profile and documents are the same on every device, and stay on each one, which works offline with what it has.

```mermaid
sequenceDiagram
    participant Mac as Mac app
    participant Sync as Orion Sync
    participant iPhone as iPhone app

    iPhone->>Sync: GET /orion/v1/events, an open stream
    Mac->>Sync: POST /orion/v1/changes
    Sync-->>iPhone: a new revision
    iPhone->>Sync: GET /orion/v1/changes?since=N
    Sync-->>iPhone: the changes
```

- Latest wins, item by item. An answer being written on one device can be followed on the others.
- Keys never travel: each device has its own.
- **Connection lost**: a thin band says so and the app reconnects (0.5 to 10 s, doubling). **Offline writing**: a message that can't leave waits in the conversation and leaves once, in order, when the network is back.

## Notifications

- **When**: an answer is ready, an agent waits for your approval or an answer, a routine wrote its result or failed. Not while Orion is in front on one of your devices.
- **Mac**: macOS notifications, a bounce and a badge in the Dock.
- **iOS**: push notifications, even with the app closed, sent by Orion Sync. With your own Apple Push key, your server sends them itself; otherwise they need OrionSpace's relay. From the lock screen, long press an approval to **Allow once** (Face ID) or **Refuse**.

## Weekly usage

**Settings, Usage**: the share of the weekly limit used, per agent and per day. The limit ($50 a week by default) is set in **Settings, Advanced**; going over stops nothing. It counts answers and side questions at the server model's price.

## Settings

| Section | What you do there |
|---|---|
| Profile | your first name, how agents address you |
| Appearance | light, dark or system theme, text size |
| Notifications | turn them off, send a test |
| Apps | connected apps (*OrionSpace account*) |
| What your agents can read | location, contacts, calendar…, shared folders, the read log |
| Vault | your logins and addresses |
| What leaves without asking | your rules for sends (`sends-review`) |
| Permissions | what you allowed for good, per agent (`trust`) |
| What your agents did | the journal, its export (`trust`) |
| Usage | the weekly usage |
| Action button and Siri (iPhone) | who the gesture talks to |
| This Mac (Mac only) | the Mac terminal and browser, the global "Talk to Orion" shortcut |
| Devices | signed-in devices, disconnect one |
| Account | your server or account, sign out |
| Data | clear the history, here and on synced devices |
| Advanced | the weekly limit, sync status, version and updates |

## Keyboard shortcuts (Mac)

| Shortcut | Effect |
|---|---|
| ⌘N | new conversation |
| ⌘, | settings |
| ⌘J | side question |
| ⌘B | collapse or expand the list |
| Enter / Shift + Enter | send / new line |
| ⌘ + Enter | the message waits for the current answer to finish |
| Esc | close a panel or window |
| ⌃⌥Space, ⌃⇧Space or ⌥⇧Space | "Talk to Orion" from any app, if turned on in Settings, This Mac |

## What depends on the server

Orion Sync announces what it can do in `GET /orion/v1/health` (`features`), and the apps rely on it. Features marked *account* need the server to be linked to an OrionSpace account.

| Orion Sync feature | What it enables in the apps | Without it |
|---|---|---|
| `devices`, `key-signin` | one key per device; signing in with the server's address and the Hermes key | — |
| `accounts` (*account*) | signing in with an e-mail and a code | use your own server instead |
| `groups`, `retry` | groups led by the server, Retry in a group | the app leads groups itself |
| `watch`, `push` | iOS notifications even with the app closed | only with the app open |
| `push-actions` | answering an approval from the iPhone's lock screen | notifications without buttons |
| `delegations` | subtasks followed with the app closed | only with the app open |
| `files` | downloading the agents' files | no download |
| `documents`, `uploads` | the Documents page, large files | attachments are not kept |
| `screen` | the agents' screen | no Screen button |
| `apps` (*account*) | connected apps | no Apps window |
| `crons` | reminders that come back in the conversation | they come back nowhere |
| `routines` | the Routines page and cards, your time zone | routines are invisible in the app and run on server time |
| `triggers` | routines that start when something happens | timed routines only |
| `reminder-actions` | Done and Later on a reminder, its bubble and notification | no buttons |
| `mac`, `browser` | the Mac terminal and browser | off |
| `device` | what agents can read on Mac and iPhone | the settings show, but agents read nothing |
| `memory` | the server's memory read in under a second | an older, slower path |
| `memory-search` | an agent's own memory loses nothing: what doesn't fit is searched | only what fits is read |
| `memory-journal` | memory history, lines under answers, Undo | Orion's memory as before |
| `brief`, `brief-meetings`, `brief-drafts` (*account*) | the Today page, meeting prep, ready drafts | no Today page |
| `night-facts` | "Learned last night" in Today | — |
| `vault` | the vault, agents signing in on their own | sign-ins go through Take control |
| `lessons` | the mistakes notebook | the card asks to update the server |
| `views` | views synced across devices, connected apps' views | views stay on the device |
| `library` | library pins on every device | pins stay on the device |
| `brain` | the brain: the page, its tools, promises in the brief | none of it |
| `brain-mail` (*account*) | filling the brain from your e-mails at night | — |
| `sends-review` | what you asked for leaves without the window, send rules | every send opens the window |
| `trust` | trust levels, read and change cards, Permissions, the journal | no levels; cards as before |
| `projects` | the Projects page and the Dev agent | neither |
| `mail-direct`, `agenda-week` (*account*) | reading and archiving in the Mail view; your calendar around proposed slots | the agent does it in the conversation |
| `agent-mail` (*account*) | agents' own mail addresses | none |
| `jev-ack`, quick decisions (*account*) | a 0.2 s model decides who answers in groups and what a short "ok" needs | the agent decides, a little slower |

The side question, approvals, the agent's questions and rich answers need nothing beyond Hermes.

# Orion Desktop

Orion is a macOS app for talking to your [Hermes Agent](https://github.com/NousResearch/hermes-agent) agent (Nous Research).

The agent runs on your server. Orion is its client: conversations, agents, groups, connected apps. The app talks to your server, where Orion Sync relays to Hermes. With an Orion account, it also talks to compte.orionspace.app, only to sign you in (your email and a code); with your own server, to nothing else. No conversation goes anywhere else.

Orion is an independent project, not affiliated with Nous Research.

> **Status**: version 0.2, macOS only (Keychain, `textutil`, notifications).
> - Signed (Developer ID) and notarized by Apple: download the `.dmg` from [orion-releases](https://github.com/thanhtran0302/orion-releases/releases/latest) and drag Orion into Applications. It updates itself.
> - To develop: `pnpm dev`, but not at the same time as the installed app (same data files).
> - Publishing a version: [docs/empaquetage.md](docs/empaquetage.md#5-publishing-a-version-from-the-mac).
>
> All features, on Mac and iOS, explained with diagrams: [docs/fonctions.md](../../docs/fonctions.md).

## Requirements

- A Mac, with Node.js 22 or later and [pnpm](https://pnpm.io) 10.
- **Hermes Agent 0.22 or later**, with its API server turned on.
- **Orion Sync** in front of it, on the same server, over HTTPS. The Mac no longer talks to Hermes directly. Two ways:
  - **Your own server, no account needed**: Orion Sync with the `key-signin` feature (its version from this repository), installed by hand ([apps/sync](../sync/README.md#installing-on-the-server)), with `HERMES_API_KEY` equal to Hermes's `API_SERVER_KEY`.
  - **With an Orion account**: Orion Sync 0.13.0 or later, linked to your account. On a client's server, one command installs everything, with an install code given by OrionSpace.

### Turning on Hermes's API server

On the Hermes machine, add these lines to `~/.hermes/.env`:

```bash
API_SERVER_ENABLED=true
API_SERVER_KEY=<your key>
```

Generate a long key with `openssl rand -hex 32`. Then restart the gateway:

```bash
hermes gateway restart
```

The API listens on `127.0.0.1:8642`, and Orion Sync, on the same machine, relays it. To publish the server over HTTPS (nginx, Cloudflare), follow [docs/serveur-distant.md](docs/serveur-distant.md).

## Installation

To use it: download the `.dmg` from [orion-releases](https://github.com/thanhtran0302/orion-releases/releases/latest) (`arm64` for Apple Silicon, `x64` for Intel), open it, and **drag Orion into Applications from the Finder**. An app launched without this drag runs from a copy isolated by macOS and can't update itself: Settings, Advanced, says so.

To develop it, in this folder:

```bash
pnpm install
pnpm dev
```

- `pnpm dev` starts the app in development mode. The interface hot-reloads, and the app restarts by itself if the main process changes.
- `pnpm install` also renames the development `Electron.app` to “Orion”, for the Dock, and gives it the sentences macOS shows when Orion asks for access (`scripts/dev-app-name.mjs`).
- `pnpm dev`, `pnpm build` and `pnpm dist` first build `OrionAccess.app` (`scripts/build-access.mjs`, with `swiftc`): the small program that reads location, contacts, calendar, reminders and photos for the agents, when the user allows it (`native/`, `src/main/deviceNative.ts`). Without Xcode or its tools, Orion works without this data.

Other commands:

```bash
pnpm build && pnpm start                       # from the build
pnpm typecheck                                 # type checking
pnpm test                                      # tests (the Mac terminal's command judge, the device data text…)
APPLE_KEYCHAIN_PROFILE=orion-notary pnpm dist   # signed and notarized .dmg and .zip, in release/
```

## First launch

Orion opens on the sign-in page. Two ways in:

**Your own server, no account needed**: tap **Use your own server**, then give:

1. The **server address**: Orion Sync's, for example `https://orion.example.com` (`https://` is added if missing). Not Hermes's port 8642.
2. The **Hermes API key**: the `API_SERVER_KEY` from `~/.hermes/.env`.

Orion checks that it really is Orion Sync (`/orion/v1/health`, with `key-signin`), then the server exchanges the Hermes key for a **device key** for this device (`POST /orion/v1/auth/key`). The Hermes key is only used once: Orion doesn't keep it. A wrong key, an address that isn't Orion Sync, or a server that isn't up to date each have their own message.

**With an Orion account**:

1. Your **email**, then **Get a code**.
2. The **6 digits** received by email. Pasting the code works; it's sent automatically at the 6th digit.
3. Orion finds your server on its own (compte.orionspace.app), registers with it and gets its own **device key**. If your account doesn't have a server yet, the page says “We're preparing your server”, with **Try again**.

Either way, the device key is encrypted with the Keychain, then your conversations arrive. After **Sign out**, the page comes back to the same way in.

Then, in Settings (⌘,):
- **Account**: your email (or your server's address) and **Sign out**.
- **Devices**: your connected devices, their last visit, and **Disconnect** to cut one off (a lost phone, for example). A disconnected device goes back to the sign-in page.

**In development**:
- `pnpm dev` uses the same data folder as the installed Orion (`~/Library/Application Support/Orion`): don't run both at the same time. For a separate folder: `pnpm build`, then `node_modules/.bin/electron . --user-data-dir=/tmp/orion-dev`.
- For a local orionspace.ai (`pnpm dev` in [apps/account](../account/README.md)), create a `.env` file in this folder:

  ```
  ORION_ACCOUNT_URL=http://localhost:8787
  ```

  It's only read in development, never in a packaged app. It's in `.gitignore`: never commit it, and give it 600 permissions (`chmod 600 .env`).

## Features

- **Conversations**: each conversation has its session on the server, so Hermes keeps the context. You follow the reply live: text, tools used, approval requests. The Stop button stops everything. A task still running when the app closes is resumed at the next launch. If the last reply fails or is interrupted, “Retry” redoes it in the same bubble (in a group run by Orion Sync, the service redoes the turn). “Copy” copies a reply (on hover on Mac, under the bubble on iPhone) or your own message (on hover on Mac), formatted for Mail, Notes or Gmail and as clean text for everything else, with Orion's blocks rewritten without JSON or file paths (`src/shared/copy.ts`, `src/renderer/src/lib/copy.tsx`); right-clicking a message also offers “Copy as Markdown”. A wide table scrolls sideways, opens full screen with zoom, and copies for a spreadsheet (`TableTools.tsx`).
- **Side question** (⌘J, the “?” bubble at the top right; on iPhone, the header menu or a long press on a reply): a question about the conversation (“What's FTTH?”), asked in a panel alongside, even while the agent is working. On a selected passage of a reply: “Explain”, “Shorten” or “Tone” (simpler, more polite, more direct, warmer; “More…” on iPhone). Neither the question nor the answer enters the conversation or the agent's session: each question runs in a throwaway session that gets the end of the conversation (`conversation_history` of `/v1/runs`), deleted afterwards. The agent does nothing there: at the first tool or go-ahead, it stops, and the app offers to ask the question in the conversation. The answer can be copied, goes into your message, and counts toward the week's usage. Once the panel closes, everything is erased. In the code: `src/main/aside.ts`, `src/main/asideText.ts`, `src/renderer/src/components/AsidePanel.tsx`.
- **Threads** (ticket 24): “Continue in a thread” on a message (right-click, long press on iPhone) or “New thread” in the header menu opens, in a direct conversation, a conversation alongside with the same agent, which replies while the original conversation works. Three threads at most; under their agent in the list, with “Thread of “…” · Go back”; “Bring back to the conversation”, “Close the thread”. Its first message gets the end of the original conversation. Deleting the conversation deletes its threads. In the code: `src/shared/threads.ts`, `src/main/threadText.ts`. [docs/fonctions.md](../../docs/fonctions.md#les-fils).
- **Jev** (if the server announces it): in a direct conversation, “This is more for Gabrielle · Ask them” under a message another agent would handle better (the agent here still replies); and a side question that asks for action is recognized right away. In the code: `src/main/jev.ts`, and [apps/sync](../sync/README.md#the-right-agent-and-the-side-question).
- **Approvals**: when the agent wants to take a sensitive action, a card asks you: allow once, for the whole conversation, or decline. Only the choices Hermes accepts for this request are shown.
- **The agent's questions**: when it needs you to continue (a city, a date, an option), a card shows its question and its choices (4 at most, with its advice). One click answers, or several boxes then Send, or a free answer. The task resumes right away.
- **Subtasks and “Ongoing”**: an agent can start subtasks in the background (Hermes's delegate_task), which continue after its reply. A card under the reply shows them (each task, the timer, “Stop”), and the “Ongoing” screen (the “2 in progress” pill at the top of the list, when something is working) lists everything that's working, on all your devices. When the results come back, the agent takes over again on its own to give the follow-up. With Orion Sync, the service tracks them and restarts the agent, even with the app closed (`apps/sync/src/delegations.ts`); without it, the app does, as long as it's open. Hermes has no command to stop them: “Stop” asks the agent, within a few seconds. In the code: `src/main/delegations.ts`, `src/main/ongoing.ts`, `src/renderer/src/components/Delegations.tsx` and `OngoingPage.tsx`.
- **Nothing goes out without your go-ahead**: an email or message an agent wants to send through your apps waits for your decision, with the exact preview (account, recipients, subject, text, attachment) in the “Before it goes out” window, which opens by itself, and a notification. Requires Orion Sync 0.26.0 ([apps/sync](../sync/README.md#sends-on-your-behalf)). In the code: `src/main/sends.ts`, `src/renderer/src/components/Sends.tsx`.
- **Waits**: when an agent is waiting for an answer by email (a job application), a “Waiting for: … · Cancel” line under its reply; your server watches your emails and the agent picks up on its own when it arrives, or at the deadline. Requires Orion Sync 0.25.0 ([apps/sync](../sync/README.md#waits)). Above the message field, a pill as long as a wait is open in the conversation, which expands (`WaitPill.tsx`). In a group run by the service, it needs `waits-led`, otherwise the instructions don't mention it. In the code: `src/main/waits.ts`, `src/shared/waits.ts`, the block in `Proposals.tsx`.
- **The morning brief** (the menu at the bottom left, “Today”): once turned on, your server reads your new emails and your calendar every 30 minutes, without making your agents work, and prepares the Today page: what's waiting for you in Orion (go-aheads, questions, sends, failed routines), your day (with “Join” for a video call; with `brief-meetings`, a collapsed “To prepare” under a meeting less than 4 hours away, and a reminder 10 minutes before: the server pushes it to the iPhone and marks it in the record, the Mac notifies when it receives it, `src/main/meetingText.ts`), your important emails and why (“Prepare a reply”: Orion writes a draft in Gmail; “Dismiss”), what your routines did overnight and the ideas. It opens by itself once a day when it has something; a “Today” pill says it has something new; a notification in the morning, at the chosen time (Settings, “Morning brief”, with what matters to you). Requires Orion Sync 0.27.0 ([apps/sync](../sync/README.md#the-morning-brief)). In the code: `src/main/brief.ts`, `src/renderer/src/components/TodayPage.tsx`, `src/renderer/src/lib/brief.ts`.
- **Routines** (the menu at the bottom left): what your agents do on their own, at a set time, a reminder written as is or a task the agent actually does, whose result arrives in a conversation with a notification. You create them by asking an agent (a “Scheduled” card under its reply: Edit, Pause, Cancel), on the Routines page, or from a conversation's menu (“Schedule a routine”). The card changes everything: name, message or instructions, schedule (once, every day, certain days, every N minutes), conversation; and Pause, Run now, Delete, the latest runs. The page sorts them (Needs a look, Active, Paused, Finished) and has a Week view. At the top, the overnight ideas: what you ask for often, which Orion offers to do on its own (“Yes”, “No thanks”). A failure notifies; a missed run or a routine back on track leaves a discreet line. Times are in your time zone, not the server's; when traveling, Orion offers to keep your home time or switch to local time. Requires Orion Sync 0.21.0 ([apps/sync](../sync/README.md#routines)). In the code: `src/main/routines.ts`, `src/shared/schedule.ts`, `src/renderer/src/components/RoutinesPage.tsx`, `RoutineDialog.tsx` and `RoutineCard.tsx`.
- **Agents' files**: when an agent makes a document for you (a PDF, a spreadsheet, a presentation…), a card with its name shows with “Download”; on the Mac, it lands in Downloads, on iPhone in the share sheet. A file path written in a reply also becomes a button with its name. Requires the Orion Sync service and the Hermes dashboard (`hermes serve`, like the agents' screen): `apps/sync/src/files.ts`, `src/main/files.ts`, `src/renderer/src/components/Files.tsx`.
- **Nothing technical on screen**: no file path, no server, software, model or provider name, no command, no raw server error (`src/shared/paths.ts`, `src/shared/errors.ts`, and the agents' instructions in `persona.ts`). Except for Orion's creator, whose server announces `creator` ([apps/sync](../sync/README.md#the-creators-server)): their agents talk to them about the behind-the-scenes when they talk about Orion, and the engine's real name is shown (`src/main/selfText.ts`, `src/renderer/src/lib/creator.ts`). A go-ahead request says what the agent wants to do in plain words; the command stays collapsed under “Show details”.
- **Usage** (Settings): the share of your weekly limit your agents used, as a percentage, by agent and day by day, and the previous weeks. Reset on Monday at 00:00. The limit ($50 per week by default) is set in Settings, Advanced, the same on all your devices; going over it stops nothing (`src/shared/week.ts`, `src/main/usage.ts`).
- **Attachments**: images are shrunk and sent to the agent. For documents (PDF, Word, RTF, ODT, HTML, text), Orion extracts the text on your Mac.
- **Documents**: every file you send is kept on your server, with its text, and your agents reuse them: before asking you for a document (résumé, ID, proof document), they check whether they already have it and whether it's up to date, and only ask you to confirm. When reading it, the agent describes it (category, description, document date). The Documents page (the menu at the bottom left) shows them, with a preview (image, a PDF's pages, or text), and ways to download, rename, upload a new version, delete or add. Requires the Orion Sync service ([apps/sync](../sync/README.md#documents)). In the code: `src/main/documents.ts`, `src/renderer/src/components/DocumentsPage.tsx`, `DocumentViewer.tsx` and `PdfView.tsx`.
- **Agents**: Orion, the lead agent, can do everything with the server's tools. You create other agents with a first name, a role, a mission and a color. Orion can also suggest some: nothing is created without your click.
- **Groups**: several agents in the same conversation. Only those the question concerns take part: with several, they confer and then one of them replies for all. Or on @mention, of an agent or a whole group.
- **Pinned**: a strip at the top of the list. Orion is always first there, larger, with its halo, its star and its state. Then the agents, groups or conversations you pin from their menu (“…”, or a long press on iPhone), smaller. They leave the list, and pinning (`pinnedAt`) follows your other devices through sync.
- **Memory**: Hermes's for Orion, and each agent's own memory, kept on your Mac. Orion's card reads Hermes's through Orion Sync, in less than a second ([below](#agents-memory-and-groups)).
- **Skills** (the menu at the bottom left): the methods your agents follow for a recurring task (booking a train, cancelling a subscription). “Installed”: what your server has, by origin (written for you, added, built-in), and who uses them; a tap shows the method, changes who uses it, edits it or deletes it. “Find”: a showcase (everyday, technical, provided with your server) and search in the community catalogs, with a preview and the server's check before installing. “New”: write your own. Each agent's card has a “Skills” tab; when you ask an agent to remember how to do something, it suggests a “Create the skill” card. Requires Orion Sync 0.37.0 ([apps/sync](../sync/README.md#skills)). In the code: `src/main/skills.ts`, `src/renderer/src/components/SkillsPage.tsx`, `SkillDialogs.tsx`, and `SkillProposal` in `Proposals.tsx`.
- **Dedicated profile** (optional): an agent can have its own Hermes profile, with its memory, its skills and its computer.
- **Connected apps**: Gmail, Calendar, Drive, GitHub, Notion, Slack, Linear… A click opens the authorization in your browser, on behalf of OrionSpace, and several accounts per app. When an agent needs an app that isn't connected, or whose account has expired, it shows a “Connect” card in its reply; once connected, it picks up the task on its own.
- **Formatted replies**: headings, tables, callouts, and cards with photo, price and link for listings, products or places.
- **Your Mac's terminal** (optional, Settings, “This Mac”): agents run commands on your Mac. Reading goes through on its own; what changes something or touches sensitive files waits for your go-ahead, once or forever, and everything can be removed or turned off with a click. Requires the Orion Sync service ([apps/sync](../sync/README.md#the-macs-terminal)). In the code: `src/main/mac.ts`, `src/main/macCommand.ts`, `src/renderer/src/components/MacApproval.tsx`.
- **Your Mac's browser** (optional, Settings, “This Mac”): agents browse in your browser (Dia, Chrome 144 or later), in a window of their own, with your accounts, as long as Orion is open. You need to check “Allow remote debugging” in the tab Orion opens, then “Allow”. Orion uses it unless refused in its card; the other agents, if their card says so. You can take control in that window. While an agent browses, a band at the top of the screen (“Léa is using Dia”) and an icon in the menu bar show it, with **Take control** and **Stop**. Requires the Orion Sync service ([apps/sync](../sync/README.md#the-macs-browser)). In the code: `src/main/browserControl.ts`, `src/main/macBrowser.ts`, `src/main/browserBand.ts` (the band and the icon, page `src/renderer/band.html`).
- **Settings** (the menu at the bottom left, or ⌘,): your first name, informal or formal address, the theme, the text size, notifications.

Shortcuts: ⌘N new conversation · ⌘, settings · ⌘J side question · Return send · Shift + Return new line.

## What depends on your server

Orion adds no tools: the agent has your Hermes's. Some features therefore need a little preparation on the server side.

### Quiet tasks

Hermes has no API for memory. With Orion Sync 0.20.0 or later (feature `memory`), the service reads it through the Hermes dashboard, without the agent ([apps/sync](../sync/README.md#the-agents-memory)). Without it, Orion has the agent run a short `python` command, in a temporary session deleted afterwards (`src/main/quiet.ts`), and reads the tool's exact result: nothing is copied by the model. Adding or removing a memory always goes through the agent's `memory` tool, in such a session.

For the command, you therefore need:
- the agent to have a terminal, with `python` on the server, that sees Hermes's files (not the sandbox);
- these commands not to ask for approval. Otherwise, Orion stops the task and offers to go through a conversation.

### The agent's questions

They go through Hermes's `clarify` tool, which isn't turned on by default for the API (the CLI and Discord have it). On the server:

```bash
hermes tools enable clarify --platform api_server
```

Without it, the agent asks its question in its reply, as text.

### Connected apps

Gmail, Calendar, Drive, Slack, Notion, Linear, GitHub… go through **Composio**, behind compte.orionspace.app, which alone has its key. Your server is linked to it by its server key (`ACCOUNT_SERVER_KEY`), and Hermes gets the tools through Orion Sync's `orion-apps` MCP server. The principle and the contract: [docs/connecteurs.md](../../docs/connecteurs.md); installing on your server: [apps/sync/README.md](../sync/README.md#connected-apps).

- Each provider's authorization screen shows **OrionSpace**: each app has its own OAuth app in our name, at the provider. An app without one isn't offered.
- Nothing to set up on the server for Google or Slack: no Google client, no Slack app, no `gh`.
- Nous's connectors are turned off (`tools.connectors.enabled: false`): their screen showed “Hermes Agent”.

## Agents, memory and groups

- **Orion, the lead agent**, can do everything with the server's tools. It also suggests agents and groups: it writes ` ```orion-agent ` and ` ```orion-group ` blocks (JSON), which the app shows as “Create…” cards. To delete an agent, it writes an ` ```orion-agent-remove ` block (`{"name": "Prénom"}`), shown as a “Delete…” card. Nothing happens without your click. Each task gives it the up-to-date list of your agents (`src/main/rosterText.ts`): it takes precedence over its memory and old conversations, which still have agents deleted since, and it no longer suggests those.
- **An agent** has a first name, a role, a mission and a color (`src/main/agents.ts`). Its identity goes with each task (`src/main/persona.ts`). Each conversation has its own session on the server.
- **Deleting an agent**: in the list (swipe left on iPhone, right-click or “…” on Mac), in its card, or through Orion's card. Its direct conversations are erased with it, on all your devices, and it leaves its groups. Its latest conversation alone is deleted from the conversation.
- **Memory**:
  - Hermes's general memory (`memory` tool) is Orion's. All agents use it as context, but it's only shown in Orion's card. With Orion Sync 0.20.0 or later, the card reads it through the service, without the agent (`GET /orion/v1/memory`); without it, through a command the agent runs, which fails when its terminal is in the sandbox ([Quiet tasks](#quiet-tasks)). Adding or removing a memory goes through the agent's `memory` tool (`src/main/memory.ts`).
  - Every other agent has its own memory, focused on its role (`src/main/agentMemory.ts`), kept on your Mac. It goes with each of its tasks. The agent fills it in itself with an ` ```orion-memory ` block (shown as “Remembered: …”). You manage it in its card: it's instant, without a task on the server.
  - An agent with a dedicated profile has its profile's memory on the server.
- **A group** brings together at least two agents (`src/main/orchestrator.ts`). The agents speak one after the other:
  - **Round table**: the specialists first, Orion last to coordinate. Each can answer PASS (hidden message).
  - **On mention**: only the @mentioned members reply, otherwise Orion.
  - An agent that @mentions another hands it the floor.
  - **@group**: mentioning a group means mentioning all its members. In a group, it's suggested first, then its members and your other groups; elsewhere (Orion, an agent, a free conversation), your agents then your groups. The members of a mentioned group come to reply one after the other, Orion last; in another group, they come as guests (their instructions tell them so).
  - At most N agent replies per message (3, 6 or 10). The Stop button stops everything.
  - Each member has their own session in the group and only gets the messages they haven't seen yet.
- **A group run by the server**: if the server's Orion Sync service offers it ([apps/sync](../sync/README.md#groups)), it runs the groups, not the app (`src/main/groups.ts`). The Mac and the iPhone then show exactly the same thing:
  - only the relevant members take part (a relevance score per member, with a threshold); no one when your message doesn't call for a reply (“thanks”);
  - with several, they confer privately (collapsed under the reply: “Discussion”), then the best placed replies alone, on behalf of the group;
  - @mentions and “On mention” mode work as before; @group makes all members take part (at most 4), and Orion writes the reply; the Stop button and go-aheads go through the service.

### Giving an agent its own Hermes profile

By default, all agents run on the default Hermes agent. They share its tools, its long-term memory and its computer; only their identity and their conversations are separate.

A Hermes profile is a separate agent: its config, its memory, its skills, its sessions and its computer. The default gateway serves all profiles at the same address, under `/p/<profil>/`. Each prefix requires the profile's key; the main key is refused there.

1. On the server, as the user running Hermes, create the profile:

   ```bash
   hermes profile create lea --clone
   ```

   `--clone` copies the default agent's config (model, provider keys), skills and memory, which then diverge. Without `--clone`, the profile starts empty: configure it with `hermes -p lea setup`.

2. Give it its key, in `~/.hermes/profiles/lea/.env`. First remove `API_SERVER_ENABLED`, `API_SERVER_PORT` and `API_SERVER_KEY` copied by `--clone`: the default gateway serves the profile.

   ```bash
   sed -i '/^API_SERVER_\(ENABLED\|PORT\|KEY\)=/d' ~/.hermes/profiles/lea/.env
   echo "API_SERVER_KEY=$(openssl rand -hex 32)" >> ~/.hermes/profiles/lea/.env
   ```

3. The gateway sees the profile in about 30 s (otherwise `hermes gateway restart`). Check with `hermes -p lea gateway status`. From the Mac, `curl <adresse>/p/lea/v1/health` answers 200; a 404 “Unknown or unconfigured profile” means an unknown profile or one without a key.

4. In Orion, open the agent's card, “Advanced: dedicated profile on the server”: profile name (`lea`), key (`grep API_SERVER_KEY ~/.hermes/profiles/lea/.env`), then **Test** and **Save**.

What happens next:
- Its tasks go to `/p/<profil>/v1/...`, in a direct conversation as in a group. The app puts its device key there; Orion Sync replaces it with the profile's.
- The profile is noted on each reply: Stop, approvals and resuming at launch target the right profile, even if the card changes in the meantime.
- The key goes to your server once: Orion Sync tries it with Hermes, then keeps it. It's kept neither on your devices nor in sync.
- Orion, the lead agent, stays on the default agent.

To go back to the default agent, clear the profile name in the card. The server forgets the key as soon as no agent uses this profile anymore.

## Connecting apps

The “Connect apps” button (`AppsDialog.tsx`) opens the list of apps your server offers, and your accounts. Everything goes through your server, without the agent (`src/main/account.ts`, `/orion/v1/apps/…`): the list arrives in a second.

1. **Connect** opens the authorization directly in your browser (on iPhone, the built-in browser), on behalf of OrionSpace.
2. You choose your account and authorize. The provider comes back to compte.orionspace.app, which says “Done”.
3. Orion rereads your accounts every 2 seconds, and as soon as you come back to the app: the new account appears, with its address or workspace.

**Several accounts** per app: **Add an account**. Each has a name (“Gmail”, “Gmail 2”, or the one you choose with the pencil), which the agent uses to choose which one to take. An expired account is **reconnected** keeping its name; **Disconnect** revokes access at the provider when it allows it.

**The agent's first reflex** (`src/main/reflexText.ts`, at the top of its instructions): search your apps itself before asking you anything (never a photo or a scan of what it can find), then take the problem in hand. Each task carries the list of your connected accounts (`src/main/connectedApps.ts`): reread when the service is reached, then before a task if it's more than 2 minutes old (at most 1.5 s of waiting), and kept up to date by the Apps window.

**From a conversation**: when the agent needs an app that isn't connected, or a tool tells it the account has expired, it writes an ` ```orion-connect ` block (`{"toolkit": "gmail", "app": "Gmail", "why": "…", "account": "Travail"}`, `account` optional) and ends its reply. The app shows it as a card (`Proposals.tsx`, `src/renderer/src/lib/connect.ts` and `connections.tsx`):

- **Connect** (or **Reconnect** an expired account, which keeps its name) opens the authorization like the window, then follows the account. Once connected, the app answers the agent “It's connected: Gmail (…). You can continue.”, in the card's conversation, even if you opened another one in the meantime. A key-based app too: the account created by the form takes the link's place.
- **The app closed during the authorization** (with Orion Sync 0.47.0, feature `apps-resume`): the conversation goes with the link, and your server restarts the agent, with the same text. A single resume: before restarting, the app asks the server whether it's still its turn (`window.orion.apps.resuming`); **Cancel** tells it too (`forget`). An older server gets nothing more.
- **Already connected** elsewhere (Apps window, another device): the card says so, and offers **Continue** under the last reply. Only the device that clicked restarts the agent on its own.
- **An app your server doesn't offer**: **See the apps** opens the window, with the search filled in.
- Blocks in old conversations, from before connectors (`{"app": "Slack"}`), are recognized by their name.

## Your data

Everything Orion keeps stays on your Mac, in `~/Library/Application Support/Orion/`:

| File | Contents |
|---|---|
| `settings.json` | Your server, your encrypted device key (Keychain), its ID and your email |
| `conversations.json` | Conversation and group history |
| `agents.json` | Your agents |
| `agent-memory.json` | Each agent's own memory |
| `preferences.json` | Profile, appearance, notifications |
| `sync.json` | Sync state with your other devices |
| `documents.json` | Your documents' records (the files themselves are on your server) |

Orion only talks to your server, and, with an Orion account, to compte.orionspace.app to sign you in. You can clear the history in Settings.

**Sync**: Orion Sync, on your server ([apps/sync](../sync/README.md)), keeps your agents, groups, conversations and agent memories the same on your Mac, your iPhone and your iPad. They also stay on each device. Keys never travel: each device has its own.

## How it works

- **The main process talks to Hermes**, through Orion Sync: `src/main/hermes.ts`. The device key never goes through the interface. Signing in is in `src/main/account.ts` and `src/main/signin.ts`.
- **Each message starts a run** (`POST /v1/runs`) in the conversation's Hermes session. Without a network at the start (`shared/outbox.ts`, `sendFailure`), the message waits in the outbox (`src/main/outbox.ts`) instead of an error reply, then goes out on its own with the same `Idempotency-Key`; the reply only goes to the other devices once its run has started (`holdBack` in `sync.ts`). A reply that failed because all engines are overloaded (`engineBusy`) goes out again on its own later, through “Retry”, from the device that ran it (`src/main/busyRetry.ts`, rules in `shared/busy.ts`, ticket 21).
- **The sync stream has a watchdog** (`src/main/watchdog.ts`): each frame and each “: keepalive” (every 15 s) is a sign of life; 40 s without one, the “Connection lost” band and an immediate reconnection, then from 0.5 to 10 s.
- **The app follows the run live** (`/v1/runs/{id}/events`): text as it comes, tools used, approval requests. It also rereads the run's state every 2.5 s, in case the stream cuts out.
- **The Stop button** calls `/v1/runs/{id}/stop`.
- **Approvals** are sent to `/v1/runs/{id}/approval`.
- **Replies are formatted** (`MessageItem.tsx`, `Cards.tsx`). The agents' instructions (`persona.ts`) ask them for clear Markdown: headings, bold for key figures, tables to compare, callouts for advice, and the real link of each source.
  - Concrete items (listings, products, places, offers) arrive in an ` ```orion-cards ` block (JSON): the app shows them as cards with photo, price, colored badges (`good`, `warn`, `bad`, `info`), details and a “See on…” button.
  - A reply with cards, a table, an image or headings is shown as a document, without a bubble and full width.
  - A step you have to do yourself on the agent's screen (sign-in, code received by text, CAPTCHA) arrives in an ` ```orion-screen ` block (`{"task": …}`): the app shows it as a “Your turn” card. “Take control” opens the screen full size and gives you control; “Give back control” gives it back and answers the agent “Done, you can continue.”. It also works on iPhone and iPad ([apps/mobile](../mobile/README.md#what-changes-compared-to-the-mac)).
  - A raw address shows as the site's name. Clicking an image opens it full size in the browser.

### Actual format of Hermes events

Observed on 0.21.5. Hermes doesn't use the SSE `event:` field. The type is in `data.event`:

| `data.event` | Useful fields |
|---|---|
| `message.delta` | `delta` |
| `tool.started` | `tool`, `preview` |
| `tool.completed` | `tool`, `duration`, `error` |
| `reasoning.available` | `text` |
| `run.completed` | `output`, `usage` (`input_tokens`, `output_tokens`, `cache_read_tokens`) |

Since 0.22, approvals and questions are in `pending_controls` of the run's state (`GET /v1/runs/{id}`), with `kind` (`approval` or `clarify`), `prompt_id` and `execution_generation`; the app also handles the `approval.request`, `clarify.request` and `*.settled` events. A question carries `question` (Hermes adds a line “Reply "skip" to skip this question.”, in its language, which the app removes), `choices` (the first one marked “(Recommended)”) and `multi_select`. Answers (`/approval`, `/clarify`) must contain exactly `request_id`, `execution_generation` and `choice` or `answer`: a choice's label, a text, or a JSON array of labels for several choices.

When the engine is overloaded, seen on the server with Hermes 0.22.5 (ticket 21): Hermes retries 3 times, moves to the next one in `fallback_providers` (reread while running, without a restart), then, if none is left, waits up to 5 cycles of 15 to 60 s (`agent.auto_recovery_cycles`) before failing. For an overload, another model from the same provider counts as a backup (only the same model is skipped, `agent/backend_identity.py`). A switch leaves no trace in the event stream (no `message.interim`, no status line), and the `runtime` of `run.completed` arrives empty on `/v1/runs` (`{"provider":"","model":""}`). Only the session says so: `GET /api/sessions/{id}` → `session.model` is the model that made the last reply, and goes back to the agent's on the next reply (`main/engines.ts`). A reply that fails anyway ends with a text containing “429” or “overloaded” (`engineBusy`, `shared/errors.ts`).

How a run ends, read in `gateway/platforms/api_server_runs.py` (0.22.2): a Stop gives `run.cancelled`; `run.interrupted` only comes from a gateway stop or restart (“Gateway shutdown interrupted the run.”), and the app shows it as a cut, not as “Stopped”. A run started with `Idempotency-Key` is kept on disk: after a restart, `GET /v1/runs/{id}` reports it `interrupted` (“The gateway restarted before this run settled.”). Without a key, or an hour after it ends (`_RUN_STATUS_TTL`), it answers 404 `run_not_found`: two 404s in a row, and the app (`follow.ts`) as well as the service (`groups.ts`, `watch.ts`) end the reply saying so, instead of waiting for it forever. The `/events` stream carries `id: <seq>` and accepts `Last-Event-ID`; without it, it replays everything from the start.

## Visual identity

- **Logo** (`build/icon.svg`, `src/renderer/src/components/OrionMark.tsx`): the mascot of Orion, the lead agent, in the same style as the agents' mascots (a shape and two eyes). Its smile is Orion's belt (three stars), and Betelgeuse (orange, human warmth) shines as a badge. Its avatar in the app (`AgentAvatar`) uses the same eyes, belt and badge. Below 40 px, the belt becomes three dots.
- **Colors**: the starry night for the sidebar and your messages, the warm daylight for the conversation. Betelgeuse's orange is for human moments (“Done”), purple and blue for action.
- **Typefaces**: Sora for headings and the ORION name, the system font for the rest.
- **Voice**: speaks to you directly, short sentences (“Tell me what's bothering you. I'll take care of it.”). The agent introduces itself as Orion, thanks to the instructions sent with each task (`src/main/persona.ts`).
- **Orion knows itself**: the instructions tell it that it's Orion, also called OrionSpace, what the app does, its version, and where to read what's new: the public release notes in `orion-releases` (`src/main/selfText.ts`). So it answers “what's new?” or “how do I do X in Orion?” instead of talking about an unknown product.
- **Dock icon**: `build/icon.png`, generated from the SVG with `./node_modules/.bin/electron scripts/render-svg.mjs build/icon.svg build/icon.png 1024 --mac`.
- **Name in the Dock**: in development, macOS shows the name of the `Electron.app` bundle (`app.setName` only changes the menu). `scripts/dev-app-name.mjs` renames it “Orion” in its `Info.plist`. It runs again after each `pnpm install` (`postinstall`).

## License

MIT. See [LICENSE](LICENSE).

Hermes Agent is a Nous Research project, also under the MIT license.

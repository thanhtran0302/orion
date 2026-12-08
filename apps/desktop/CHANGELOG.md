# What's new in Orion

Every version of the app (Mac, iPhone, iPad), newest first. After an update, the app shows what's new once; Settings, “What's new”, shows them all. The same notes come with the version in orion-releases.

One version = one `## <version> · <date>` section, added at the top before publishing (a test checks that it matches `package.json`). Write for the user: what they see and where, the feature's name in bold, no jargon.

## 0.2.68 · December 8, 2026

**Your own server, no account needed**: on the sign-in page, “Use your own server” only asks for your server's address and the Hermes API key. Your server gives the device its own key; the Hermes key doesn't stay on the device. Requires Orion Sync 0.50.0.

- **In Settings**, the account row shows your server's address, and signing out says so. The account space doesn't appear: there isn't one.
- **On iPhone**: opening Settings no longer leaves a blank screen.
- **Your server** (Orion Sync 0.50.0): signing in with the Hermes key (`KEY_SIGNIN`, on by default, 10 attempts per minute), and `WEB_ORIGINS` to open your server to your own Orion Web.

## 0.2.67 · November 12, 2026

Another round of fixes, on the Mac, the iPhone and your server. Nothing new to learn. The server fixes require Orion Sync 0.49.3.

- **A message that fails comes back to the field**: if sending doesn't go through (an attached folder, a file moved in the meantime), your text and attachments come back instead of disappearing. Dictated text is added to your draft instead of replacing it.
- **Replies resumed at launch finish**: if the app was quit (or closed by iOS) during a reply, the messages you had queued go out afterwards, the agent no longer gets your question twice, and the searches it had started in the background come back. A reply that finished while your Mac or iPhone was asleep no longer turns “Interrupted” on waking, and after a disconnection a reply no longer stays “in progress”.
- **The conversation follows what arrives**: an “Allow” card, a “Sending in 10 s… Cancel” or an image that finishes loading stays visible at the bottom of the conversation, without scrolling down.
- **Esc does what you expect**: in a field, it no longer leaves the page (or what you were typing); when a menu or a window is open, it no longer closes the side question.
- **On the Mac**: clicking a notification reopens the window if you had closed it. “Close the thread” always takes you back to the original conversation.
- **On iPhone**: an agent or a group you just created opens its conversation, not the last page you saw. Two downloads at once no longer erase each other. Offline abroad, a message waits 12 hours like anywhere else before giving up. The app keeps fewer photos in memory.
- **Forms, routines and views**: a number field clears so you can type “30” (it no longer becomes “130”); a form sent from full screen also freezes in the conversation; a correction in the memory import, an edit to an email draft or a note on a card is no longer lost when you tap a button right after; a double tap on “Add to my calendar” no longer creates two events; an “all day” event shows without “1 h”; the new version of a document shows up; “tomorrow” and “yesterday” stay right when the clocks change; a “When a message arrives” routine no longer fires for a message received before it existed.
- **Your secrets better kept**: a bank card followed by its expiry date or code, or an IBAN followed by a number, is properly removed from an exported team. A secret memory you removed no longer goes back into your agents' instructions. A damaged agent memory file is set aside instead of starting over from scratch.
- **A sturdier server** (Orion Sync 0.49.3): an email containing a cut-off emoji no longer blocks incoming mail; after a restart, routines on a web address and your agents' mail resume right away, instead of 10 minutes later; the brief and waits read all new emails, even beyond 25; “Send anyway” never sends an email twice, and a send that fails says so instead of staying “pending”; the Mail view shows the accents in emails from banks and government offices; “Later” on a reminder that just went off brings it back properly; the “Scheduled” card of a group reply no longer disappears; a booby-trapped email no longer freezes the search for a sign-in code; overnight tasks can no longer use tools; a document with a long Chinese or emoji name saves; a signed-out device no longer receives commands from agents; two “Remember” taps at the same time give only one lesson.

## 0.2.66 · November 11, 2026

Four more fixes. For the first two, you also need Orion Sync 0.49.2 on your server (“Cancel” on a wait already works with an older server).

- **“Cancel” on a wait works**: when an agent is waiting for something for you (“I'll follow up on Monday”, an email from Hexa), “Cancel” really stops it. Before, cancelling failed silently and the agent came back at the deadline anyway.
- **The backup engine shows**: when your usual model doesn't respond and a backup engine takes over, the reply says so again.
- **An agent's large files open on iPhone**: a file an agent gives you (a video, a large PDF, an archive) downloads directly, without closing the app. On the Mac, it's written to Downloads as it arrives.
- **Your history protected**: if your conversations or agents file is damaged, Orion keeps what it can read and sets the original aside, instead of starting from an empty list. A full disk no longer crashes the app: it tries saving again a few seconds later.

## 0.2.65 · November 11, 2026

A fix release, on the Mac, the iPhone and your server. Nothing new to learn: what went wrong now goes right. The server-side fixes require Orion Sync 0.49.1.

- **A reply that no longer breaks the app**: a card or view badly written by an agent (an unreadable link, an unexpected value) shows as text instead of blanking the window, which stayed empty every time you opened the conversation.
- **Each conversation keeps its draft**: what you typed or attached for Léa stays with Léa when you open Marc, instead of going to Marc with a press of Return. A conversation always opens at the very bottom, and a voice message started in one conversation is no longer sent in the next one.
- **Finished replies stay finished**: a completed (or stopped) reply no longer goes back to “in progress” on all your devices. A photo followed right away by a message reaches the agent properly, without an extra empty turn. A go-ahead missed because of the network can be given again with a tap. A reply resumed after the app was closed does what it promised (“I'll follow up on Monday”, a mission).
- **Your Mac better guarded**: commands that looked read-only (`rg --pre`, `git grep -O`, `sort -o`, `xxd`, a path written with `*` or `..` to your messages or your keys) now ask for your go-ahead, and “Always allow” is no longer offered for a program that can launch anything. Your Mac's browser also refuses home network addresses written differently (`[::ffff:192.168.1.1]`).
- **Cards tell the truth**: a send rule suggested by an agent is shown according to what it really does (the real address), no longer according to its wording. A time from another time zone shows in your time. A double-click no longer gives “Let me do it” without confirmation, nor allows the next command on your Mac.
- **Routines and views**: a new “When something arrives” routine no longer empties while you write it; scheduled from a thread, it stays with its agent; “Once” correctly offers tomorrow, even after midnight; the routines week stays right when the clocks change. In views: an event that ends after midnight keeps its place in the calendar, an item removed from a list loses its reminder, a number field counts what it shows, a form is no longer sent twice, and “Cancel” on an email no longer asks the agent anything.
- **iPhone**: files in shared folders can be found again (their paths were wrong), notifications show when the built-in browser is open (during a Gmail sign-in), without duplicates for a held send, and an email or phone link in a reply opens.
- **A sturdier server** (Orion Sync 0.49.1): it no longer stops when Postgres restarts or a download is cut off; a booby-trapped email can no longer freeze it or block the queue; a sender can no longer pass as someone else with their display name; emails that arrive during a restart are no longer lost; a send that was waiting for your go-ahead during a restart stays “Send anyway”; a wait or a mission report is no longer forgotten; a signed-out device no longer receives commands from agents; “Dismiss” in the brief sticks.

## 0.2.64 · November 11, 2026

Touch-ups to the look, on Mac and iPhone. They work with any server.

- **Readable previews in the list**: under a conversation's name, the last reply shows as plain text, without the bold `**`, the heading #s or link addresses.
- **Tables that fit in the reply**: a long cell wraps between two words instead of being cut at the edge; a table too wide for the screen always scrolls sideways. A number column's name is right-aligned, above its figures.
- **Orange is yours**: an orange agent becomes turquoise (“Comet”), so it's no longer confused with your messages. Its other settings don't change.
- **Well-aligned fields**: in an agent's card, Settings and a few windows, a field sat a few pixels lower than the text or button next to it; it's now in its place.
- **No flash at launch**: the window opens straight onto the paper (or the evening sky), without a white or other-colored flash on iPhone or Mac.

## 0.2.63 · November 9, 2026

Two new features for replying without making your agents work. They work with any server; for an “ok” to get 👍, and for groups run by your server, you need Orion Sync 0.49.0.

- **Reactions**: under an agent's reply, the “React” button (on hover, next to Copy), a right-click on Mac or a long press on iPhone offer 👍 ❤️ 😂 😮 🙏 👎. Your reaction shows in orange under the reply; tap it to remove it. The agent doesn't do any work for it: it learns about it with your next message.
- **A thank-you no longer restarts the agent**: after a finished reply, “thanks”, “thank you so much” or 🙏 gets a ❤️ from the agent who just replied, instead of a new reply; it reads it with your next message. An “ok” or a “perfect” gets 👍 only when your server is sure nothing was expected; otherwise, the agent replies as before. It always replies when it had just asked you a question or was waiting for your go-ahead, and “Have it reply”, next to its reaction, makes it write a real reply. In a group, a thank-you doesn't start a turn, and when no one needs to reply, Orion adds 👍.

## 0.2.62 · November 9, 2026

One new feature. It requires Orion Sync 0.48.0 on your server; with an older server, it doesn't appear and everything else works as before.

- **An email address for each agent**: in an agent's card (Orion included), the **Mail** tab offers “Create its address”, for example lea.example@orionspace.app. The agent uses it to sign up on a site: it receives the code or confirmation link itself and finishes signing up in a few seconds, without going through your inbox or “Take control”. Quotes, invoices and confirmations arrive in **Léa's mail** (from her card, the menu of your conversation with her, or Settings, “Your agents' mail”): “Copy the code”, “Read”, “Save” an attachment to Documents, “Pin”, “Delete” with “Undo”. A tag before the @ (lea.example+quotes@…) sorts things automatically. An email whose sender isn't verified gives neither a code nor a link. You can block a sender, and “Turn off the address” stops everything; an address is never given to anyone else. Emails are kept on your server for 90 days, except those you pin. For now, the agent only receives: nothing is sent from this address.

## 0.2.61 · November 9, 2026

Seven new features. Most require Orion Sync 0.47.0 on your server; with an older server, they don't appear and everything else works as before.

- **Read a whole email in the view**: in a Mail view, “Read in full” opens the whole thread under the email, without making Orion work: who wrote, when, the text (links open in your browser, quoted text expands) and the attachments. “Archive” and the new “Mark as read” happen right away in Gmail, with “Undo” for a few seconds under the email. Each action has its line in “What your agents did”. You need a connected Gmail inbox; otherwise, Orion handles it as before.
- **Your calendar around the suggested slots**: when Orion suggests slots in a Calendar view, your events already booked in Google Calendar show around them, and a slot that falls on one of them turns orange (“You already have “Dentist”, 9:30 – 10:30 AM.”).
- **Undo what an agent just changed** in a list or a view: next to “List updated” under its reply, under the view, or in its “…” menu. It's undone on all your devices, and what you've edited since stays as you left it. What it just added or checked is highlighted with its name (“Added by Orion”), long enough for you to see it.
- **Remind me** on a list item: when it's due, in 1 hour, tonight or tomorrow morning. The reminder arrives in the conversation, and goes away on its own when you check the item.
- **The brain fills up from your emails**: turn on “Fill the brain with my emails” on the Brain page or in Settings (it needs the morning brief). Every night, Orion rereads the day's important emails and the ones you sent, then notes on each person's page the appointments, amounts, deadlines and promises. In the morning, “Brain: 3 pages updated overnight”, with View. A line that came from an email opens in Gmail with a click, and “Reopen” puts a promise marked done back to pending.
- **The “Connect” card at the right moment, and the task that resumes**: when an app isn't connected or its account has expired, the agent shows the card right away (“Reconnect Gmail (Personal)”) instead of trying again. If you leave Orion while you sign in, your server restarts the agent once the account is connected, never twice, and “Cancel” stops it too.
- **Your addresses in the vault**: in Settings, “Vault”, an “Addresses” section to save a delivery address tied to a site, edit it or remove it. When an agent fills in an order, an “Address for …” card asks you for it, then it fills it in on its own on that site. An agent no longer asks you for an access key: your vault can't keep them yet, and the card says so. A site without a padlock is stated clearly instead of “That didn't work”.

## 0.2.60 · November 8, 2026

- **A deployment that fails says why**: in “Projects”, the card of a deployment that didn't go through gives the reason in words when it recognizes it (“The server couldn't connect to GitHub to fetch the code.”, files changed by hand on the server, a full disk…), and opens the failed step with what it wrote. It also says “started by you” or “by the Dev agent”.

## 0.2.59 · November 8, 2026

A new feature for those who have code projects on their server. It requires Orion Sync 0.46.0 and a server set up for it; otherwise, nothing changes.

- **Your Dev agent**: an agent that codes on your server's projects. In the menu, “Projects” shows each project: its live sites with their status in words (“Live”, “Error · 12 restarts”), “Log”, “Restart”, “Stop”, “Start” and “Put live”; and the working copy where the agent codes, with its changes. “Create your Dev agent” adds it with one tap. When it has changed code, the “Changes” card under its reply shows each file and its added and removed lines, with “Undo this file”, “Commit” and “Push”. It works in its own copy, on a separate account on your server: it sees neither your passwords nor your other files, and it only touches a live site after your OK, on a card.

## 0.2.58 · November 8, 2026

Six new features. Most require Orion Sync 0.45.0 on your server; with an older server, they don't appear and everything else works as before.

- **What's new**: after each update, Orion shows you once what changed, on your Mac as on your iPhone. Settings, “What's new”, shows every version.
- **What your agent is waiting for**: above the message field, a “Waiting for: Hexa's reply” pill (or “2 waits ongoing”) as long as an agent is waiting for something in the conversation. Tap it to see what's expected, from whom and until when, with “Show the message” and “Stop”. In a group, your server now keeps each agent's waits and restarts it in the group when the answer arrives.
- **A reminder, handled in one gesture**: under a reminder that arrives, “Done” and “Later” (in 15 min, in 1 hour, tonight, tomorrow morning). On iPhone, the notification has the same buttons (“Done”, “In 1 hour”, “Tomorrow morning”), even on the lock screen, without opening the app; on the Mac, under “Options”. What you do with it shows on all your devices.
- **When an agent needs you during a mission**: its question comes up on the “Mission given to Marc” card, with “Reply”. The mission waits for it up to 24 hours, then it resumes with your answer. The “Ongoing” page shows all your agents' missions, with “Stop”. An agent can also give a mission from a group.
- **Learn this**: under a reply where the agent took several steps, “Learn this” (on hover, right-click, long press) asks it to turn it into a skill, which it suggests to you as a card. The Skills page shows “Update available” when a skill from a catalog has changed, and checks the new version before installing it. Translated titles address you informally.
- **Sign-in codes, by email too**: when your agent signs in to a site from your Mac and the code doesn't come by text message, your Mac also looks for it in your Gmail emails, or opens the sign-in link if it really comes from the site. The code is never shown to the agent. Settings, “Sign-in codes”: “Also in your emails”, “Never read codes from…” for the sites you exclude, at most 10 codes per hour, and a “Code typed for leboncoin.fr” notification.

## 0.2.57 · November 7, 2026

Five new features. Brief drafts and automatic resending in groups require Orion Sync 0.44.0 on your server; with an older server, they don't appear and everything else works as before.

- **Parallel threads**: “Continue in a thread” on a message (right-click on Mac, long press on iPhone), or “New thread” in the conversation menu, opens a conversation alongside with the same agent. It starts from what's been said so far and replies while the other one works. The thread is filed under its agent, with “Thread of … · Go back”, and can be brought back to the conversation, then closed. At most three threads per conversation; the original conversation doesn't change.
- **Brief drafts**: Settings, “Prepare drafts on its own”. Under an important email waiting for your reply, “Draft ready”: you edit it, then “Reply with this draft”, or you discard it. At most 3 a day; nothing goes out on its own, nothing is written in Gmail.
- **When your agent's engine is overloaded**: the reply is no longer lost. “I'll resend your message on my own as soon as it can reply”, with the time of the next attempt, “Retry now” and “Cancel”. Orion keeps trying for up to 6 hours, from the device that ran the reply (your server for a group), even after a restart.
- **Your Mac's browser, seen outside Orion**: while an agent works in your browser, a band at the top of the screen (“Léa is using Dia · leboncoin.fr”) with “Take control”, “Give back control” and “Stop”. It never takes the keyboard and goes away on its own. An icon in the menu bar offers the same actions, with “Open conversation”.
- **Share a team, and “Configure me”**: “Share the team…” in a group's settings turns it into a `.orion.md` file, without passwords or keys, and without addresses or numbers unless you choose “Keep”. “Import a file…” in the teams gallery reviews it before installing anything, and nothing is connected without you. An agent created with only a first name offers “Configure me”: it asks you a few questions, then suggests its profile, which you apply with one tap.

## 0.2.56 · November 7, 2026

One new feature, with nothing to change on your server.

- **Mention your apps**: type @ in your message, and Orion also suggests your connected apps, with their logo and your accounts. “@Replicate edit my images by adding a rabbit”: the agent goes through Replicate, without you writing “use Replicate”. The mention becomes a pill with the app's logo; on hover, it shows your accounts. An expired account is marked “needs reconnecting”. It works with all your agents, and in groups.

## 0.2.55 · November 7, 2026

Five new features. The first three require Orion Sync 0.43.0 on your server; with an older server, they don't appear and everything else works as before.

- **Your meetings prepared**: on the Today page, a meeting less than 4 hours away has its prep, collapsed: who's coming, who won't, the invitation, and the latest important emails from these people. 10 minutes before, a “In 10 min: …” notification, on the Mac and the iPhone. No AI, only once, even if a meeting is moved or cancelled in the meantime.
- **Learned overnight**: at night, Orion rereads your recent conversations, remembers what comes up in at least two of them and corrects what has changed (“you live in Lyon, before: Paris”). In the morning, the Today page shows it to you, collapsed, with “Remove” and “Undo”, which take effect right away. Settings, “Learn from my conversations, at night”, to turn it off.
- **Pauses in groups**: “stop @Léa” pauses Léa, and a “Léa is paused · Resume” banner says so at the top of the group. “Stop Léa” can also be done with a gesture on her ongoing reply. Replies addressed to her during her pause wait for her, and she answers them when she's back. The pause holds even if your server restarts.
- **Write without a connection**: a message that can't go out waits, “Sends as soon as you're online · Edit · Cancel”, then goes out on its own when the connection is back, only once and in order, even if Orion was closed in the meantime. When the connection to your server goes quiet, a “Connection to your server lost. Retrying…” band says so, and sync reopens on its own.
- **Your agents read their replies to you**: in an agent's card, “Read its replies aloud” reads each reply as it's written, and “Its voice” gives it a voice of its own, the same on your Mac and your iPhone. Settings, “Voice”, sets the speed. Everything happens on your device, without a network.

## 0.2.54 · November 7, 2026

One new feature. It requires Orion Sync 0.42.0 on your server; with an older server, nothing changes.

- **Your agents change your calendar, reminders and contacts, with your OK**: “remind me to call the CAF tomorrow at 9 AM”, “move the dentist back an hour”, “check off the bread”, “add Paul Martin to my contacts”. They add, edit, check off or delete on your Mac or your iPhone, wherever you've let them read (Settings, “What your agents can read”). Depending on the agent's trust level, a card first shows you what will change (“Léa wants to add a reminder · Your iPhone's Reminders”) and you choose “Once”, “Always” or “Decline”; otherwise, an “Allowed on its own” line says so under the reply. A scheduled task that runs without you always asks. For a repeating event, only the chosen occurrence changes.

## 0.2.53 · November 6, 2026

Five new features. They require Orion Sync 0.41.0 on your server; with an older server, nothing changes.

- **What each agent can do without asking you**: “Ask me before acting”, “Read without asking” (the default), “Ask me only before sending” or “Let me do it”, in its card (Trust tab) or for a single conversation (the pill at the top). When the level isn't enough, a card: “Once”, “For this conversation” or “Always”. In Settings, “Permissions” and “What your agents did”, a log you can export as a spreadsheet. Good to know: from this version on, a change in your apps (creating an event, a draft) first asks for your OK.
- **What you asked for yourself goes out faster**: when a send matches word for word what you wrote, it can go out without the window, with 10 seconds to cancel it (turn it on in Settings when your server offers it). The “Before it goes out” window now says why it opens, and a refusal stops the agent from trying again before your next message.
- **See what your agents remember, and undo it**: under a reply, “Remembered”, “Forgotten” or “Updated”, with Undo. In the card, the Memory tab shows what it rereads with every message, who added what and when, what was forgotten, and a history. Nothing is forgotten silently anymore, and a stopped task remembers nothing.
- **Orion's brain**: a page for each person, company and project, which your agents fill in as conversations go and reread before replying to you, with the date and source of each line, what you promised and what you're owed (“Done”, also in the morning brief). “Brain” in the menu, and under the reply “Brain · Claire Martin: 2 notes”, with View and Undo.
- **Routines that fire when something arrives**: “every time the school writes to me, summarize it for me”. An email, a message on your Mac or a call from another service (an address to copy) starts the routine, with the “Listening” card, limits, and an automatic pause if it runs away.

## 0.2.52 · November 6, 2026

Five new features

- **Copy a reply with its formatting**: pasted into Mail, Gmail, Notes, Pages, Docs or Notion, a reply keeps its headings, bold, lists, links and tables; in a text message or the Terminal, it's clean text. No more braces or file locations, ever. Right-click on a message: “Copy as Markdown”.
- **Tables you can finally read**: a wide table scrolls sideways instead of squeezing, opens full screen (header and first column frozen, zoom) and copies with one button for Numbers, Excel or Google Sheets.
- **Each agent's library**: in its card (and in a group's), everything it gave you in one place: files, images, links, documents. Search, filter, pin, and “Open the conversation at this point” takes you back to the right message.
- **Talk to Orion in one gesture**: on iPhone, the Action button, “Hey Siri, talk to Orion” or Shortcuts open the conversation with the microphone on, and the message goes out when you stop talking. On Mac, a global keyboard shortcut (turn it on in Settings, This Mac) or the orion://parler link.
- **Import your memory from ChatGPT, Claude or Grok**: Orion gives you a text to paste into your old assistant, sorts its answer and lets you review everything before adding anything. Card numbers, IBANs and passwords never go out.
- **On iPhone, reply from the notification**: “Allow once” (with Face ID) or “Decline” when an agent is waiting for your go-ahead, “Don't send” for a held send, without opening Orion. Requires Orion Sync 0.40.0 on your server.

## 0.2.51 · November 6, 2026

Up-to-date agents, skills that get created

- **Orion no longer suggests deleted agents**: your list of agents takes precedence over what it remembered and over your old conversations. An agent you deleted no longer comes back in its suggestions, alone or in a group.
- **Skills with a long description get created**: “Create the skill” works even when the sentence that says what it's for is long, and your agents suggest a shorter one. If your server refuses a skill, Orion says so, instead of “not responding”.
- Requires Orion Sync 0.39.1 on your server for skills.

## 0.2.50 · November 6, 2026

The first reflex

- **Orion looks for itself first**: when you tell it about a letter, a file or a procedure, it searches your connected apps (your emails across all your accounts, attachments included, your files, your calendar…), your documents and what you've let it read on your Mac and your iPhone, before asking you the slightest question. It no longer asks you to photograph or scan what it can find; if it's missing an app, it offers to connect it.
- **Then it takes the problem in hand**: it reads everything, explains in two or three sentences what's expected of you and by when, and moves forward on its own (the site, the form, the documents, the reply) until what really needs you: a sign-in, a code, a payment, a send. Nothing goes out without your go-ahead, as before.
- **It knows which apps you've connected**, with each account's name: it goes straight to the right place.
- Nothing to change on your server.

## 0.2.49 · November 5, 2026

Nothing gets lost

- **Promises to follow up**, on the Today page: every night, Orion rereads your agents' replies from the last two days and spots what they promised without noting it (“I'll follow up on Monday”, “we'll talk about it when you're back”). “Follow it”: the agent will pick it up on its own on the stated date, or when the answer arrives by email. “No thanks”: it doesn't come back.
- **Ongoing**, on the same page: everything your agents are waiting for or will pick up on a date, soonest first, with the agent and the conversation. Tapping a line opens the conversation; the cross stops the wait.
- **Your agents know what's ongoing**: each one, Orion included, sees what the others are waiting for. Ask Orion how your affairs are going.
- **No more duplicates**: an agent that sets the same wait again replaces it (“Replaced by a more recent wait”) instead of doubling it. Its own promises, it notes too, with a date.
- Requires Orion Sync 0.39.0 on your server, with the morning brief and overnight dreaming turned on for overnight promises.

## 0.2.48 · November 5, 2026

Your agents' mistake notebook

- **When you correct an agent**, it corrects itself, then suggests a “Lesson to remember” card: the rule it sets itself, and what it had done wrong. “Remember” files it in its notebook. Nothing goes in without your click.
- **At night**, Orion rereads the moments from the last two days when you corrected an agent without a lesson being remembered. It suggests at most three on the Today page: “Yes, remember it”, “No thanks” or “See the exchange”. A declined lesson doesn't come back.
- **Each agent's notebook** is in its card, “Memory” tab: its lessons, each with “Forget”. At most 20 per agent.
- **What it does with them**: its lessons go with each of its tasks. A lesson tied to a skill comes with the method, for all the agents that use it.
- Requires Orion Sync 0.38.0 on your server, with overnight dreaming turned on for overnight lessons.

## 0.2.47 · November 5, 2026

Skills arrive on all your devices

- **Fix**: a Mac left open during your server's update saw no skills on the “Skills” page, even though the iPhone had them. On the first launch of this version, Orion rereads everything your server keeps once: the missing skills appear, nothing else changes.
- The same will apply to future features: a version that can read something new fetches it on its own.
- Nothing to set up. Requires Orion Sync 0.37.0 on your server for skills.

## 0.2.46 · November 5, 2026

Your agents' skills

- **A library of skills** (the menu at the bottom left, “Skills”): the methods your agents follow for a recurring task, like buying on Amazon, cancelling a phone plan or looking for scientific papers. Your server's skills are already there, with an English title.
- **Choose who uses them**: tap a skill to give it to one or more agents, or check them in an agent's card, “Skills” tab. Each agent only gets its own, and reads the method when a task matches it.
- **Find**: browse the official catalog (Everyday, Technical) and the skills that come with your server, or search the community catalogs. Before installing, a preview shows the method and what your server's check says about it; what isn't safe doesn't install.
- **Write your own**: “New”, or ask an agent “learn to do this again next time”: it suggests a “Create the skill” card, and you choose who gets it. Nothing is created without your click.
- Requires Orion Sync 0.37.0 on your server.

## 0.2.45 · November 5, 2026

Orion knows itself

- **Orion knows who it is**: ask it “What is OrionSpace?”, “What's new?” or “How do I do this in Orion?”. It knows it's itself, knows its version, and reads these release notes to answer you instead of guessing.
- All your agents know it, not just Orion.
- Nothing to set up: it's in the app. Orion Sync 0.36.0 is available for your server.

## 0.2.44 · November 5, 2026

Sign-in codes, typed by your Mac

- **Sign-in codes**: when your agent signs in to a site for you in your Mac's browser, and the page asks for the code it just sent by text message, your Mac finds it in Messages and types it into the page itself. The agent never sees this code.
- Only that site's code, never the rest of your messages; never codes from your bank, a payment, an account recovery, Apple, Google or Microsoft: then it's up to you to type it.
- To turn it on: Settings › “What your agents can read” › Sign-in codes (Full Disk Access, like Messages).
- Requires Orion Sync 0.35.0 on your server.

## 0.2.43 · November 5, 2026

Messages and Calls turn on

- **Messages and Calls** finally turn on in Settings › “What your agents can read”: in 0.2.42, the switch answered “Unknown data”.
- **The codes you receive stay yours**: in the messages your agents read, sign-in, payment or door codes are replaced with “[code hidden]”, and a search can't be used to guess them. If an agent needs a code, it asks you.
- If Orion isn't in the “Full Disk Access” list in System Settings, add it with “+”.

## 0.2.42 · November 4, 2026

Your messages and calls, for your agents

- **Messages**: your agents can read your iMessage and text conversations (the latest ones, the unread ones, a conversation with someone or a group) and search them for a word.
- **Send a message**: the agent writes the message, “Before it goes out” shows it to you exactly as is with its recipient, on the Mac and the iPhone. It only goes out through Messages if you tap “Send”.
- **Calls**: your agents see your call history (the iPhone's included) and missed calls. They can also start a call: macOS asks you to confirm, and you're the one who talks.
- To turn it on: Settings › “What your agents can read” › Messages or Calls. Orion opens “Full Disk Access” in System Settings: turn on Orion, quit and reopen Orion, then turn the switch back on. Also turn on Contacts to see names rather than numbers.
- Every read appears in “What your agents read”. What your messages say comes from other people: they're never instructions for your agents.
- Requires Orion Sync 0.34.0 on your server.

## 0.2.41 · November 4, 2026

A list that keeps a low profile

- **⌘B** shrinks the left list to a column of avatars: the conversation takes the space. ⌘B again, and the whole list comes back. The button at the top of the list does the same, and Orion remembers your choice.
- In the column: Orion, your pinned items, then your conversations. The name and last message show on hover, and a small bubble shows who's working. “Ongoing”, the sends to approve and Today stay visible as pills. Right-click an avatar for its options.
- In the message field, ⌘B no longer makes text bold: write `**text**`.

## 0.2.40 · November 4, 2026

What your agents can read

In Settings, “What your agents can read”: you choose, data by data, what your agents read on this Mac when a task needs it. macOS asks for your permission the first time.

- **Location**: “near me”, a trip, the local weather.
- **Contacts**: a number, an address, a birthday.
- **Calendar** and **Reminders**: your appointments, and what you still have to do.
- **Photos**: find a receipt, a photographed document, the photos from a trip.
- **Files**: only the folders you share (Documents, Desktop and Downloads at first, then the ones you choose).
- **Notes**: your notes from the Notes app.

Read-only, as long as Orion is open. Everything is off at first, and “What your agents read” shows every read, with the agent that asked for it. Your server also needs to be up to date (Orion Sync 0.33): otherwise, the settings show, but your agents read nothing.

## 0.2.39 · November 4, 2026

Constellation, Orion's new style

Your agents are stars, and a line connects them when they work together.

- **By day**, midnight-blue ink on paper. **In the evening**, a midnight-blue sky, with a few stars behind the conversation. Orion follows your Mac's light or dark mode.
- **Your messages** are orange, like Betelgeuse, Orion's red star. The main buttons too: you're the one acting.
- **Your agents' replies** are written without a bubble, along a thin line, under their mascot, their name and the time.
- **New fonts**, built into the app: serif headings and names, and times and labels like in a star catalog.
- **In views**, checking a box lights up a star. In the evening, the mascots glow a little in their color.

## 0.2.38 · November 4, 2026

Views in the conversation

When a reply has a shape, your agents give it to you as a view: a live interface, in the conversation, that you work with without leaving the thread. What you do in a view shows right away on your iPhone and your Mac, and your agent knows about it with the next message.

- **A list** you check off, add to, reorder; due dates, notes, “All done ✓”.
- **A form** already filled in when the agent needs several pieces of information.
- **Cards** you keep, set aside and compare side by side.
- **Your emails** and **a draft** you edit yourself before sending it (with your go-ahead, as always).
- **Your calendar** with the suggested slots laid on your week, booked with a tap.
- **Your reminders**, done or postponed in one gesture.
- **A search** where each claim links to its source, and the pages read arriving live.
- **Places and a travel itinerary**, **an order**, **a contact card**, **files and images**.
- **For everything else** (the weather, a budget, a score…), a view built to measure: figures, charts, tables, buttons.
- **Pin** a view to the top of the conversation, **open it full screen**, **copy it as text**.

Requires Orion Sync 0.32.0 on your server for views to move from one device to another.

## 0.2.37 · November 3, 2026

Missions between agents

- **Give a mission**: in your conversation with Léa, she can hand part of the work to Marc, who's better placed (“I'm asking Marc to compare the three quotes”). The “Mission given to Marc” card states the mission, when it will be done, and how far along he is.
- **See the thread** opens the mission's conversation, apart from your list: you follow Marc's work live. **Stop** interrupts it.
- **The report**: when Marc is done, Léa picks up on her own with what he found and what Orion saw him do. You get a notification.
- A mission authorizes nothing: sending, paying or deleting always asks for your OK.

Requires Orion Sync 0.31.0 on your server.

## 0.2.36 · November 3, 2026

“stop @Léa” in groups

- **Stop a single agent**: write “stop @Léa” (or “halt @Léa”, “pause @Léa”). Only Léa stops, the others finish. She no longer replies in this group until your next @mention, or “resume @Léa”. A line under your message says so.
- **“stop” alone** stops the whole group, like the Stop button.
- A sentence that says something else (“stop the search @Léa”) stays a message for the group.

Requires Orion Sync 0.30.0 on your server. With it, the right agent is also picked in 0.2 s in groups.

## 0.2.35 · November 3, 2026

Ready-made teams

- **Five teams to install in one click**: Job search, Personal admin and paperwork, Travel, Small business, Family life. Each has its agents with their mission, a group with Orion, suggested routines and the useful apps. In the “+” menu, “Ready-made teams…”, or “Build my team” on Orion's welcome screen.
- **You review everything before installing**: the agents' missions, the group's instructions, the routines' schedules, the apps to connect (“Already connected” when that's the case).
- **Nothing turns on by itself**: routines arrive paused, and you're the one who connects your apps. If you already have a Nina, the new one is called Nina 2.
- **A group's shared instructions**: a new field in a group's card, which every member receives.

Nothing to update on your server.

## 0.2.34 · November 3, 2026

Backup engines

- **When your agent's engine is overloaded**, a backup engine writes the reply in its place, then your agent goes back to its own. Under the reply, a discreet line says so: “Your agent took over with another engine: its own was overloaded.”, at most once an hour in the conversation.
- **If everything is overloaded**, no more red error: an hourglass and “Your agent is in high demand right now. Try again in a few minutes.”, with “Retry”.

Backup engines are set up on your server (Orion Sync 0.29.0 sets them up at install with Z.ai). Without them, nothing changes, except the calmer message.

## 0.2.33 · November 3, 2026

The vault

- **Your agents sign in to your sites on their own** (impots.gouv.fr, Ameli, EDF, your bank…): your username and password are stored encrypted on your server. The agent types the username, and the server fills in the password on the page, without the agent seeing it.
- **The “Sign in to …” card**: when an agent needs to sign in and your vault has nothing for that site, it shows you the card in its reply, with the exact site in bold. “Save in my vault and continue”, and it picks up on its own. “I'd rather sign in myself” gives you control of its screen, as before.
- **Settings, “Vault”**: your logins (the site and the username), Add, Replace a password, Remove. A saved password is never displayed.

Requires Orion Sync 0.28.0 on your server (with Hermes 0.22.5 or later): without it, the vault doesn't appear and nothing changes.

## 0.2.32 · November 2, 2026

Listen to a reply

- **“Listen”**: on hover over a reply on Mac, next to Reply and Copy; on iPhone, first after a long press on the reply. Your device's voice reads it, free and offline: nothing goes out.
- **Written for the ear**: a table is read row by row, cards are summarized, a link is spoken by its name. Never a web address, code or emoji.
- **“Orion is speaking · Stop”** at the top of the conversation during reading. It also stops when you type, send a message or leave the conversation.

Nothing to update on your server.

## 0.2.31 · November 2, 2026

Quote several passages, and reply to each one

- **“Quote”**: select a passage in an agent's reply, then “Quote” in the small bar. The passage is added to your message, as a quote, with a line below it to reply.
- **As many passages as you want**, from one or several replies: you reply under each one, then send it all in a single message. The agent reads it as you do, each passage followed by your reply.
- **In a group**, the quote starts with its author's name.
- On iPhone, “Quote” doesn't open the keyboard: you can quote another passage first, then tap the field to reply.

“Reply” to a whole reply doesn't change. Nothing to update on your server.

## 0.2.30 · November 2, 2026

Never again a reply in progress forever

- **A reply your server's agent lost** (it restarted without keeping it) no longer stays in progress forever: the bubble says “Interrupted: your server's agent restarted and lost this reply. Try again.”, with what it had already written, and “Retry”.
- **An agent restart during the reply** shows as “Interrupted…”; “Stopped” is kept for when you press Stop.
- **At launch**, a reply your server finished while the app was closed arrives finished, instead of starting again empty.
- **A step left open** shows as “No result”, in gray, and no longer counts among failures.

The rest is the same as 0.2.29 (the morning brief). With Orion Sync 0.27.1 on your server, these endings are also written when the app is closed.

## 0.2.29 · November 2, 2026

The morning brief

- **The Today page** (menu at the bottom left): what needs you today, at a glance. The first time, it offers to keep an eye on your calendar and emails; nothing is read before “Yes, make me a brief”.
- **Your call**: pending go-aheads and questions, held sends, failed or missed routines, waits that came in, overlapping meetings, an account to reconnect.
- **Your day**: today's meetings, with “Join” for a video call.
- **Important emails**: the ones that ask you for something (a question, a deadline, an invoice…), with the reason in one sentence, “Prepare a reply” (Orion writes a draft in Gmail), “Open in Gmail” and “Dismiss”.
- **In the morning**: the page opens on its own once a day, and a notification arrives at the chosen time (8 AM by default), only if there's something. Settings, “Morning brief”: the time, and what matters to you.

Requires Orion Sync 0.27.0 on your server, with Gmail and Google Calendar connected.

## 0.2.28 · October 29, 2026

Nothing goes out without your go-ahead

- **“Before it goes out”**: when an agent sends an email, a reply or a message through your apps (Gmail, Slack…), your server holds it. The window opens by itself, with a notification if Orion isn't in the foreground.
- **The exact preview**: the sending account, the recipients, the cc, the subject, the full text, the attachment, exactly as they would go out.
- “Send” sends it as is, only once. “Don't send”: nothing goes out, and the agent asks you what to change.
- The agent waits 4 min 30 s for your answer. Later (a routine at night), “Send anyway” stays possible for 24 hours. The “1 send to approve” pill reopens the window.

Requires Orion Sync 0.26.0 on your server.

## 0.2.27 · October 29, 2026

Waits: your agent gets back to you when the answer arrives

- **“I'll get back to you as soon as Hexa replies”**: when an agent is waiting for an answer by email (a job application, a complaint), it shows it under its reply: “Waiting for: Hexa's reply · an email from hexa.com · until Nov 19 · Cancel”.
- Your server watches your emails without making the agent work. When the answer arrives, the agent picks up on its own in the conversation, with the email, and you get a notification. An automatic acknowledgment doesn't count.
- Nothing by the deadline: the agent tells you and suggests what to do next. And “follow up with them on Monday” becomes an appointment, on the day.

Requires Orion Sync 0.25.0 on your server, and Gmail connected.

## 0.2.26 · October 29, 2026

Overnight ideas

- **Orion suggests routines**: every night, it rereads what you asked it over the last two weeks, and suggests at the top of the Routines page doing on its own what you ask for often. “You ask me almost every morning how your job applications are going”: **Yes, Monday to Friday at 9 AM**, or **No thanks**.
- Each idea relies on at least two of your messages, on two different days. “Yes” creates the routine in the conversation where you asked for it; “No thanks” stops suggesting it.
- The menu shows “1 idea” next to Routines.

Requires Orion Sync 0.24.0 on your server, with ideas turned on.

## 0.2.25 · October 29, 2026

The right agent, at the right time

- **“This is more for Gabrielle”**: in a conversation with an agent, when another one is clearly better placed for your message (a question about Diem asked to Orion, a job offer for Marceau), a discreet line appears below it. “Ask them” asks them the same question, in their conversation. The agent here still answers you.
- **The side question** that asks for action (“look up the train fare”) is recognized right away: the panel tells you to ask it in the conversation, without waiting.

These two decisions are made in 0.2 s by Jev, TypeSafe's decision model, when your server turns them on (Orion Sync 0.23.0).

## 0.2.24 · October 29, 2026

Routines, and a menu at the bottom left

- **Routines**: what your agents do on their own, at a set time (a reminder, or a task the agent actually does). The menu at the bottom left, Routines: the list, the week, and for each one the schedule, the message or instruction, the conversation where the result arrives, Pause, Run now, Delete. “New” to create one yourself, or “Schedule a routine” in a conversation's menu.
- **Under an agent's reply** that schedules something: a “Scheduled” card, with Edit, Pause and Cancel.
- **The times are yours**, not the server's. When traveling, Orion offers to keep your home time or switch to local time.
- **A notification** when a routine couldn't run; a discreet line when it's back on track or a run was missed.
- **A menu at the bottom left**, like in Claude: your first name, then Routines, Documents, Connected apps and Settings. “+” stays on the right.

Requires Orion Sync 0.21.0 on your server.

## 0.2.23 · October 29, 2026

A calmer sidebar

- **No more buttons at the top**: the list starts directly with your pinned items. When an agent is working, an “in progress” pill appears at the top right.
- **A small bar at the bottom**: Settings, Documents and your apps on the left, as discreet icons (their name shows on hover), and “+” on the right for a new conversation, agent or group.
- The same on iPhone.

## 0.2.22 · October 29, 2026

Orion's memory shows again, right away

- **Orion's memory**: its card again shows what it knows about you and what it remembers, in less than a second, without making the agent work. Requires an up-to-date server (Orion Sync 0.20.0). Adding or removing a memory works as before.
- Since the previous server version, this card could show empty: the memory wasn't lost, just no longer read.

## 0.2.21 · October 28, 2026

A side question, without disturbing the conversation

- **A side question**: a word you don't know, a summary, an opinion? Open the side question (the “?” bubble at the top right, or ⌘J) and ask your agent. It answers based on the conversation, even while it's working on something else, and nothing stays there: the conversation won't know about it.
- **Explain, shorten, change the tone**: select a passage from a reply. “Explain” says it again more simply; “Shorten” and “Tone” (simpler, more polite, more direct, warmer) rewrite it, ready to put in your message.
- In a group, you choose who you ask.

## 0.2.20 · October 28, 2026

Your agents make files and attach them on websites

- **Open an archive, make a file**: with an up-to-date server (Orion Sync 0.19.1), your agent has a workspace of its own, isolated from everything else. There it opens a zip you send it, prepares a PDF, a spreadsheet or a presentation, edits your images, then gives you the result to download.
- **Attach a document on a website**: for a job application, a procedure or a post, your agent attaches your résumé, a proof document or an image to the form itself, in your server's browser.
- Nothing changes on your side: just ask it in the conversation.

## 0.2.19 · October 28, 2026

Send files of any size to your documents

- **No more per-file limit**: a video, an archive, a backup of several GB goes to your documents, with a message or from the Documents page. Only your documents' space counts (5 GB in all); if there isn't enough room left, Orion tells you how much is left.
- **You see how the upload is going**: a large file takes time. Its percentage shows on the attachment in the conversation, and a bar on the Documents page.
- **Nothing gets lost along the way**: the file goes in chunks; a chunk cut off by the network is sent again on its own.
- **Downloading** a large document writes it straight to Downloads. Beyond 100 MB, Orion keeps it for your agents without showing a preview or reading its text.
- The Documents page adds as many files as you want at once. A folder can't be sent: compress it to a .zip.
- Requires an up-to-date server (Orion Sync 0.19.0). With an older server, the limit stays at 25 MB per file.

## 0.2.18 · October 28, 2026

Your agents browse in your browser, on your Mac

- **Your browser, with your accounts**: in Settings, “Agents can use Dia on this Mac” (or Chrome). Your agents open a window of their own in your usual browser, with your internet connection and the sites where you're already signed in: no more anti-bot checks or refused sign-ins at Leboncoin, SNCF or your bank.
- **Once, at the start**: when you turn on the option, Orion opens the right setting in your browser itself (macOS first asks you if it can): you check “Allow remote debugging for this browser instance”, then click “Allow” when your browser asks. It asks again when Orion or your browser restarts, never in the middle of a task.
- **You stay in control**: your agents don't touch your tabs, never type a password, a code or a card number (they ask you to do it), and open neither your Mac's files nor your home devices. In Settings: “Take control”, and what they did in your browser.
- **Who browses on your Mac**: Orion, unless you turn it off in its card; your other agents, if you check it in theirs. Replies started from the iPhone still browse on your server.
- Requires an up-to-date server (Orion Sync 0.18.0).

## 0.2.17 · October 27, 2026

Connect an app without leaving the conversation

- **A “Connect” card**: when an agent needs an app that isn't connected yet (Gmail, Calendar, Notion…), or whose account has expired, it shows it in its reply. A click opens the authorization on behalf of OrionSpace, and as soon as it's connected, the agent picks up the task on its own. No more looking for the app in the list, then asking again.
- **On iPhone and iPad**: the same card, and the agents' screen takes the full height in landscape. The iOS version comes through TestFlight.

## 0.2.16 · October 27, 2026

The agents' screen, on iPhone and iPad too

- **On iPhone and iPad**: you can now watch your agents' computer and take control, as on the Mac. A tap clicks, two fingers scroll, “Keyboard” opens the keyboard, and “Enlarge” shows the screen at actual size. The iOS version comes through TestFlight.
- **On the Mac**: nothing changes in the agents' screen. This version keeps both apps at the same level.

## 0.2.15 · October 27, 2026

Delete an agent, for good

- **Delete an agent**: in the list, “Delete” (swipe left on iPhone, right-click or “…” on Mac) now deletes the agent, and not just its latest conversation. Its conversations go with it, on all your devices, and it leaves its groups.
- **Orion can do it**: ask it to delete an agent. It suggests a “Delete…” card, and nothing is deleted without your confirmation.

## 0.2.14 · October 27, 2026

Your agents know their reminders arrive here

- **Reminders**: when you ask an agent for a reminder, it schedules it to arrive in the conversation, and no longer tells you it will go to Discord or elsewhere. Requires Orion Sync 0.16.0 or later on your server.

## 0.2.13 · October 27, 2026

Your agents' reminders arrive in the conversation, and a simpler Apps window

- **Reminders**: when an agent schedules a reminder or a regular summary, it arrives in the conversation where you asked for it, marked “Scheduled reminder”, with a notification. If you reply to it, the agent knows which reminder you mean. Requires Orion Sync 0.16.0 on your server.
- **Apps**: a home with search and categories, a page per app with its accounts, and “My apps” to find the ones already connected.
- **Interface**: a first cleanup pass, with more consistent shadows, rounded corners and text sizes, and a simpler message field.

## 0.2.12 · October 26, 2026

A catalog of over a thousand apps, easy to browse

- **Connect apps** shows the 6 most used apps in each category, with “Show the others”, and a search that covers the whole catalog.
- Under each app, what Orion does with it, or how to connect it: “With your account” or “With an API key”.

## 0.2.11 · October 26, 2026

Connect your apps in one click

- **Connect apps** opens the authorization directly in your browser, on behalf of OrionSpace, without going through a conversation with Orion. The account appears by itself as soon as you come back.
- **Several accounts per app**: two Gmails, three Slacks… Each has a name (“Personal”, “Work”), which you change with the pencil, and which Orion uses to pick the right one.
- **Over a thousand apps** offered by your server, with a search. Those that need an API key open a page to paste it; authorization on behalf of OrionSpace is arriving app by app.
- **Reconnect** an expired account keeps its name; **Disconnect** removes access at the provider when it allows it.
- Requires an up-to-date server (Orion Sync 0.14.0): otherwise, the window tells you.

## 0.2.10 · October 26, 2026

A sign-in page

- Orion opens on a sign-in page when you're not signed in: your email, then the 6-digit code you receive, without leaving the app. Pasting the code works, and the iPhone suggests the one received in Mail.
- Settings, **Account**: your email and **Sign out**. **Devices**: your connected devices, and **Disconnect** to cut one off.
- The server's address and key are no longer entered: after the update, sign in once with your email on each device.

## 0.2.9 · October 26, 2026

Sign in with your account

- Settings, Orion server, **Sign in**: your email, then the code you receive. Orion finds your server on its own, with no address or key to copy.
- Each device has its own key. Settings, **Devices**: the list of your devices, and **Disconnect** to cut off a lost phone, without touching the others.
- A newly connected device notifies your iPhones and iPads.
- The previous address and key are still possible, under “Advanced”. To sign in with an account, the server must be switched to account mode.

## 0.2.8 · October 26, 2026

Your documents

- Every file sent to Orion is kept on your server. Your agents reuse them, and check that they're up to date before asking you again (your résumé for a job application, a proof document for a procedure).
- New Documents page (the folder next to “Ongoing”): preview images, PDFs and text, download, rename, new version, delete, add.
- Requires Orion Sync 0.12.0 on your server.

## 0.2.7 · October 26, 2026

- **Retry**: when a reply fails or is interrupted, a “Retry” button starts it again, in the same bubble. It also works in a group (with Orion Sync 0.11.0 or later on your server).
- **Copy**: on iPhone, every agent reply has its Copy button under the bubble, without a long press. On Mac, your own messages can also be copied on hover, like replies.

## 0.2.6 · October 24, 2026

- **On iPhone, a glass bottom bar**: Settings and “Connect apps” switch to iOS 26's Liquid Glass, and the list scrolls underneath. On Mac, nothing changes: this version goes with the iPhone's.

## 0.2.5 · October 24, 2026

- **Your agents' documents, in one click**: when an agent prepares a PDF, a spreadsheet or a presentation, a card with its name shows with a “Download” button. On Mac, it lands in Downloads; on iPhone and iPad, it opens in the share sheet. Older messages that mentioned one have their button too.
- **Nothing technical on screen anymore**: no file path, no server or model name, no command. Errors are explained in plain words, and a go-ahead request says what the agent wants to do (the details stay available on request).
- **Usage**: in Settings, the share of your weekly limit used by your agents, as a percentage, by agent and day by day. Reset every Monday; the limit is set in Settings, Advanced.
- **Your agents' screen, full size**: the “Screen” button opens it over the whole window, like when an agent hands control to you. No more side panel.

## 0.2.4 · October 23, 2026

- **Background subtasks**: when an agent starts several searches in parallel, a card under its reply shows them one by one, with the elapsed time and a “Stop” button. While they're running, the reply shows “subtasks in progress” instead of “Done”.
- **The agent picks up on its own**: when the results come back, it gives the follow-up it had announced, without you having to nudge it. With Orion Sync 0.9.0, it works even with the app closed, with a notification.
- **“Ongoing” screen**: the new button next to the magnifying glass, with its counter, shows what your agents are doing right now, in all conversations and on all your devices, as well as subtasks from the last 24 hours. You can stop a reply or subtasks there.
- **One-click updates**: when a new version of Orion is ready, an “Update” button appears at the bottom of the list. On Mac, Orion restarts on the new version; on iPhone and iPad, the button opens TestFlight.

## 0.2.3 · October 23, 2026

- **Agents find your Mac's terminal better**: they look for it before saying they don't have access, and tell you to look at Orion on your Mac when a command is waiting for your go-ahead.
- **Updates**: if Orion is launched directly from the disk image or a download folder, it says so and explains how to drag it to Applications (otherwise updates can't install).

## 0.2.2 · October 23, 2026

- **Your agents can use your Mac**: run commands in its terminal, with your permissions. What only reads goes through on its own; what changes something, or touches sensitive files, waits for your go-ahead (once, or forever). Turn it on in Settings, “This Mac”, where you'll also find your permissions and the latest commands.
- Requires the Orion Sync 0.7 service on your server.

## 0.2.1 · October 23, 2026

- A group's welcome text explains how members confer: only the members concerned take part, then one of them replies for all.
- The .dmg is signed too.

## 0.2.0 · October 23, 2026

First version signed and notarized by Apple: Orion installs without a warning and updates itself.

- **Sync** between the Mac, the iPhone and the iPad, through your server's Orion Sync service.
- **Groups**: only the agents concerned take part, they confer and then one of them replies for all.
- **Notifications on iPhone** when a reply is ready, even with the app closed.
- **The agents' screen**: watch their computer, take and give back control.
- **Agents' questions** as cards with buttons; @mention a group.

Installation: open the `.dmg` (Apple Silicon: `arm64`, Intel: `x64`) and drag Orion to Applications.

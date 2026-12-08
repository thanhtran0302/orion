# Orion iOS

Orion on iPhone and iPad: the same features as the Mac app ([apps/desktop](../desktop)), with the same code. All features, and what changes on iOS: [docs/fonctions.md](../../docs/fonctions.md).

> **Status**: version 0.1, distributed through TestFlight.

## How it's built

The app is a [Capacitor](https://capacitorjs.com) 8 webview. It runs **the Mac app's code, as is**:

- the interface (`apps/desktop/src/renderer`), which adapts to the phone (`lib/platform.ts`, `ios:` and `phone:` variants in `styles.css`);
- the main process (`apps/desktop/src/main`) and the preload, in the same webview.

`vite.config.ts` plugs this code into iOS equivalents:

| On the Mac | On iOS |
|---|---|
| `electron` (window, IPC, safeStorage, Notification…) | `src/shims/electron.ts` |
| `node:fs` (userData files) | `src/shims/fs.ts`: everything is read at startup, then written as it goes |
| Node's `fetch` (no CORS, SSE streams) | `src/fetch.ts` |
| `attachments.ts` (nativeImage, `textutil`) | `src/main/attachments.ts` |
| `updates.ts` (electron-updater) | `src/main/updates.ts`: updates go through TestFlight |
| `mac.ts` (the Mac's terminal for agents) | `src/main/mac.ts`: nothing on iOS, Settings don't mention it |
| `deviceNative.ts` (what agents can read: OrionAccess.app, Notes, the Mac's folders) | `src/main/deviceNative.ts`: the native plugin (`DeviceAccess.swift`, with the Mac's `DeviceData.swift`), folders chosen in Files |

The rest goes through the native plugin `ios/App/App/OrionNative.swift`: files, Keychain key, requests to Hermes (URLSession), theme, badge, sharing.

So a new feature of the Mac app arrives on iOS without doing anything, as long as it doesn't use a new Electron or Node API. Otherwise, it has to be added to the equivalents.

## Developing

Requirements: stable Xcode (tested with Xcode 27.1), Node.js 22, pnpm 10. An Xcode beta is enough for the simulator, but App Store Connect refuses builds made with it. The interface's dependencies come from `apps/desktop`: install them too.

```bash
cd ../desktop && pnpm install
cd ../mobile && pnpm install
pnpm sync        # build the interface, then copy it into the Xcode project
pnpm open        # open the project in Xcode, then ▶︎ on a simulator or your iPhone
pnpm typecheck   # also checks the Mac code with the iOS equivalents
```

After each code change (Mac or iOS): `pnpm sync`, then run again from Xcode.

In Debug, Xcode shows the webview's console; Safari (Develop menu) inspects it.

## Sending to TestFlight

The app exists in App Store Connect (created on the first upload, October 20, 2026). For each new build:

```bash
pnpm testflight
```

The script builds, archives, signs (automatic signing, team `ZZFMM59KZH`) and uploads. It uses `/Applications/Xcode.app` even if `xcode-select` points to a beta (another Xcode: `DEVELOPER_DIR=… pnpm testflight`). The build number is the date and time. The build appears in TestFlight after Apple's processing, usually about ten minutes.

The script then writes this number to `ios.json`, at the root of the public [orion-releases](https://github.com/thanhtran0302/orion-releases) repository (with `gh`). Installed apps read it at launch then every hour (`src/main/updates.ts`): a build newer than theirs, uploaded more than 20 minutes ago, makes “Update” appear at the bottom of the list, which opens TestFlight.

**First upload** (already done): App Store Connect must know the app (`io.github.thanhtran0302.orion`, the same identifier as the Mac app). Xcode creates it from the Organizer: **Distribute App**, then **App Store Connect**. You must first have accepted the program's latest license agreement on <https://developer.apple.com/account>.

## What changes compared to the Mac

- **Voice messages**: with an empty field, the microphone replaces the Send button. A tap starts recording, and the text is written as you speak. Then you send it, correct it in the field (pencil) or cancel it. Apple's speech recognition transcribes on the iPhone when it can: it's free, works offline, and nothing goes elsewhere. Only the text goes to the agent, with a “voice message” note telling it the transcription may have misheard a word. The bubble shows “Voice message” and the duration. In the code: the native plugin's `startDictation`, `stopDictation` and `cancelDictation`, and `src/main/voice.ts`. The first time, iOS asks for access to the microphone and speech recognition.
- **Talk to Orion in one gesture** (ticket #46): the “Talk to Orion” action (`ios/App/App/Talk.swift`: `TalkIntent`, `AgentEntity`, `OrionShortcuts`) for the Action button, Siri (“Talk to Orion”, “Dictate to Orion”, “Talk to Léa in Orion”) and the Shortcuts app, in the `App` target (no extension). It only opens the app and stores the request; the plugin hands it to JavaScript only with the app in the foreground (`talk` event, kept until someone listens), like the `orion://parler` link (`CFBundleURLTypes` in `Info.plist`, @capacitor/app's `appUrlOpen`). `src/talk.ts` listens for them after the first render, then it's the Mac's code (`apps/desktop/src/main/talk.ts`). Dictation starts with `startDictation({ endpointMs: 1200, silenceMs: 8000 })`: it stops on its own 1.2 s after the last word (or 8 s without hearing anything), and the `ended` event carries `durationMs`. The agents' first names reach Siri through `talkTargets` (`src/main/talkNative.ts`). Settings > Action button and Siri: the agent, “Send when I stop talking”. No Control Center button yet (it requires a widget extension).
- **Gestures** (`apps/desktop/src/renderer/src/lib/gestures.ts`):
  - on iPhone, a conversation slides in from the right, and swiping from the left edge goes back to the list, following the finger (`PhoneStack`);
  - on iPhone, menus and windows come up from the bottom of the screen; you close them by pulling them down or tapping outside (`Sheet`);
  - on iPhone, swiping a list row to the left reveals “Options” and “Delete”, and a long press opens its options;
  - on iPhone and iPad, swiping an agent reply to the right replies to it;
  - on iPhone, agent replies take the full width: their actions (Reply, Copy, Copy as Markdown, Select text) open with a long press on the bubble (`MessageSheet`), and Copy also has its button under the bubble;
  - “Copy” puts the text, HTML and RTF on the clipboard (the native plugin's `copy` method, with `html`: the RTF is made by `NSAttributedString`), so Mail, Notes or Gmail keep the formatting; an older build ignores `html` and copies the text;
  - the long press and the swipe to reply vibrate slightly (the native plugin's `haptic` method).
- **Notifications**: Hermes doesn't send push notifications, the sync service does ([apps/sync](../sync/README.md#notifications), with an APNs key to install once). It notifies even with the app closed, when a reply is ready or an agent is waiting for your go-ahead, and not while Orion is in the foreground on one of your devices. Tapping the notification opens the conversation (`src/push.ts`, `ios/App/App/AppDelegate.swift`, `aps-environment` entitlement in `App.entitlements`). Without an APNs key or a relay, Orion only notifies while it's open, or in the thirty or so seconds iOS gives it in the background.
- **Apps** (Gmail, Slack, Notion…): the authorization opens in the built-in browser, over Orion. The provider comes back to compte.orionspace.app, not to the iPhone: switching to Safari during the authorization no longer gets in the way. Tap “OK” to go back to Orion, which sees the new account on its own (docs/connecteurs.md).
- **The agents' screen**: the same as on the Mac (button at the top right of a conversation, or “Take control” on the “Your turn” card), in portrait and landscape.
  - A tap clicks, two fingers scroll, and pinching zooms the page in the agent's browser (noVNC).
  - “Keyboard” opens the iPhone's: what you type goes through a hidden field, then goes to the screen key by key (`lib/screenKeys.ts`). An iPad's physical keyboard works too, with Tab, Esc and the arrows.
  - “Enlarge” shows the screen at actual size: a sliding finger moves the visible part, and a tap stays a click.
  - In landscape (a screen less than 500 points tall), the controls move to a column on the right, and the screen takes the full height.
  - The stream goes over `wss:`: that's what `index.html`'s security policy accepts.
- **What your agents can read** (Settings): location, contacts, calendar, reminders, photos and folders chosen in Files (iCloud Drive, On My iPhone…), with iOS's permission window the first time (sentences in `Info.plist`). Only while Orion is open. Not notes: iOS doesn't open them to any app. In the code: `src/main/deviceNative.ts`, `ios/App/App/DeviceAccess.swift`, and `apps/desktop/native/DeviceData.swift`, shared with the Mac (referenced by the Xcode project). [docs/fonctions.md](../../docs/fonctions.md#ce-que-les-agents-peuvent-lire).
- **Attachments**: photos, PDF, Word (.docx), ODT, RTF, HTML and text. The old Word format (.doc) and .webarchive files aren't read on iOS.
- **Agents' files**: “Download” opens the share sheet (Save to Files, AirDrop, Mail…), instead of the Mac's Downloads folder (`src/main/downloads.ts`).
- **Signing in**: the same sign-in page as on the Mac: **Use your own server** (the Orion Sync address and the Hermes API key, no account needed), or your email then the code. With the code, iOS suggests the code received in Mail above the keyboard, and pasting the 6 digits at once works too. The orionspace.ai address is fixed at build time: `ORION_ACCOUNT_URL=… pnpm sync` for a local orionspace.ai, and `pnpm testflight` always ignores it.

## Your data

Everything stays on the device, in the app's folder (`Application Support/Orion`), with the same files as on the Mac. Thanks to Orion Sync, on your server ([apps/sync](../sync/README.md)), your agents and conversations are the same as on the Mac. The device key is encrypted with a key kept in the iOS Keychain, which never leaves the device: after a restore onto another iPhone, Orion shows the sign-in page, and the iPhone gets a new key.

## License

MIT. See [LICENSE](LICENSE).

Hermes Agent is a Nous Research project, also under the MIT license.

# Packaging Orion: plan

**Status (October 23, 2026)**: everything is in place.
- Orion is signed with the **Developer ID Application: Thanh Tran (ZZFMM59KZH)** certificate and **notarized** by Apple, with the ticket stapled to the app. The `.dmg` is signed too (since 0.2.1).
- Versions are published from the Mac to the public repository [`thanhtran0302/orion-releases`](https://github.com/thanhtran0302/orion-releases); the installed app updates itself from there (checked from 0.2.0 to 0.2.2, provided it was dragged into Applications from the Finder, see step 5).
- The release CI (step 6) is still possible, but it's waiting for its secrets in GitHub: for now we publish from the Mac (step 5).

Goal: a `.dmg` signed and notarized by Apple, and automatic updates from GitHub Releases.

## In short

| Step | Tool | Cost |
|---|---|---|
| Build the `.app` and the `.dmg` | electron-builder | Free (MIT) |
| Sign | “Developer ID Application” certificate | Apple Developer Program: 99 USD a year |
| Notarize | Apple's `notarytool`, called by electron-builder | Included in the Apple membership |
| Update | electron-updater + GitHub Releases | Free |
| Build in CI | GitHub Actions, macOS | Free for a public repository |

The only fixed cost is the Apple membership. Check the price on <https://developer.apple.com/programs/>.
Allow about a day to set everything up the first time.

## 1. Building with electron-builder (in place)

```bash
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm dist
```

About a minute. The output goes to `release/` (ignored by git):

| File | Contents |
|---|---|
| `Orion-0.1.0-arm64.dmg` | Apple Silicon, about 145 MB |
| `Orion-0.1.0-x64.dmg` | Intel, about 150 MB |
| `mac-arm64/Orion.app`, `mac/Orion.app` | The apps themselves (the Intel folder is called `mac`) |

What's in place:
- `electron-builder` 26.15 as a development dependency.
- `electron-builder.yml`: `files` allowlist (`out/**`, `package.json`, without `.env` or `.env.*`), arm64 and Intel `.dmg`. `notarize: false`, and no `publish` block or `zip` target: they come back in steps 3 and 4.
- `appId: io.github.thanhtran0302.orion`, final. It must not change after the first published version.
- `build/entitlements.mac.plist`: only `com.apple.security.cs.allow-jit`. It's only used once the app is signed with the hardened runtime (`hardenedRuntime: true`).
- `package.json`: `dist` script, `description`, `author` (“Thanh Tran”), `license` (“MIT”), `repository` (the public code repository, `thanhtran0302/orion`), and the `release` script (step 4).
- Dependencies: only `pdfjs-dist` stays in `dependencies`, because the main process loads it from `node_modules`. React, react-markdown, remark-gfm, lucide-react, simple-icons and Sora are in `devDependencies`: Vite already bundles them into the interface build.

What was checked on the October 20 build:
- **No `.env` in the app.** The `app.asar` listing only contains `out/`, `package.json`, `pdfjs-dist` and `@napi-rs/canvas`. The `.env` token appears in no file in `Resources`, neither for arm64 nor for Intel. Redo after each build:
  ```bash
  npx @electron/asar list release/mac-arm64/Orion.app/Contents/Resources/app.asar | grep -i env
  ```
  The command must print nothing.
- **The app launches**: the interface loads from `app.asar`, the “Ready” state shows.
- **PDFs are read**: a PDF attached in the packaged app goes out as text in the `POST /v1/runs` request. Tested with a fake local Hermes server and an isolated profile, without touching your data or your server.
- pnpm caused no problem: no need for `node-linker=hoisted`.

Good to know:
- **`@napi-rs/canvas`**: an optional pdfjs dependency (about 27 MB). It isn't used to extract text, and pnpm only installed the arm64 version, unusable in the Intel app. It's excluded (`"!**/node_modules/@napi-rs/**"` in `files`): no more `app.asar.unpacked` folder.
- **Signing**: without a certificate, electron-builder doesn't sign. The app keeps Electron's ad hoc signature, which modifying the bundle invalidates (`codesign --verify` fails). It works on the Mac that built the app. On another Mac, a downloaded app may be reported as “damaged”. See “Without an Apple membership”.
- **The build overwrites `out/`** with the production version. If `pnpm dev` is running at the same time, restart it after the build.

Points to watch going forward:
- **The `.env` must never get into the app.** `loadDevEnv()` doesn't read it once packaged, but without the `files` list the file would be copied into `app.asar` with your token. Don't remove that list.
- **Icon**: `build/icon.png` (1024 px) is enough. electron-builder derives the `.icns` from it.
- No App Store sandbox: Orion is distributed outside the Mac App Store, with Developer ID.

## 2. Signing

1. Join the Apple Developer Program (99 USD a year, individual or organization account).
2. Create a **Developer ID Application** certificate. Only the account holder can do it. The simplest: Xcode, Settings, Accounts, Manage Certificates.
3. Export it as a `.p12` with a password, from Keychain Access.
4. Locally, electron-builder finds the certificate in the Keychain on its own. In CI, it reads it from `CSC_LINK` (the `.p12` in base64) and `CSC_KEY_PASSWORD`.

Then, `pnpm dist` without `CSC_IDENTITY_AUTO_DISCOVERY=false`: electron-builder signs with the certificate from the Keychain. The unsigned build from step 1 runs on your machine, but Gatekeeper will block it on others'.

## 3. Notarizing

Apple checks the app and issues a ticket. electron-builder uploads the app, waits for the answer and staples the ticket.

In `electron-builder.yml`, set `notarize` to `true`.

The cleanest: an App Store Connect API key (Users and Access, Integrations, team key with the “Developer” role).

| Variable | Value |
|---|---|
| `APPLE_API_KEY` | Path to the `.p8` file |
| `APPLE_API_KEY_ID` | The key's ID |
| `APPLE_API_ISSUER` | The issuer's ID |

Another option: `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` (app-specific password, created on appleid.apple.com) and `APPLE_TEAM_ID`.

Checking a build:

```bash
codesign --verify --deep --strict --verbose=2 release/mac-arm64/Orion.app
spctl --assess --type execute --verbose release/mac-arm64/Orion.app
xcrun stapler validate release/Orion-0.1.0-arm64.dmg
```

## 4. Updating from GitHub Releases (in place)

- `src/main/updates.ts`: in the packaged app only, checks at launch then every 6 hours, downloads in the background and installs on quit.
- Settings, Advanced, “Orion version”: the state in one sentence, a “Check” button, then “Restart” when the new version is ready.
- `electron-builder.yml`: `zip` target (arm64 and Intel) and `publish` block, as a draft release.
- `package.json`: `repository` and the `release` script.

**Why a separate repository.** `OrionSpace` is private: the app couldn't read its releases without bundling a GitHub token, which must not be done. So the binaries go to a dedicated **public** repository, `thanhtran0302/orion-releases`, which only contains the releases. Create it once (empty, public), before the first publication. Otherwise, the app gets a 404 when looking for an update: harmless, it carries on normally.

- electron-builder publishes the `.dmg`, the `.zip` and `latest-mac.yml` in a GitHub release.
- The app reads `latest-mac.yml`, downloads the `.zip` and installs it at the next launch.
- On macOS, **automatic updates require a signed app**.
- Later: an “Update available” line in Settings, Advanced, next to the version.

## 5. Publishing a version (from the Mac)

Once and for all, the Mac has:
- the **Developer ID Application** certificate in the Keychain (Xcode, Settings, Accounts, Manage Certificates, **+**);
- the notarization password, stored by notarytool under the name `orion-notary` (an app-specific password created on account.apple.com):

  ```bash
  xcrun notarytool store-credentials "orion-notary" --apple-id "<your Apple ID>" --team-id ZZFMM59KZH
  ```

For each version:

1. Bump the version in `package.json` (for example `0.2.1`), and write its release notes at the top of `CHANGELOG.md`, in a `## 0.2.1 · <date>` section: the app shows them once after the update (“What's new”), on Mac as on iPhone, and `pnpm test` fails if the section is missing.
2. Build, sign and notarize (about ten minutes: Apple checks the Apple Silicon app then the Intel app):

   ```bash
   APPLE_KEYCHAIN_PROFILE=orion-notary pnpm dist
   ```

3. Check (signature, Gatekeeper, ticket, no `.env`):

   ```bash
   codesign --verify --deep --strict --verbose=2 release/mac-arm64/Orion.app
   spctl --assess --type execute --verbose release/mac-arm64/Orion.app      # “Notarized Developer ID”
   xcrun stapler validate release/mac-arm64/Orion.app
   ```

4. Upload it as a **draft**, review it on GitHub, then publish it:

   ```bash
   node scripts/release-notes.mjs > /tmp/notes.md   # the CHANGELOG.md section
   cd release && gh release create v0.2.1 --repo thanhtran0302/orion-releases --draft --title "Orion 0.2.1" --notes-file /tmp/notes.md \
     Orion-0.2.1-*.dmg Orion-0.2.1-*.zip *.blockmap latest-mac.yml
   gh release edit v0.2.1 --repo thanhtran0302/orion-releases --draft=false --latest
   ```

   Installed apps find it at launch, or every 6 hours (Settings, Advanced, “Check” to skip the wait), download it, then offer “Restart”.

   **The app must have been dragged into Applications from the Finder.** A downloaded app launched another way (copied in the Terminal, opened from the `.dmg` or Downloads) runs from an isolated read-only copy (App Translocation): the update downloads, but nothing changes. The app says so in Settings, Advanced. Checking an install: `plutil -extract CFBundleShortVersionString raw /Applications/Orion.app/Contents/Info.plist`, and the installer's log, `~/Library/Caches/io.github.thanhtran0302.orion.ShipIt/ShipIt_stderr.log` (“Installation completed successfully”).

Don't run `pnpm dev` at the same time as the installed app: both write to the same files (`~/Library/Application Support/Orion`). And the build overwrites `out/`: restart `pnpm dev` afterwards.

## 6. GitHub Actions CI (in place)

`.github/workflows/release.yml` (at the repository root), triggered by `v*` tags, on `macos-latest`:

1. `pnpm install --frozen-lockfile`, then `pnpm typecheck`.
2. Checks that the tag matches the version in `package.json`.
3. Writes the `.p8` key to a temporary file, then runs `pnpm release`.
4. Checks that no `.env` got into the app.

`OrionSpace` repository secrets:

| Secret | Use |
|---|---|
| `CSC_LINK`, `CSC_KEY_PASSWORD` | Signing certificate (`.p12` in base64) |
| `APPLE_API_KEY_P8` (the `.p8`'s content), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | Notarization |
| `RELEASES_TOKEN` | Publishing to `orion-releases`: a fine-grained token, limited to that repository, with “Contents: Read and write”. The workflow's `GITHUB_TOKEN` can't write to another repository. |

Don't forget to set `notarize` to `true` in `electron-builder.yml` at the same time as you add the secrets.

## What changes for you

- **The Keychain**: the signed app is no longer the same program as the development `Electron.app`. macOS will ask you to allow access to the encrypted token, or you'll have to enter it again in Settings, Advanced, Server.
- **Data** stays in the same place (`~/Library/Application Support/Orion/`), since the app's name doesn't change.
- **The macOS firewall** may ask once whether to accept incoming connections: it's the Google receiver on `127.0.0.1`, during authorization.

## Without an Apple membership

Possible to start with, but with friction:
- Gatekeeper blocks the app at first launch. You have to go through System Settings, Privacy & Security, “Open Anyway”.
- With the current build, it will probably be worse: its signature is invalid (see step 1), and macOS often reports a downloaded app as “damaged” in that case, without “Open Anyway”. Workaround: `xattr -dr com.apple.quarantine /Applications/Orion.app`. Not yet tested on another Mac.
- Lead to test: a clean ad hoc signature (`identity: "-"` in the `mac` section). It would bring back the “Open Anyway” path, but the hardened runtime may need to be turned off for the app to start.
- Automatic updates don't work.
- macOS notifications don't show: `show()` fails with “Notifications are not allowed for this application” (`UNErrorDomain` 1). Tested on October 20, 2026 on a copy of Electron 44 with three signatures: the original, invalid one; a clean ad hoc signature; the “Apple Development” certificate. All three fail, even after registering with LaunchServices and launching with `open`. Only a Developer ID build wasn't tried. Meanwhile, Orion notifies through the Dock (bounce and badge), and Settings say macOS is blocking notifications (`src/main/notify.ts`).
- An alternative: publish only the code, and let everyone run `pnpm dev`, as today.

## Decisions made

- Individual Apple account: the signature says “Thanh Tran (ZZFMM59KZH)”.
- Two builds (`arm64` and `x64`) rather than a `universal` one, twice as heavy.
- The open code (the apps and Orion Sync, under MIT) is published in the public repository `thanhtran0302/orion`, without the history; this repository stays private, and the versions are in `orion-releases`.
- Publishing from the Mac: the certificate and the notarization password stay in its Keychain.

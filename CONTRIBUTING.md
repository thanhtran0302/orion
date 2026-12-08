# Contributing

Thank you for your interest in Orion. A few things to know before you start.

## This repository is a mirror

Development happens in a private repository. At each release, a CI job publishes `apps/desktop`, `apps/mobile` and `apps/sync` here. So:

- **Pull requests opened here are reviewed, then carried into the main repository with their authorship kept, and appear here with the next publication.** They are not merged here directly: a change made only here would be overwritten by the next publication.
- **Issues are welcome here**: bugs, questions, suggestions. For anything security-related, please follow [SECURITY.md](SECURITY.md) instead of opening an issue.
- **Everything written by the team is in French**: the documentation, the comments, the interface strings and the commit messages. Follow the style of the file you are touching.

## Developing

You need Node.js 24 and pnpm 10. Each app is its own pnpm project, with its own `package.json` and `pnpm-lock.yaml`: there is no workspace at the root, so run the commands from the app's folder.

| App | Install | Check |
|---|---|---|
| `apps/desktop` | `pnpm install` | `pnpm typecheck` and `pnpm test` |
| `apps/mobile` | install `apps/desktop` first, then `pnpm install` | `pnpm typecheck` |
| `apps/sync` | `pnpm install` | `pnpm typecheck` and `pnpm test` |

- The tests of `apps/sync` need Docker: they start a throwaway PostgreSQL. You can also give `TEST_DATABASE_URL`, a PostgreSQL where the tests create their own databases.
- A change in `apps/desktop/src` also changes the iPhone and iPad app: run the typecheck of `apps/mobile` too.
- The Mac app only builds and runs on macOS (Keychain, `textutil`, notifications). The iOS app needs Xcode. Start from the [README](README.md#getting-started).

## Before you send a change

1. Run the typecheck and the tests of each app you touched.
2. If users see the change in the Mac or iOS app, add its line to the top section of `apps/desktop/CHANGELOG.md`: the tests check that the section of the current version exists.
3. Say in the pull request what the change does and why, and how you checked it.

Small, focused pull requests are the easiest to carry over. If you plan something larger, open an issue first to talk it through.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).

This project follows a [code of conduct](CODE_OF_CONDUCT.md). By participating, you agree to uphold it.

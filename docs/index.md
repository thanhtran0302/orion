---
layout: home

hero:
  name: Orion
  text: Your agents, on your own server
  tagline: Apps for Mac, iPhone, iPad and the web, on top of Hermes Agent. Sign in with your server's address and your Hermes API key. No account needed.
  actions:
    - theme: brand
      text: Self-host Orion
      link: /self-hosting
    - theme: alt
      text: How it works
      link: /architecture
    - theme: alt
      text: GitHub
      link: https://github.com/thanhtran0302/orion

features:
  - title: Self-hosting
    details: Hermes Agent, Orion Sync and HTTPS on a small Linux server, in about 30 minutes. Then sign in from every device.
    link: /self-hosting
  - title: Architecture
    details: The apps only talk to Orion Sync, which relays to Hermes. Hermes is never exposed, and each device has its own key.
    link: /architecture
  - title: Features
    details: Conversations, agents, groups, routines, memory, documents, the brain, the agents' screen, and what each one needs from your server.
    link: /features
  - title: Security
    details: What the server refuses whatever is asked, the agent's sandbox, the keys, and what is still open.
    link: /security
---

## What's in the repository

| Folder | What it is |
|---|---|
| [`apps/desktop`](https://github.com/thanhtran0302/orion/tree/main/apps/desktop) | the Mac app (Electron, React). Its code also runs on iPhone and iPad, and in the browser |
| [`apps/mobile`](https://github.com/thanhtran0302/orion/tree/main/apps/mobile) | the iPhone and iPad app (Capacitor) |
| [`apps/sync`](https://github.com/thanhtran0302/orion/tree/main/apps/sync) | Orion Sync, the Node.js service in front of Hermes |
| [`docs`](https://github.com/thanhtran0302/orion/tree/main/docs) | this site |

The apps' and Orion Sync's own READMEs are in French; this site is in English. Orion is released under the [MIT License](https://github.com/thanhtran0302/orion/blob/main/LICENSE). To report a vulnerability, see [SECURITY.md](https://github.com/thanhtran0302/orion/blob/main/SECURITY.md).

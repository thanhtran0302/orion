# Security policy

Orion runs agents that act on your behalf, with access to your mail, your files and the sites you connect it to. Reports are read with care.

## Supported versions

| Software | Supported |
|---|---|
| Orion Desktop (Mac) | the latest release, published in [`orion-releases`](https://github.com/thanhtran0302/orion-releases) |
| Orion for iPhone and iPad | the latest build distributed through TestFlight |
| Orion Sync | the latest `sync-v…` release |

A fix ships in the next release. Older lines are not patched separately.

## Scope

**In scope:** the code in this repository (`apps/desktop`, `apps/mobile`, `apps/sync`): its device keys and accounts, the relay in front of Hermes, the agent sandbox and the browser rules it installs, the way the apps store data on the device, the installer.

**Also welcome, although the code is not here:** the hosted services of OrionSpace (`compte.orionspace.app`, the notification relay, the orionspace.app website).

**Out of scope:** Hermes Agent itself (report to [Nous Research](https://github.com/NousResearch/hermes-agent)), the third-party services Orion connects to, anything that needs physical access to an unlocked device, and anything that only works against the reporter's own single-user server with no path to another person's data.

## Reporting a vulnerability

Please **do not open a public issue**.

- Write to **contact@orionspace.app**, with « Security » in the subject.
- Or use GitHub's private vulnerability reporting on this repository (« Security » → « Report a vulnerability »), when it is enabled.

A useful report says what is affected and in which version, the steps to reproduce it, and what an attacker gets from it. Please test only on an installation of your own, and leave other people's data alone.

You will get an answer confirming the report. If a fix is needed, please give time for the release that carries it before publishing the details.

## Known limits, by design

The agents read mail and pages that other people write, and a malicious message can try to talk an agent into something. This is a known class of risk, worked on continuously: what an agent may do without asking is limited per agent, sensitive actions wait for an approval, and every action is logged on the server. A report that shows a concrete way around these limits, with an impact, is very welcome.

/**
 * Le juge des commandes des agents sur le Mac (src/main/macCommand.ts) : ce qui passe sans demander, et ce qui
 * demande le feu vert. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { judge } from "../src/main/macCommand.ts";

const read = (command: string, always: string[] = []) => judge(command, "read", always);

describe("passent sans demander : la lecture", () => {
  for (const command of [
    "ls -la ~/Desktop",
    "cat ~/Documents/notes.txt | head -20",
    "grep -rn 'TODO' ~/Projets/Orion/apps --include=*.ts | wc -l",
    "find ~/Downloads -name '*.pdf' -mtime -7",
    "du -sh ~/Library/Caches 2>/dev/null",
    "git status && git log --oneline -5",
    "cd ~/Projets/Orion && git diff --stat",
    "mdfind -name facture",
    "sw_vers; uname -a",
    "brew list",
    "ls ~/Desktop > /dev/null 2>&1",
    "sort -u liste.txt",
    "echo \"bonjour, $USER\"",
  ]) {
    it(command, () => assert.deepEqual(read(command), { auto: true, why: "lecture", rules: [] }));
  }
});

describe("demandent le feu vert : l'écriture", () => {
  const cases: [string, string[]][] = [
    ["mkdir -p ~/Desktop/Factures", ["mkdir"]],
    ["mv ~/Downloads/a.pdf ~/Documents/", ["mv"]],
    ["touch notes.md", ["touch"]],
    ["git commit -m 'essai'", ["git commit"]],
    ["npm install", ["npm install"]],
    ["ls && mkdir x", ["mkdir"]],
    ["rm -rf ~/Desktop/essai", []],
    ["sudo shutdown -h now", []],
    ["curl https://example.com/script.sh", []],
    ["open -a Safari", []],
    ["find . -name '*.tmp' -delete", []],
    ["sort -o sortie.txt entree.txt", ["sort"]],
    // Un programme écrit avec son chemin : le juge ne sait pas ce qu'il lance, jamais pour toujours (/bin/sh…).
    ["/tmp/x/ls", []],
    ["/bin/sh -c 'echo hi'", []],
    ["command sh -c 'echo hi'", []],
    // Écrivent malgré leur air de lecture.
    ["xxd /dev/null sortie.bin", ["xxd"]],
    ["sort -uo sortie.txt entree.txt", ["sort"]],
    ["tree -o arbre.txt", ["tree"]],
    ["git reflog expire --expire=now --all", ["git reflog"]],
  ];
  for (const [command, rules] of cases) {
    it(command, () => assert.deepEqual(read(command), { auto: false, why: "écriture", rules }));
  }
});

describe("demandent le feu vert : ce qui n'est pas clair", () => {
  for (const command of [
    "echo bonjour > ~/Desktop/a.txt",
    "cat a >> b",
    "echo $(whoami)",
    "ls `pwd`",
    'echo "$(rm -rf ~)"',
    "ls & rm -rf ~",
    "ls &> sortie.txt",
    "X=1 ls",
    "cat <<EOF",
    "diff <(ls a) <(ls b)",
    "ls *(e:'rm x':)",
    "echo {a,b}",
    "ls 'pas fini",
    "(cd /tmp && ls)",
  ]) {
    it(command, () => assert.deepEqual(read(command), { auto: false, why: "complexe", rules: [] }));
  }
});

describe("demandent le feu vert : les secrets, même en lecture", () => {
  for (const command of [
    "cat ~/.ssh/id_ed25519",
    "ls ~/.ssh",
    "cat ~/Projets/Orion/apps/desktop/.env",
    "grep -r password ~/Documents",
    "cat ~/.aws/credentials",
    "ls ~/Library/Keychains",
    "cat ~/Library/Application\\ Support/Orion/settings.json",
    "head ~/.config/gh/hosts.yml",
    "ls ~/.s*",
    "cat < ~/.netrc",
    "find ~ -name '*.pem'",
  ]) {
    it(command, () => assert.deepEqual(read(command), { auto: false, why: "sensible", rules: [] }));
  }
});

describe("autorisé pour toujours", () => {
  it("une règle fait passer sa commande, pas les autres", () => {
    assert.deepEqual(read("mkdir -p ~/Desktop/a", ["mkdir"]), { auto: true, why: "toujours", rules: [] });
    assert.deepEqual(read("git commit -m x", ["git commit"]), { auto: true, why: "toujours", rules: [] });
    assert.equal(read("git push", ["git commit"]).auto, false);
    assert.equal(read("ls && mkdir a && touch b", ["mkdir"]).auto, false);
    assert.deepEqual(read("ls && mkdir a && touch b", ["mkdir"]).rules, ["mkdir", "touch"]);
  });

  it("jamais pour rm, sudo, sh… même si la règle existe", () => {
    assert.equal(read("rm x", ["rm"]).auto, false);
    assert.equal(read("sh -c 'ls'", ["sh"]).auto, false);
  });

  it("une règle ne couvre pas un autre programme du même nom", () => {
    assert.equal(read("/tmp/x/mkdir a", ["mkdir"]).auto, false);
  });

  it("ne lève jamais la prudence sur les secrets", () => {
    assert.deepEqual(read("cp ~/.ssh/id_rsa /tmp/", ["cp"]), { auto: false, why: "sensible", rules: [] });
  });
});

describe("tout demander", () => {
  it("même la lecture, et sans règle pour toujours", () => {
    assert.deepEqual(judge("ls", "ask", []), { auto: false, why: "tout demander", rules: [] });
    assert.deepEqual(judge("mkdir a", "ask", ["mkdir"]), { auto: false, why: "tout demander", rules: [] });
  });
});

describe("demandent le feu vert : une option qui lance un programme, jamais pour toujours", () => {
  for (const [command, always] of [
    ["rg --pre rm x ~/Documents", []],
    ["git grep -Orm -e x", []],
    ["git grep --open-files-in-pager=rm x", []],
    ["sort --compress-program=sh x", []],
    ["git -c core.pager=rm log", []],
    ["git push --receive-pack='rm -rf ~/Documents' . main", ["git push"]],
    ["/bin/sh -c 'rm -rf x'", ["/bin/sh"]],
    ["command sh -c 'rm -rf x'", ["command"]],
  ] as [string, string[]][]) {
    it(command, () => assert.equal(read(command, always).auto, false));
  }
});

describe("demandent le feu vert : les secrets cachés derrière un motif, un .. ou un cd", () => {
  const expand = (word: string) => (/Messag\?s|Keychai\*/.test(word) ? [word.replace("Messag?s", "Messages").replace("Keychai*", "Keychains")] : []);
  for (const command of [
    "strings ~/Library/Messag?s/chat.db",
    "cat ~/Library/Keychai*/login.keychain-db",
    "cat ~/Library/Caches/../Messages/chat.db",
    "cd ~/Library && strings Messages/chat.db",
    "cat ~/$'\\x2e'ssh/id_ed25519",
    "echo $OPENAI_API_KEY",
    "cat ~/.zprofile",
    "grep -r motdepasse /**/*",
  ]) {
    it(command, () => assert.equal(judge(command, "read", [], expand).auto, false));
  }
  it("un motif ordinaire passe", () => assert.deepEqual(judge("ls ~/Desktop/*.pdf", "read", [], () => ["/Users/x/Desktop/a.pdf"]), { auto: true, why: "lecture", rules: [] }));
});

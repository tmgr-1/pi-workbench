import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { HELP_TOPIC_KEYS, helpFor, helpRequest } from "../../src/cli/help.js";
import { parseArguments, validateInvocation } from "../../src/cli/cli.js";

const EXPECTED_TOPICS = [
  "",
  "approval",
  "approval approve",
  "approval deny",
  "approvals",
  "config",
  "config effective",
  "doctor",
  "goal",
  "goal abandon",
  "goal abort",
  "goal core-activate",
  "goal core-save",
  "goal design",
  "goal list",
  "goal message",
  "goal new",
  "goal pause",
  "goal reopen",
  "goal resume",
  "goal show",
  "help",
  "init",
  "logs",
  "open",
  "process",
  "process log",
  "process start",
  "process status",
  "process stop",
  "repair",
  "serve",
  "status",
  "stop",
  "supervisor",
  "tui",
  "uninstall",
  "version",
];

test("every CLI command and subcommand has complete help", () => {
  assert.deepEqual([...HELP_TOPIC_KEYS].sort(), EXPECTED_TOPICS);
  for (const key of HELP_TOPIC_KEYS) {
    const help = helpFor(key ? key.split(" ") : []);
    assert.match(help, /^pi-work|^Pi Workbench/);
    assert.match(help, /Usage:/);
    assert.match(help, /Help:/);
    assert.match(help, /Show (?:this|the same) help/);
  }
});

test("help resolves in every supported form without configuration", () => {
  const cases = [
    [["--help"], [], /pi-work <command>/],
    [["help"], [], /pi-work <command>/],
    [["-h"], [], /pi-work <command>/],
    [["init", "--help"], ["init"], /pi-work init - initialize/],
    [["help", "init"], ["init"], /pi-work init - initialize/],
    [["goal", "new", "--help"], ["goal", "new"], /pi-work goal new - create/],
    [["goal", "help", "new"], ["goal", "new"], /pi-work goal new - create/],
    [["help", "process", "log"], ["process", "log"], /pi-work process log - read/],
    [["approval", "approve", "-h"], ["approval", "approve"], /pi-work approval approve - approve/],
    [["version", "--help"], ["version"], /pi-work version - print/],
  ];
  for (const [arguments_, expectedPath, expectedOutput] of cases) {
    const parsed = parseArguments(arguments_);
    const path = helpRequest(parsed.positional, parsed.flags);
    assert.deepEqual(path, expectedPath, arguments_.join(" "));
    assert.match(helpFor(path), expectedOutput, arguments_.join(" "));
  }
});

test("boolean global options do not consume a following command", () => {
  assert.deepEqual(parseArguments(["--json", "status"]), { positional: ["status"], flags: { json: true } });
  assert.deepEqual(parseArguments(["--help", "goal", "list"]), { positional: ["goal", "list"], flags: { help: true } });
  assert.deepEqual(parseArguments(["--config", "/tmp/profile.yaml", "status"]), { positional: ["status"], flags: { config: "/tmp/profile.yaml" } });
  assert.deepEqual(parseArguments(["approval", "approve", "--always", "approval_0123456789ABCDEF"]), { positional: ["approval", "approve", "approval_0123456789ABCDEF"], flags: { always: true } });
  assert.deepEqual(validateInvocation(["approval", "approve", "approval_0123456789ABCDEF"], { once: true }), ["approval", "approve"]);
  assert.deepEqual(validateInvocation(["approval", "deny", "approval_0123456789ABCDEF"], { because: "Use public docs" }), ["approval", "deny"]);
  assert.match(helpFor(["approval", "approve"]), /next newly created Worker/);
  assert.match(helpFor(["approval", "approve"]), /--always/);
  assert.match(helpFor(["approval", "deny"]), /--because TEXT/);
});

test("invalid options and arguments fail with command-specific help", () => {
  assert.deepEqual(validateInvocation(["init"], { json: true }), ["init"]);
  assert.deepEqual(validateInvocation(["goal", "show", "goal_0123456789ABCDEF"], { config: "/tmp/profile.yaml" }), ["goal", "show"]);
  assert.throws(() => validateInvocation(["init"], { hlep: true }), /pi-work help init/);
  assert.throws(() => validateInvocation(["goal"], {}), /pi-work help goal/);
  assert.throws(() => validateInvocation(["goal", "show"], {}), /pi-work help goal show/);
  assert.throws(() => validateInvocation(["process", "unknown"], {}), /pi-work help process/);
  assert.throws(() => validateInvocation(["unknown"], {}), /pi-work help/);
});

for (const [file, tutorialHeading] of [
  ["user-guide.md", /^## Tutorial: complete a Goal from start to finish$/m],
  ["user-guide.zh-CN.md", /^## 从零完成一个 Goal：完整教程$/m],
]) {
  test(`${file} references every documented CLI topic and the full tutorial`, async () => {
    const guide = await readFile(new URL(`../../docs/${file}`, import.meta.url), "utf8");
    for (const key of EXPECTED_TOPICS.filter(Boolean)) {
      assert.ok(guide.includes(`pi-work ${key}`), `docs/${file} is missing pi-work ${key}`);
    }
    assert.match(guide, tutorialHeading);
  });
}

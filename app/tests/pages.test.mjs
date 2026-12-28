// A session's links: where a click opens one, and what a right click asks.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";
import { test } from "node:test";

const PR = "https://github.com/acme/api/pull/7";
const plain = (value) => JSON.parse(JSON.stringify(value));

/** pages.js on stubbed natives: `open` is links.open, `code` how `cockpit browse` ends, `machine` a remote desk's. */
async function load({ open, code = 0, terminal = "t7", machine, extra } = {}) {
  const seen = { ran: [], browsed: [], external: [], menus: [], notes: [], copied: [] };
  const files = { "/herdr/cockpit.json": JSON.stringify({ bin: "/bin/cockpit", home: "/home/me", machine }), "/home/me/.config/cockpit/config.json": JSON.stringify({ links: { open } }) };
  const stubs = {
    herdr: {
      appHome: () => "/herdr", window: () => ({ platform: "macos" }), readTextFile: async (path) => files[path] ?? null, layout: () => null, run: (c) => seen.ran.push(c), shared: (k) => (k === "cockpit.links.menu" ? extra : undefined),
      focused: () => ({ terminal }), notify: (n) => seen.notes.push(n.title), exec: async (_cmd, args) => (seen.browsed.push([args.find((a) => a.startsWith("HC_TERMINAL_ID")), args.at(-1)]), { code }),
    },
    "./hub.js": { openUrl: async (url) => seen.external.push(url) },
    "./ui.js": { openMenu: (items) => seen.menus.push(items) },
  };
  const context = createContext({ console });
  const modules = new Map();
  const get = async (name) => {
    if (!modules.has(name)) {
      const stub = stubs[name];
      modules.set(name, stub
        ? new SyntheticModule(Object.keys(stub), function () { for (const [k, v] of Object.entries(stub)) this.setExport(k, v); }, { context })
        : new SourceTextModule(await readFile(new URL(`../mods/cockpit/${name}`, import.meta.url), "utf8"), { context, identifier: name }));
    }
    return modules.get(name);
  };
  const main = await get("./pages.js");
  await main.link(get);
  await main.evaluate();
  const work = [];
  const cx = { spawn: (fn) => work.push(fn(cx)), write_to_clipboard: (text) => seen.copied.push(text) };
  return { ...main.namespace, seen, cx, settle: () => Promise.all(work) };
}

test("a click on a session's link opens where links.open says, beside the terminal in front", async () => {
  for (const [options, browsed, external] of [
    [{}, [], [PR]],
    [{ open: "side" }, [["HC_TERMINAL_ID=t7", PR]], []],
    [{ open: "side", code: 1 }, [["HC_TERMINAL_ID=t7", PR]], [PR]],
    [{ open: "side", terminal: null }, [], [PR]],
    [{ open: "side", machine: "desk" }, [], [PR]],
  ]) {
    const f = await load(options);
    f.linkClicks({ items: [{ url: PR }] }).onClick(null, f.cx);
    await f.settle();
    assert.deepEqual([f.seen.browsed, f.seen.external, f.seen.notes], [browsed, external, []], JSON.stringify(options));
  }
});

test("a right click offers Herdr, the default browser and the URL, whatever links.open says", async () => {
  const f = await load();
  f.linkClicks({ items: [{ url: PR }] }).onRightClick();
  const items = plain(f.seen.menus[0]).filter((i) => i !== "separator");
  assert.deepEqual(items.map((i) => i.label), ["Open in Herdr", "Open in default browser", "Copy URL"]);
  for (const i of items) f.linkCommand(i.command.slice("link:".length), f.cx);
  await f.settle();
  assert.deepEqual([f.seen.browsed, f.seen.external, f.seen.copied], [[["HC_TERMINAL_ID=t7", PR]], [PR], [PR]]);

  const refused = await load({ code: 1 });
  refused.linkCommand(`side:${PR}`, refused.cx);
  await refused.settle();
  assert.deepEqual([refused.seen.external, refused.seen.notes], [[PR], ["Opened in your browser"]], "asked for and refused: said");
});

test("another mod's way to open a page is offered for the pages it names, and only a listed one runs", async () => {
  const extra = [{ label: "Open in Desk", icon: "git-pull-request", pattern: "/pull/\\d+", command: "desk.pr" }, { label: "Bad", pattern: "(", command: "bad.one" }, { label: "Odd", pattern: ".", command: "app.quit:now" }];
  const f = await load({ extra });
  f.linkClicks({ items: [{ url: PR }] }).onRightClick();
  f.linkClicks({ items: [{ url: "https://ci.test/1" }] }).onRightClick();
  const labels = plain(f.seen.menus).map((m) => m.map((i) => i.label ?? i));
  assert.deepEqual(labels, [["Open in Herdr", "Open in default browser", "Open in Desk", "separator", "Copy URL"], ["Open in Herdr", "Open in default browser", "separator", "Copy URL"]]);
  f.linkCommand(f.seen.menus[0][2].command.slice("link:".length), f.cx);
  f.linkCommand(`app.quit:${PR}`, f.cx);
  f.linkCommand("desk.pr:https://ci.test/1", f.cx);
  await f.settle();
  assert.deepEqual([f.seen.ran, f.seen.browsed, f.seen.external], [[`desk.pr:${PR}`], [], []]);
});

test("a group of several lists them; a right click asks where for the one picked", async () => {
  const f = await load({ open: "side" });
  const g = { name: "GitHub", icon: "git-pull-request", items: [{ url: PR, detail: "#7" }, { url: `${PR}1`, title: "Quota" }] };
  f.linkClicks(g).onClick();
  f.linkClicks(g).onRightClick();
  assert.deepEqual(plain(f.seen.menus).map((m) => m.map((i) => i.command)), [[`link:${PR}`, `link:${PR}1`], [`link:menu:${PR}`, `link:menu:${PR}1`]]);
  f.linkCommand(`menu:${PR}1`, f.cx);
  assert.equal(f.seen.menus[2][0].command, `link:side:${PR}1`);
});

test("only a web page is opened or copied", async () => {
  const f = await load();
  for (const arg of ["file:///etc/passwd", "side:/Applications/Calculator.app", "copy:rm -rf ~", "other:https://a.test"]) f.linkCommand(arg, f.cx);
  await f.settle();
  assert.deepEqual([f.seen.browsed, f.seen.external, f.seen.copied, f.seen.menus], [[], [], [], []]);
});

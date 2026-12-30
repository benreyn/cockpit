// The chat's sends, edits and answers from the box, against a hub whose answers the test releases by hand.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";
import { test } from "node:test";

const MODS = new URL("../mods/cockpit/", import.meta.url);

async function subjectFixture({ focusedOn = "t41", planFor = () => ({}) } = {}) {
  const calls = [], acts = [], asked = [], starts = [];
  const shared = { layout: "cockpit-chat" };
  // Herdr's focus as it is with an agent in front: its pane's terminal, its tab, and the agent its blocks would show.
  const focus = focusedOn ? { agent: focusedOn, terminal: focusedOn, tab: `tab-${focusedOn}` } : {};
  // Each hub act waits until the test answers it.
  const waiting = [];
  const context = createContext({ console });
  const imports = {
    herdr: {
      focused: () => focus,
      agents: () => ["t41", "t42", "t45"].map((address) => ({ address, tab: `tab-${address}` })),
      spaces: () => [],
      run: (...args) => calls.push(args),
      shared: (key) => shared[key] ?? null,
      setShared: (key, value) => (shared[key] = value),
      notify: (n) => calls.push(["notify", n]),
      layout: () => null,
    },
    "./hub.js": {
      subscribe: (cx, spec, onMessage) => {
        calls.push(["subscribe", spec]);
        if (spec.views[0].name === "start") starts.push((run) => onMessage({ view: "start", value: { run } }, cx));
        return { stop() {} };
      },
      fetchDetails: async (_kind, { request }) => (asked.push(request), planFor(request)),
      act: (app, action, args) => new Promise((resolve, reject) => { acts.push([app, action, args]); waiting.push({ resolve, reject }); }),
      view: async () => null,
      openUrl: () => {},
      sleep: async () => {},
      install: async () => ({}),
      cockpit: async () => ({ code: 0, stdout: "", stderr: "" }),
      isUnconfirmed: (e) => Boolean(e?.unconfirmed),
      remoteMachine: () => null,
    },
  };
  const sources = new Map(), modules = new Map();
  const folder = new URL(MODS);
  for (const name of await readdir(folder)) {
    if (!name.endsWith(".js")) continue;
    const text = await readFile(new URL(name, folder), "utf8");
    sources.set(`./${name}`, text);
    for (const match of text.matchAll(/import\s*\{([^}]+)\}\s*from\s*"(herdr|gpui-kit|gpui-base)"/g)) {
      const exports = (imports[match[2]] ??= {});
      for (const word of match[1].split(",")) {
        const key = word.trim().split(/\s+as\s+/)[0];
        exports[key] ??= () => { throw new Error(`unexpected native call: ${key}`); };
      }
    }
  }
  function load(name) {
    if (modules.has(name)) return modules.get(name);
    const native = imports[name];
    const module = native
      ? new SyntheticModule(Object.keys(native), function () {
        for (const [key, value] of Object.entries(native)) this.setExport(key, value);
      }, { context })
      : new SourceTextModule(sources.get(name), { context, identifier: name });
    modules.set(name, module);
    return module;
  }
  const module = new SourceTextModule('export * from "./chat.js"; export { default as Chat } from "./chat.js"; export { ChatStart } from "./chatstart.js"; export { AgentsModel } from "./agentsui.js"; export { keyed, unkey } from "./person.js";', { context });
  await module.link(load);
  await module.evaluate();
  const mod = module.namespace;
  const chat = Object.create(mod.Chat.prototype);
  let typed = "";
  Object.assign(chat, { drafts: new Map(), sends: new Map(), edits: new Map(), typedPicks: new Map(), files: [], target: undefined, limit: null, model: { row: () => null, value: null }, input: { value: () => typed, set_value: (t) => (typed = t), focus() {} } });
  const work = [];
  const cx = { notify() {}, spawn: (f) => work.push(f(cx)), timer: { after: () => {} } };
  const tick = () => new Promise((r) => setTimeout(r, 5));
  return { mod, chat, cx, calls, acts, asked, starts, waiting, shared, focus, type: (t) => (typed = t), settled: () => Promise.all(work), tick };
}

test("a keyed pick from another subject's menu cannot change the newly opened agent", async () => {
  for (const driven of [true, false]) {
    const f = await subjectFixture();
    const [a, b] = driven ? ["claude:1", "claude:2"] : ["t41", "t42"];
    f.chat.picker = (_id, opts) => opts;
    const show = (target) => {
      f.chat.command(`chat:open:${target}`, f.cx);
      if (driven) f.chat.sessions = { session: { key: target, model: "opus", working: false } };
      else f.chat.value = { agent: { terminal: `app:${target}`, status: "idle" } };
    };
    const menu = () => f.chat.pickChip({ id: "chat-pick-effort", items: [{ label: "High", command: "pick:effort:high" }] }, {});
    const choose = (raw) => {
      const { command, key } = f.mod.unkey(raw);
      f.chat.command(command, f.cx, key);
    };
    show(a);
    const stale = f.mod.keyed(menu().items[0].command);
    show(b);
    choose(stale);
    await f.settled();
    assert.equal(f.acts.length, 0, "the still-valid menu key cannot apply A's choice to B");
    choose(f.mod.keyed(menu().items[0].command));
    assert.equal(f.acts.length, 1, "a fresh menu for B still works");
    const args = f.acts[0][2][0];
    assert.equal(driven ? args.key : args.terminal, driven ? b : `app:${b}`);
    f.waiting[0].resolve({ note: "set" });
    await f.settled();
  }
});

test("an edit's send leaves words typed into the box while it was on its way", async () => {
  const key = "claude:1793611000000-0";
  const f = await subjectFixture();
  f.chat.open(key, f.cx);
  f.chat.sessions = { session: { key, working: true, messages: [] } };
  f.chat.model.row = () => ({ terminal: key, driven: true, status: "working" });
  f.type("Half a thought");
  f.chat.edits.set(f.chat.target, { id: "q1", draft: { text: f.chat.input.value(), files: [] } });
  f.type("Then the docs, and the changelog");
  f.chat.send(f.cx);
  // While it is on its way, the person types something new.
  f.type("A new idea typed meanwhile");
  f.waiting[0].resolve({ note: "" });
  await f.settled();
  assert.equal(f.chat.input.value(), "A new idea typed meanwhile", "words typed meanwhile stay (send's own comment says so)");
});

test("an answer from the box whose hub reply never came is 'Not confirmed', not 'Not sent'", async () => {
  const f = await subjectFixture();
  // A terminal agent waiting on a free-text question.
  let row = { terminal: "app:t41", status: "blocked", question: { kind: "text", text: "Which branch?", asked: "fp1", choices: [] } };
  const model = Object.create(f.mod.AgentsModel.prototype); Object.assign(model, { view: "chat", busy: new Map(), picks: new Map(), drawn: new Map(), opened: new Set(), replying: null });
  model.value = { agents: [row] };
  model.row = () => row;
  model.shown = () => row.question;
  model.reply = { value: () => model._reply ?? "", set_value: (t) => (model._reply = t), focus() {} };
  f.chat.model = model;
  f.chat.watch("t41", f.cx);
  f.chat.value = { agent: row };
  f.type("main");
  f.chat.send(f.cx);
  await f.tick();
  assert.deepEqual(JSON.parse(JSON.stringify(f.acts[0].slice(0, 2))), ["agents", "answer"]);
  // The hub took the answer, then the connection dropped before its reply (hub.js marks this unconfirmed).
  f.waiting[0].reject(Object.assign(new Error("the cockpit hub closed the connection"), { unconfirmed: true }));
  await f.settled();
  await f.tick();
  assert.equal(f.chat.sent?.state, "unconfirmed", "the answer may have gone: it is not 'Not sent'");
});

test("…and sending after that does not send the answer's words again as a prompt", async () => {
  const f = await subjectFixture();
  let row = { terminal: "app:t41", status: "blocked", question: { kind: "text", text: "Which branch?", asked: "fp1", choices: [] } };
  const model = Object.create(f.mod.AgentsModel.prototype); Object.assign(model, { view: "chat", busy: new Map(), picks: new Map(), drawn: new Map(), opened: new Set(), replying: null });
  model.value = { agents: [row] };
  model.row = () => row;
  model.shown = () => row?.question ?? null;
  model.reply = { value: () => model._reply ?? "", set_value: (t) => (model._reply = t), focus() {} };
  f.chat.model = model;
  f.chat.watch("t41", f.cx);
  f.chat.value = { agent: row };
  f.type("main");
  f.chat.send(f.cx);
  await f.tick();
  f.waiting[0].reject(Object.assign(new Error("the cockpit hub closed the connection"), { unconfirmed: true }));
  await f.settled();
  await f.tick();
  // It had gone: the agent took the answer and the question is gone.
  row = { terminal: "app:t41", status: "working", question: null };
  f.chat.value = { agent: row };
  f.chat.send(f.cx); // Retry
  await f.tick();
  assert.equal(f.acts.length, 1, "the words already went once");
});

test("an answer from the box that lands after the reader left for B leaves nothing in A's box to send again", async () => {
  const f = await subjectFixture();
  let row = { terminal: "app:t41", status: "blocked", question: { kind: "text", text: "Which branch?", asked: "fp1", choices: [] } };
  const other = { terminal: "app:t42", status: "idle" };
  const model = Object.create(f.mod.AgentsModel.prototype);
  Object.assign(model, { view: "chat", busy: new Map(), picks: new Map(), drawn: new Map(), opened: new Set(), replying: null });
  model.value = { agents: [row, other] };
  model.row = (t) => (String(t).endsWith("t41") ? row : other);
  model.shown = (r) => r?.question ?? null;
  model.reply = { value: () => model._reply ?? "", set_value: (t) => (model._reply = t), focus() {} };
  f.chat.model = model;
  f.chat.watch("t41", f.cx);
  f.chat.value = { agent: row };
  f.type("main");
  f.chat.send(f.cx);
  await f.tick();
  // The reader moves on to B before the hub answers.
  f.chat.watch("t42", f.cx);
  f.chat.value = { agent: other };
  f.waiting[0].resolve({ note: "Answered: main" });
  await f.settled();
  await f.tick();
  row = { terminal: "app:t41", status: "working", question: null };
  f.chat.watch("t41", f.cx);
  assert.equal(f.chat.input.value(), "", "back on A, the answer that went is not offered again");
});

test("Start on a plan's card says so to the agent and leaves the box alone, Retry starts it again", async () => {
  const f = await subjectFixture();
  let row = { terminal: "app:t41", address: "t41", plan: { view: "plan-9d2e0000-1", title: "Daily quotas" } };
  f.chat.target = "t41";
  f.chat.session = () => null;
  f.chat.row = () => row;
  Object.defineProperty(f.chat, "sent", { get: () => f.chat.sends.get("t41") ?? null });
  f.type("and the export?");
  f.chat.startPlan(f.cx);
  f.chat.startPlan(f.cx);
  assert.deepEqual(JSON.parse(JSON.stringify(f.acts)), [["queue", "tell", ["app:t41", "Start the plan"]]], "a second click while it goes sends nothing");
  f.waiting[0].resolve({ error: "refused: it is gone" });
  await f.settled();
  assert.equal(f.chat.sent.state, "failed");
  f.chat.retry(f.cx);
  assert.equal(f.acts[1][2][1], "Start the plan", "Retry is the plan's, not the box's words");
  f.waiting[1].resolve({ ok: true });
  await f.settled();
  assert.equal(f.chat.input.value(), "and the export?");
  assert.equal(f.chat.sent, null);
  f.chat.startPlan(f.cx);
  assert.equal(f.acts.length, 2, "the row still has the plan for a moment: a late click starts nothing twice");
  // Started elsewhere meanwhile: Retry sends nothing.
  f.chat.sends.set("t41", { state: "failed", start: true });
  row = { ...row, plan: null };
  f.chat.retry(f.cx);
  assert.equal(f.acts.length, 2);
  assert.equal(f.chat.sent, null);
});

test("Comment on a plan's card opens the box on its words, which alone are not sent", async () => {
  const f = await subjectFixture();
  f.chat.target = "t41";
  f.chat.session = () => null;
  f.chat.row = () => ({ terminal: "app:t41", address: "t41", plan: { view: "plan-9d2e0000-1", title: "Daily quotas" } });
  f.chat.hints = () => ({ items: [] });
  Object.defineProperty(f.chat, "sent", { get: () => f.chat.sends.get("t41") ?? null });
  f.chat.commentPlan(f.cx);
  assert.equal(f.chat.input.value(), "On the plan: ");
  f.chat.send(f.cx);
  assert.equal(f.acts.length, 0);
  f.type("per account");
  f.chat.commentPlan(f.cx);
  f.chat.commentPlan(f.cx);
  assert.equal(f.chat.input.value(), "On the plan: per account", "typed words stay, the opening is there once");
  f.chat.send(f.cx);
  assert.deepEqual(JSON.parse(JSON.stringify(f.acts)), [["queue", "tell", ["app:t41", "On the plan: per account"]]]);
  f.waiting[0].resolve({ ok: true });
  await f.settled();
  assert.equal(f.chat.input.value(), "");
});

test("a plan left to review opens in the side panel by itself once", async () => {
  const f = await subjectFixture();
  assert.equal(f.mod.planSeen("plan-9d2e0000-1"), false);
  assert.equal(f.mod.planSeen("plan-9d2e0000-1"), true);
  assert.equal(f.mod.planSeen("plan-9d2e0000-2"), false, "a rewrite is a plan of its own");
});

// The empty box in front, its start form's plan coming back as `place`.
async function emptyBox(place) {
  const f = await subjectFixture({ focusedOn: null, planFor: (r) => ({ ok: true, place, label: "eng-412", driven: r.driven, agent: "claude", steps: [], blockers: [], choices: { agents: [{ id: "claude", name: "Claude Code", drives: true }] } }) });
  Object.assign(f.chat, { target: null, value: { agent: null, messages: [] }, starter: new f.mod.ChatStart(), row: () => null, session: () => null, driven: () => false, hints: () => ({ items: [] }) });
  const press = async () => {
    f.chat.send(f.cx, "key");
    await f.tick();
  };
  // What the hub did: a start with an agent step handed it the prompt, one with only a space step brought it into view.
  const over = (pane, step = "agent") => f.starts.at(-1)({ id: f.chat.starter.run.id, label: "eng-412", state: "done", steps: [{ id: step, text: "" }], made: pane ? { pane } : {} });
  const held = () => [f.chat.target, f.chat.input.value(), [...f.chat.files]];
  const told = () => f.calls.filter(([what]) => what === "notify").map(([, n]) => n);
  return { ...f, press, over, held, told };
}

test("files attached in the empty box go with the start, after its words, and leave the box with them", async () => {
  const f = await emptyBox("worktree");
  f.type("ENG-412 match the mock");
  f.chat.attach("/tmp/acme/mock.png", f.cx);
  f.chat.attach("/tmp/acme/notes.txt", f.cx);
  await f.press();
  assert.deepEqual([f.acts.length, f.acts[0]?.[2][0].text], [1, "ENG-412 match the mock\n/tmp/acme/mock.png\n/tmp/acme/notes.txt"]);
  f.over("claude:s-41");
  assert.deepEqual(f.held(), ["claude:s-41", "", []]);
  assert.deepEqual(f.told(), []);
});

test("a file attached while the start runs waits in the new agent's box", async () => {
  const f = await emptyBox("worktree");
  f.type("ENG-412");
  f.chat.attach("/tmp/acme/mock.png", f.cx);
  await f.press();
  f.chat.attach("/tmp/acme/late.png", f.cx);
  f.over("claude:s-41");
  assert.deepEqual(f.held(), ["claude:s-41", "", ["/tmp/acme/late.png"]]);
});

test("work that was open already takes no prompt: the words and files stay in a box, and the person is told", async () => {
  // The last one was opened elsewhere after the plan: what the hub did counts.
  for (const [place, pane, box] of [["focus", null, "start:"], ["space", "claude:s-41", "claude:s-41"], ["worktree", null, "start:"]]) {
    const f = await emptyBox(place);
    f.type("ENG-412 match the mock");
    f.chat.attach("/tmp/acme/mock.png", f.cx);
    await f.press();
    f.over(pane, "space");
    assert.deepEqual(f.held(), [box, "ENG-412 match the mock", ["/tmp/acme/mock.png"]]);
    assert.equal(f.told().length, 1);
    assert.match(f.told()[0].title, /eng-412.*open already/);
  }
});

test("a start that ends while another agent is in front leaves that agent's draft alone", async () => {
  const f = await emptyBox("worktree");
  f.chat.open("start:", f.cx);
  f.type("ENG-412");
  await f.press();
  f.chat.open("t42", f.cx);
  f.type("a draft for t42");
  f.chat.attach("/tmp/acme/t42.png", f.cx);
  f.over("claude:s-41");
  assert.deepEqual(f.held(), ["claude:s-41", "", []]);
  assert.deepEqual([f.chat.drafts.get("t42")?.text, [...(f.chat.drafts.get("t42")?.files ?? [])]], ["a draft for t42", ["/tmp/acme/t42.png"]]);
});

test("work planned as open that the hub started after all took its words and files: none are left to send twice", async () => {
  const f = await emptyBox("focus");
  f.type("ENG-412 match the mock");
  f.chat.attach("/tmp/acme/mock.png", f.cx);
  await f.press();
  f.over("claude:s-41");
  assert.deepEqual([f.held(), f.told()], [["claude:s-41", "", []], []]);
});

test("⏎ in the box of an agent just started, not listed yet, starts no second one", async () => {
  const f = await emptyBox("worktree");
  f.type("ENG-412");
  await f.press();
  f.chat.attach("/tmp/acme/late.png", f.cx);
  f.over("t45");
  await f.press();
  assert.equal(f.acts.filter(([app, action]) => app === "start" && action === "work").length, 1);
  assert.deepEqual(f.held(), ["t45", "", ["/tmp/acme/late.png"]], "it waits there");
  assert.equal(f.told().length, 1);
});

test("a start that failed in its terminal holds back no new one typed there, and its Retry from another box is followed", async () => {
  const f = await emptyBox("worktree");
  const works = () => f.acts.filter(([app, action]) => app === "start" && action === "work").length;
  const failed = () => f.starts.at(-1)({ id: f.chat.starter.run.id, state: "failed", steps: [{ id: "agent", text: "" }], made: { pane: "t45" }, error: { step: "setup", text: "exit 1" } });
  f.type("ENG-412");
  await f.press();
  failed();
  assert.equal(f.chat.target, "t45");
  assert.equal(f.chat.starter.expects("t45"), false);
  f.chat.open("start:", f.cx);
  f.type("ENG-412");
  await f.press();
  assert.deepEqual(f.acts.at(-1).slice(0, 2), ["start", "retry"]);
  f.waiting.at(-1).resolve({ note: "running the setup again" });
  await f.tick();
  failed();
  assert.deepEqual(f.held(), ["t45", "", []], "followed to its terminal again");
  f.type("ENG-415");
  f.chat.starter.sync("ENG-415", f.cx);
  await f.press();
  f.chat.starter.sync("ENG-415", f.cx, Date.now() + 1000);
  await f.tick();
  assert.deepEqual([works(), f.told()], [2, []]);
});

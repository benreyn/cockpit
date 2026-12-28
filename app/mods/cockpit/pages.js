// The pages of a session's links (its PRs, ticket, CI, cited pages): a click opens one where `links.open` says, as a
// Cmd-click in a terminal does, a right click asks where.

import { focused, notify, run, shared } from "herdr";
import * as hub from "./hub.js";
import { browseBeside, sideInstall } from "./link.js";
import { openMenu } from "./ui.js";

const WEB = /^https?:\/\//i;

/**
 * Opens a page: `how` "side" is the side browser beside the terminal in front, "browser" the person's own, none what
 * `links.open` says. What the side browser does not take goes to the person's own, and is said when they asked for it.
 */
export async function openPage(url, how = null) {
  if (!url) return;
  const terminal = focused()?.terminal;
  if (how !== "browser" && terminal && WEB.test(url)) {
    const install = await sideInstall(how === "side");
    if (install && (await browseBeside(url, terminal, install))) return;
  }
  if (how === "side") notify({ title: "Opened in your browser", body: "The side browser did not take the page.", level: "info", timeout: 4000 });
  await hub.openUrl(url);
}

/**
 * What other mods open a page with, theirs to add to the shared list: `{label, icon, pattern, command}`, `icon` one of
 * cockpit's, for the URLs `pattern` matches. Picked, `command` (`<mod>.<name>`) runs with `:<url>` after it.
 */
const EXTRA = "cockpit.links.menu";
const extras = (url) =>
  (shared(EXTRA) ?? []).filter((i) => {
    try {
      return /^[\w-]+\.[\w-]+$/.test(i.command) && new RegExp(i.pattern).test(url);
    } catch {
      return false;
    }
  });

/** Where to open a page, or its URL to copy. */
export const pageMenu = (url) =>
  openMenu([
    { label: "Open in Herdr", icon: "globe", command: `link:side:${url}` },
    { label: "Open in default browser", icon: "external", command: `link:browser:${url}` },
    ...extras(url).map((i) => ({ label: i.label, icon: i.icon, command: `link:${i.command}:${url}` })),
    "separator",
    { label: "Copy URL", icon: "copy", command: `link:copy:${url}` },
  ]);

/** Runs `link:[<how>:]<url>`, a web page only: `open` given a file or an app would run it. */
export function linkCommand(arg, cx) {
  const [, how = null, url] = /^(?:(side|browser|copy|menu|[\w-]+\.[\w-]+):)?(https?:\/\/.*)$/i.exec(arg) ?? [];
  if (!url) return;
  if (how === "copy") cx.write_to_clipboard(url);
  else if (how === "menu") pageMenu(url);
  else if (how?.includes(".")) extras(url).some((i) => i.command === how) && run(`${how}:${url}`);
  else cx.spawn(async () => openPage(url, how));
}

/** The pages of these groups as a menu; `how` is what picking one does (see `linkCommand`). */
export const listPages = (groups, how = "") =>
  openMenu(
    groups.flatMap((g) => (g.items ?? [g]).map((it) => ({ label: [g.name, it.detail || it.title].filter(Boolean).join(" · "), icon: g.icon || "link", command: `link:${how}${it.url}` }))),
    { width: 320 },
  );

/** What a click and a right click on a group of links do: its one page, or the list to pick from first. */
export function linkClicks(g) {
  const items = g.items ?? [g];
  if (items.length > 1) return { onClick: () => listPages([g]), onRightClick: () => listPages([g], "menu:") };
  const url = items[0]?.url;
  return url ? { onClick: (_e, cx) => cx.spawn(async () => openPage(url)), onRightClick: () => pageMenu(url) } : {};
}

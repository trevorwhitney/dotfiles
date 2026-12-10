import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, exec, focused, nextCommand, notify, openOverlay, panes, props, run, spaces, theme } from "herdr";

// Adapted from Herdr's tmux-prefix example (Apache-2.0, see LICENSE).
// https://github.com/herdrdev/herdr-layout-examples/tree/0ec967640bf854ffb839e9af06c1e0c328bc9815/tmux-prefix
const repeatMs = 600;
const directions = [["h", "left"], ["j", "down"], ["k", "up"], ["l", "right"]];
const selectionDirections = new Map([
  ...directions.flatMap(([key, direction]) => [[key, direction], [direction, direction]]),
  ["H", "line_start"], ["L", "line_end"], ["home", "home"], ["end", "end"],
  ["pageup", "page_up"], ["pagedown", "page_down"],
]);

function command(keys, label, name, args, repeat = false) {
  return { keys, label, repeat, perform: () => run(name, args) };
}

function sendKey(keys) {
  const terminal = focused()?.terminal;
  if (terminal) run("terminal.send_key", { terminal, keys });
}

function worktree(action, height) {
  const target = focused();
  if (!target?.space) return;
  openOverlay({
    mod: "worktree", kind: "dialog", width: action === "open" ? 560 : 460, height,
    props: { action, space: target.space, folder: target.cwd },
  });
}

function adjacentPane(offset, action) {
  const target = focused();
  if (!target?.pane) return;
  const tabPanes = panes().filter(pane => pane.tab === target.tab);
  const index = tabPanes.findIndex(pane => pane.pane === target.pane);
  if (index < 0 || tabPanes.length < 2) return;
  const next = tabPanes[(index + offset + tabPanes.length) % tabPanes.length].pane;
  if (action === "swap") run("pane.swap", { pane: target.pane, target: next });
  else run("pane.focus", { pane: next });
}

const commonBindings = [
  command(["ctrl-c"], "Start Work", "mod.open", { name: "start-work" }),
  command(["ctrl-z"], "Open in Zed", "mod.open", { name: "changes-zed" }),
  command(["|", "_", "%"], "Split right", "pane.split", { direction: "right" }),
  command(["-", '"'], "Split down", "pane.split", { direction: "down" }),
  command(["c"], "New shell tab", "tab.new"),
  ...directions.map(([key, direction]) => command([key, direction], "Focus " + direction, "pane.go", { direction }, true)),
  command(["ctrl-p", "["], "Previous tab", "tab.prev", {}, true),
  command(["ctrl-n", "]"], "Next tab", "tab.next", {}, true),
  command(["ctrl-h", "ctrl-j", "w", "s", "f"], "Find tabs, spaces and agents", "mod.open", { name: "picker" }),
  { keys: ["ctrl-o"], label: "Open worktree", perform: () => worktree("open", 480) },
  command(["z"], "Zoom pane", "pane.zoom"),
];

const bindings = [
  ...commonBindings,
  ...directions.map(([key, direction]) => command([key.toUpperCase()], "Resize " + direction, "pane.resize", { direction, px: 24 }, true)),
  { keys: ["q"], label: "Choose a pane by number", keepOpen: true, perform: (view, cx) => view.showPanes(cx) },
  { keys: ["o"], label: "Next pane", perform: () => adjacentPane(1, "focus") },
  { keys: ["<", "{"], label: "Swap with previous pane", perform: () => adjacentPane(-1, "swap") },
  { keys: [">", "}"], label: "Swap with next pane", perform: () => adjacentPane(1, "swap") },
  command(["x"], "Close pane", "pane.close"),
  command(["&"], "Close tab", "tab.close"),
  command([","], "Rename tab", "tab.rename"),
  command(["$"], "Rename space", "space.rename"),
  command(["ctrl-y"], "Rename pane", "pane.rename"),
  command(["("], "Previous space", "space.prev", {}, true),
  command([")"], "Next space", "space.next", {}, true),
  command(["C"], "New space", "space.new"),
  command([":"], "Command palette", "app.palette"),
  command(["ctrl-b"], "Find live and saved agent sessions", "mod.open", { name: "session-palette" }),
  command(["ctrl-w"], "Find running work", "mod.open", { name: "picker" }),
  { keys: ["ctrl-a", "W"], label: "New worktree", perform: () => worktree("new", 280) },
  { keys: ["ctrl-x"], label: "Confirm worktree removal", perform: () => worktree("remove", 280) },
  { keys: ["ctrl-t"], label: "Open scratch Vim tab", keepOpen: true, perform: (view, cx) => view.openScratch(cx) },
  command(["d", "ctrl-d"], "Minimize Herdr", "window.minimize"),
  command(["/"], "Search terminal history", "terminal.search"),
  { keys: ["v", "enter"], label: "Select terminal text", keepOpen: true, perform: (view, cx) => view.startSelection(cx) },
  command(["p"], "Paste from clipboard", "terminal.paste"),
  command(["y"], "Copy terminal selection", "terminal.copy"),
  ...["ctrl-k", "ctrl-l", "ctrl-q"].map(key => ({
    keys: [key], label: "Send " + keyLabel(key) + " to terminal", perform: () => sendKey(key),
  })),
  ...Array.from({ length: 10 }, (_, i) => {
    const index = i + 1;
    return command([String(index % 10)], "Tab " + index, "tab.select", { index });
  }),
];

function keyLabel(key) {
  return key.startsWith("ctrl-") ? "Ctrl+" + key.slice(5).toUpperCase() : key;
}

function keyName(event) {
  const { key, key_char: character, modifiers } = event;
  if (modifiers.platform || modifiers.alt || modifiers.function) return null;
  if (modifiers.control) return modifiers.shift ? null : "ctrl-" + key;
  if (character === " ") return "space";
  if (character && !/[\x00-\x1f\x7f]/.test(character)) return character;
  return modifiers.shift && key.length === 1 ? key.toUpperCase() : key;
}

function forwardKey(key) {
  if (["enter", "tab", "backspace", "left", "right", "up", "down", "space"].includes(key)) return key;
  if (/^[A-Z]$/.test(key)) return "shift-" + key.toLowerCase();
  if (key === "\\") return "backslash";
  if (key.length === 1 && "abcdefghijklmnopqrstuvwxyz0123456789`[],=-.';/".includes(key)) return key;
  return null;
}

export default class TmuxPrefix extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.all = false;
    this.repeat = false;
    this.generation = 0;
    // Herdr's scoped bindings take precedence over app shortcuts such as Ctrl+H.
    cx.spawn(async cx => {
      while (!this.closed) {
        const key = await nextCommand();
        cx.notify();
        this.useKey(key, cx);
      }
    });
  }

  dismiss() {
    if (this.closed) return;
    this.closed = true;
    closeOverlay(props().overlay);
  }

  showPanes(cx) {
    const tab = focused()?.tab;
    this.paneChoices = panes().filter(pane => pane.tab === tab);
    cx.notify();
  }

  choosePane(pane) {
    this.dismiss();
    if (pane) run("pane.focus", { pane: pane.pane });
  }

  startSelection(cx) {
    const terminal = focused()?.terminal;
    if (!terminal) return this.dismiss();
    this.selectionTerminal = terminal;
    run("terminal.select", { terminal, at: "cursor" });
    cx.notify();
  }

  selectText(key) {
    const terminal = this.selectionTerminal;
    const direction = selectionDirections.get(key);
    if (direction) {
      run("terminal.adjust_selection", { terminal, direction });
    } else if (key === "y" || key === "enter" || key === "escape") {
      this.dismiss();
      if (key !== "escape") run("terminal.copy");
      run("terminal.clear_selection", { terminal });
    }
  }

  openScratch(cx) {
    const space = spaces().find(space => space.active);
    this.openingScratch = true;
    cx.notify();
    cx.spawn(async cx => {
      let folder;
      let error;
      try {
        const result = await exec("mktemp", ["-d"], { on: space?.machine });
        folder = result.stdout?.trim();
        if (result.code !== 0 || !folder) error = result.stderr?.trim() || "mktemp failed.";
      } catch (cause) {
        error = cause.message;
      }
      if (this.closed) return;
      cx.notify();
      this.dismiss();
      if (error) notify({ title: "Could not open scratch tab", body: error, level: "warning" });
      else run("tab.new", { space: space?.id, name: "tmp", folder, argv: ["vim"] });
    });
  }

  useKey(key, cx) {
    if (this.closed) return;
    if (this.selectionTerminal) return this.selectText(key);
    if (key === "escape") return this.dismiss();
    if (this.openingScratch) return;
    if (this.paneChoices) {
      const index = /^[0-9]$/.test(key ?? "") ? Number(key) : -1;
      return this.choosePane(this.paneChoices[index]);
    }
    if (key === "?" || key === "space") {
      this.all = !this.all;
      this.repeat = false;
      this.generation++;
      cx.notify();
      return;
    }
    const binding = bindings.find(binding => binding.keys.includes(key));
    if (binding) return this.perform(binding, cx);
    this.dismiss();
    const forwarded = this.repeat && key && forwardKey(key);
    if (forwarded) sendKey(forwarded);
  }

  perform(binding, cx) {
    if (this.openingScratch || this.closed) return;
    if (!binding.repeat) {
      this.repeat = false;
      this.generation++;
      if (!binding.keepOpen) this.dismiss();
    }
    binding.perform(this, cx);
    if (binding.repeat) {
      this.repeat = true;
      const generation = ++this.generation;
      cx.timer.after(repeatMs, () => {
        if (this.generation === generation) this.dismiss();
      });
      cx.notify();
    }
  }

  render() {
    const t = theme();
    const paneChoices = this.paneChoices;
    const rows = this.all ? bindings : commonBindings;
    let title = "Ctrl+Q";
    if (this.openingScratch) title = "Opening scratch tab…";
    else if (this.selectionTerminal) title = "Select terminal text";
    else if (paneChoices) title = "Choose a pane";
    else if (this.repeat) title = "Repeat shortcut";
    const list = v_flex().max_h(280).min_h(0).overflow_y_scrollbar();
    if (this.selectionTerminal) {
      list.child(div().text_color(t.muted).child("h j k l or arrows extend · H / L go to line edges · y or Enter copies"));
    } else if (paneChoices) {
      list.children(paneChoices.map((pane, index) => h_flex().id(pane.pane).h(24).flex_none()
        .items_center().gap(10).rounded(4).cursor_pointer().hover(style => style.bg(t.hover))
        .on_click(() => this.choosePane(pane))
        .child(div().w(24).text_color(t.accent).child(index < 10 ? String(index) : ""))
        .child(div().flex_1().truncate().child(pane.name || pane.title || "Pane"))));
      if (!paneChoices.length) list.child(div().text_color(t.muted).child("No panes in this tab"));
    } else {
      list.children(rows.map(binding => h_flex().id(binding.keys[0]).h(21).flex_none()
        .items_center().gap(10).rounded(4).cursor_pointer().hover(style => style.bg(t.hover))
        .on_click((_e, cx) => this.perform(binding, cx))
        .child(div().w(170).text_color(t.accent).child(binding.keys.map(keyLabel).join(" / ")))
        .child(div().flex_1().child(binding.label))
        .when(Boolean(binding.repeat), row => row.child(div().text_color(t.dim).child("repeat")))));
    }
    return v_flex().id("tmux-prefix").track_focus(this.handle)
      .on_key_down((event, cx) => {
        cx.stop_propagation();
        this.useKey(keyName(event), cx);
      })
      .p(14).gap(8).bg(t.popover).text_color(t.foreground).text_size(12)
      .child(h_flex().justify_between()
        .child(div().font_semibold().child(title))
        .child(div().text_color(t.muted).child("Esc cancel")))
      .child(list)
      .when(!paneChoices && !this.selectionTerminal, panel => panel.child(div().text_color(t.muted)
        .child("Ctrl+Q sends Ctrl+Q · 1–9 and 0 select tabs · ? or Space toggles all keys")));
  }
}

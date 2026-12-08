import { View, div, image, svg } from "gpui-kit";
import { Input, InputState, ScrollHandle, h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, focused, knownAgents, openOverlay, props, run, spaces, theme } from "herdr";

/** @typedef {import("gpui-kit").Context} Context */
/** @typedef {import("gpui-kit").KeyEvent} KeyEvent */
/** @typedef {{name: string, icon?: string | null, tint?: boolean, shortcut?: string | null, words?: string, run?: string[], command?: string, action?: string, width?: number, height?: number}} Choice */

const rowHeight = 31;
const visibleRows = 9;
const terminal = { name: "Terminal", icon: "icons/shell.svg", tint: true, shortcut: "t", words: "shell" };
const newSpace = { name: "New space", icon: "mods/workspace-chrome/plus.svg", tint: true, command: "space.new" };
const worktrees = [
  { name: "New worktree…", action: "new", width: 460, height: 280 },
  { name: "Open worktree…", action: "open", width: 560, height: 480 },
].map(choice => ({ ...choice, icon: "mods/workspace-chrome/branch.svg", tint: true }));

/** @param {Choice} choice @param {string} query */
function match(choice, query) {
  const name = choice.name.toLowerCase();
  if (name.startsWith(query)) return 0;
  if (name.includes(query) || choice.words?.includes(query) || choice.run?.[0]?.toLowerCase().includes(query)) return 1;

  const letters = query.replace(/\s/g, "");
  let matched = 0;
  for (const char of name) {
    if (char === letters[matched]) matched++;
    if (matched === letters.length) return 2;
  }
  return Infinity;
}

export default class Launcher extends View {
  /** @param {unknown} _props @param {Context} cx */
  init(_props, cx) {
    const target = focused();
    this.tab = props()?.tab === true;
    this.pane = target?.pane;
    this.folder = target?.cwd;
    this.space = spaces().find(space => space.active);
    this.actions = this.tab ? [newSpace, ...(this.space ? worktrees : [])] : [];
    /** @type {Choice[]} */
    this.agents = [];
    /** @type {number} */
    this.selected = 0;
    this.query = "";
    this.searching = false;
    this.focus = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.focus.focus();
    this.input = InputState.new({ placeholder: "Type to filter…" });
    this.input.on("focus", (_event, cx) => {
      this.searching = true;
      cx.notify();
    });
    this.input.on("change", (_event, cx) => {
      this.query = this.input.value().trim().toLowerCase();
      this.selected = 0;
      this.scroll.scroll_to_item(0);
      cx.notify();
    });
    this.input.on("submit", () => this.choose(this.matches()[this.selected]));

    if (checking() || (!this.tab && !this.pane)) return;

    this.message = "Checking for installed agents…";
    cx.spawn(async cx => {
      try {
        const agents = await knownAgents({ on: this.space?.machine });
        const selected = this.matches()[this.selected];
        this.agents = agents.filter(agent => agent.installed)
          .map((agent, i) => ({ ...agent, shortcut: i < 9 ? String(i + 1) : null }));
        this.selected = Math.max(0, this.matches().indexOf(selected));
        this.message = this.agents.length ? null : "No installed agents";
      } catch {
        this.message = "Could not check installed agents";
      }
      cx.notify();
    });
  }

  /** @returns {Choice[]} */
  matches() {
    const choices = [terminal, ...this.agents, ...this.actions];
    if (!this.query) return choices;
    return choices.map(choice => ({ choice, rank: match(choice, this.query) }))
      .filter(row => Number.isFinite(row.rank))
      .sort((a, b) => a.rank - b.rank)
      .map(row => row.choice);
  }

  /** @param {Choice | undefined} choice */
  choose(choice) {
    if (!choice) return;
    closeOverlay(props().overlay);
    if (choice.action) {
      openOverlay({
        mod: "worktree", kind: "dialog", width: choice.width, height: choice.height,
        props: { space: this.space?.id, folder: this.folder, action: choice.action },
      });
    } else if (choice.command) {
      run(choice.command);
    } else {
      const program = choice.run ? { argv: choice.run } : {};
      if (this.tab) run("tab.new", { space: this.space?.id, ...program });
      else run("pane.split", { pane: this.pane, direction: "right", ...program });
    }
  }

  /** @param {KeyEvent} e @param {Context} cx @param {Choice[]} choices */
  keyDown(e, cx, choices) {
    if (e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
    if (e.key === "escape") {
      cx.stop_propagation();
      closeOverlay(props().overlay);
    } else if ((e.key === "up" || e.key === "down") && choices.length) {
      cx.stop_propagation();
      this.selected = (this.selected + (e.key === "down" ? 1 : choices.length - 1)) % choices.length;
      this.scroll.scroll_to_item(this.selected);
      cx.notify();
    } else if (!this.searching) {
      const choice = e.key === "enter" ? choices[this.selected] : choices.find(choice => choice.shortcut === e.key.toLowerCase());
      if (choice) {
        cx.stop_propagation();
        this.choose(choice);
        return;
      }
      const text = e.key_char ?? (e.key.length === 1 ? e.key : "");
      if (!text) return;
      cx.stop_propagation();
      // Keep launch shortcuts on the menu until typing or clicking the input starts a search.
      this.searching = true;
      const initial = text === "/" ? "" : text;
      this.input.set_value(initial);
      this.query = initial.trim().toLowerCase();
      this.selected = 0;
      this.input.focus();
      cx.notify();
    }
  }

  render() {
    const t = /** @type {Record<string, `#${string}`>} */ (theme());
    const menu = v_flex().id("launcher").track_focus(this.focus)
      .w_full().min_h(0).p(8).gap(6).bg(t.popover).text_size(12.8);

    if (!this.tab && !this.pane && !checking()) {
      return menu.child(div().px(9).py(6).text_color(t.dim).child("Focus a pane to split"));
    }

    const choices = this.matches();
    const showShortcuts = !this.searching;
    const list = v_flex()
      .when(choices.length > visibleRows, el => el.h(visibleRows * rowHeight).overflow_y_scrollbar().mode("hover").track_scroll(this.scroll))
      .children(choices.map((choice, i) => h_flex().id(`launch-choice-${i}`).h(rowHeight)
        .px(9).gap(10).rounded(7).items_center().flex_none().cursor_pointer().text_color(t.foreground)
        .when(i === this.selected, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .on_click(() => this.choose(choice))
        .child(div().size(14).flex_none().text_color(t.muted)
          .child(choice.icon ? (choice.tint ? svg(choice.icon).size(14) : image(choice.icon).size(14)) : null))
        .child(div().flex_1().min_w(0).truncate().child(choice.name))
        .when(showShortcuts && Boolean(choice.shortcut), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(choice.shortcut?.toUpperCase() ?? "")))));

    return menu
      .on_key_down((e, cx) => this.keyDown(e, cx, choices))
      .child(div().px(4).text_size(12).font_semibold().text_color(t.foreground).child(this.tab ? "New tab" : "Split right"))
      .child(h_flex().h(34).flex_none().px(9).gap(8).items_center().rounded(6).border_1().border_color(t.input).bg(t.background)
        .child(svg("mods/workspace-chrome/search.svg").size(14).flex_none().text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_color(t.foreground))
        .when(showShortcuts, el => el.child(div().flex_none().text_size(11).text_color(t.dim).child("/"))))
      .child(list)
      .when(Boolean(this.message) || !choices.length, el => el.child(div().px(9).py(5).text_size(11).text_color(t.dim).child(this.message ?? "No matches")));
  }
}

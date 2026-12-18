import { View, div, image, svg } from "gpui-kit";
import { Button, Input, InputState, ScrollHandle, Textarea, TextareaState, h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, exec, knownAgents, openOverlay, panes, props, run, spaces, theme } from "herdr";

const fields = ["Space", "Worktree", "Agent"];
const fieldIcons = { Space: "folder", Worktree: "branch", Agent: "terminal" };
const shortcuts = { Space: "p", Worktree: "w", Agent: "a" };
const newWorktree = { path: null, name: "New worktree…" };
const rowHeight = 46;

const studio = /** @type {const} */ ({
  light: {
    panel: "#fdfdff", surface: "#f6f5fb", hover: "#eeebfa", border: "#e3e1ef",
    ink: "#23233a", muted: "#595973", accent: "#5a40cc", onAccent: "#ffffff",
    tiles: {
      Space: { bg: "#e5eaff", ink: "#35469b" },
      Worktree: { bg: "#e9e2ff", ink: "#523caf" },
      Agent: { bg: "#dbf0e6", ink: "#24634e" },
    },
  },
  dark: {
    panel: "#211e2c", surface: "#2a2638", hover: "#37304c", border: "#433a56",
    ink: "#f2edff", muted: "#c4b9d7", accent: "#c3afff", onAccent: "#241446",
    tiles: {
      Space: { bg: "#303e65", ink: "#becdff" },
      Worktree: { bg: "#45346a", ink: "#dac8ff" },
      Agent: { bg: "#29493f", ink: "#b4e4d0" },
    },
  },
});

function fieldTile(field, palette, size) {
  const tile = palette.tiles[field];
  return h_flex().size(size).flex_none().rounded(8).items_center().justify_center()
    .bg(tile.bg).text_color(tile.ink)
    .child(svg(`mods/workspace-chrome/${fieldIcons[field]}.svg`).size(16));
}

function keycap(keys, ink, border) {
  return div().flex_none().px(5).py(2).rounded(5).border_1().border_color(border)
    .text_color(ink).text_size(11).child(keys);
}

function spaceFolder(space, allPanes) {
  const tabs = new Set(space.tabs.map(tab => tab.id));
  return allPanes.find(pane => tabs.has(pane.tab) && pane.cwd)?.cwd || space.folder;
}

// Git's NUL-delimited format preserves the checkout path verbatim.
function parseWorktrees(stdout) {
  return stdout.split("\0\0").flatMap(record => {
    const [first, ...fields] = record.split("\0");
    if (!first.startsWith("worktree ") || fields.some(field => field === "bare" || field.startsWith("prunable"))) return [];
    const path = first.slice("worktree ".length);
    const branch = fields.find(field => field.startsWith("branch refs/heads/"))?.slice("branch refs/heads/".length);
    return [{ path, name: branch ?? "Detached HEAD", detail: path }];
  });
}

// Match the checkout of a space's first terminal, as Herdr's sidebar does.
function spaceForCheckout(folder, machine, checkouts, available) {
  const allPanes = panes();
  return available.find(space => {
    if (space.machine !== machine) return false;
    const cwd = spaceFolder(space, allPanes)?.replace(/\\/g, "/");
    const inside = path => cwd === path || cwd?.startsWith(path + "/");
    return inside(folder) && !checkouts.some(({ path }) => path?.length > folder.length && inside(path));
  });
}

export default class StartWork extends View {
  init(_props, cx) {
    // Herdr clears mod bindings when keys.json reloads. Bind on each dialog open.
    const composerContext = "StartWork || (StartWork > Input)";
    const pickerContext = "StartWorkPicker || (StartWorkPicker > Input)";
    cx.bind_keys([
      ...fields.map(field => ({
        keystroke: `alt-${shortcuts[field]}`,
        action: `start_work_pick_${shortcuts[field]}`,
        context: `${composerContext} || ${pickerContext}`,
      })),
      { keystroke: "cmd-enter", action: "start_work_submit", context: composerContext },
      { keystroke: "tab", action: "start_work_next_field", context: composerContext },
      { keystroke: "shift-tab", action: "start_work_previous_field", context: composerContext },
      { keystroke: "escape", action: "start_work_back", context: pickerContext },
      { keystroke: "up", action: "start_work_previous_choice", context: "StartWorkPicker > Input" },
      { keystroke: "down", action: "start_work_next_choice", context: "StartWorkPicker > Input" },
      { keystroke: "tab", action: "start_work_next_field", context: pickerContext },
      { keystroke: "shift-tab", action: "start_work_previous_field", context: pickerContext },
    ]);
    this.handle = cx.focus_handle();
    this.fieldFocus = fields.map(() => cx.focus_handle());
    this.submitFocus = cx.focus_handle();
    this.prompt = TextareaState.new({ placeholder: "What should the agent work on?" });
    this.branch = InputState.new({ placeholder: "feature/my-task" });
    this.search = InputState.new({ placeholder: "Type to filter…" });
    this.scroll = ScrollHandle.new();
    this.promptFocused = true;
    this.prompt.on("change", (_e, cx) => cx.notify());
    this.prompt.on("focus", (_e, cx) => { this.promptFocused = true; cx.notify(); });
    this.prompt.on("blur", (_e, cx) => { this.promptFocused = false; cx.notify(); });
    this.branch.on("focus", (_e, cx) => { this.branchFocused = true; cx.notify(); });
    this.branch.on("blur", (_e, cx) => { this.branchFocused = false; cx.notify(); });
    this.branch.on("change", (_e, cx) => {
      this.launchError = "";
      cx.notify();
    });
    this.search.on("change", (_e, cx) => {
      this.highlight = 0;
      this.scroll.scroll_to_item(0);
      cx.notify();
    });
    this.search.on("submit", (event, cx) => {
      if (!event.secondary) this.choose(this.matches()[this.highlight], cx);
    });
    this.handle.focus();
    this.prompt.focus();

    const available = spaces();
    const project = available.find(space => space.active) ?? available[0];
    if (project && !checking()) this.selectSpace(project, cx);
  }

  selectSpace(project, cx) {
    this.project = project;
    this.repoFolder = null;
    this.checkouts = [];
    this.checkout = undefined;
    this.agents = [];
    this.checkoutStatus = "Reading worktrees…";
    this.agentStatus = "Checking agents…";
    this.checkoutError = "";
    this.agentError = "";
    const folder = spaceFolder(project, panes());
    const on = project.machine;

    cx.spawn(async cx => {
      try {
        const git = args => exec("git", args, { cwd: folder || undefined, on });
        const top = await git(["rev-parse", "--show-toplevel"]);
        if (this.project !== project) return;
        if (top.code !== 0) {
          if (!top.stderr?.includes("not a git repository")) throw new Error(top.stderr?.trim() || "Could not read the repository.");
          this.checkout = { path: folder, name: "Current folder" };
          this.checkouts = [this.checkout];
        } else {
          const list = await git(["worktree", "list", "--porcelain", "-z"]);
          if (this.project !== project) return;
          if (list.code !== 0) throw new Error(list.stderr?.trim() || "Could not list worktrees.");
          const checkouts = parseWorktrees(list.stdout);
          this.repoFolder = top.stdout.replace(/\r?\n$/, "");
          this.checkout = checkouts.find(checkout => checkout.path === this.repoFolder) ?? checkouts[0];
          this.checkouts = [...checkouts, newWorktree];
        }
        this.checkoutStatus = this.checkout ? "" : "Choose a worktree";
      } catch (error) {
        if (this.project !== project) return;
        this.checkoutStatus = "Worktrees unavailable";
        this.checkoutError = error.message ?? String(error);
      }
      cx.notify();
    });

    cx.spawn(async cx => {
      try {
        const agents = await knownAgents({ on });
        if (this.project !== project) return;
        this.agents = agents.filter(agent => agent.installed);
        this.agentStatus = this.agents.length ? "" : "No installed agents";
      } catch (error) {
        if (this.project !== project) return;
        this.agentStatus = "Agents unavailable";
        this.agentError = error.message ?? String(error);
      }
      cx.notify();
    });
  }

  get agent() {
    const agents = this.agents ?? [];
    return agents.find(agent => agent.key === this.selectedAgentKey)
      ?? agents.find(agent => agent.key === "codex")
      ?? agents[0];
  }

  options(field) {
    if (field === "Space") {
      const allPanes = panes();
      return spaces().map(space => ({
        ...space,
        detail: [space.branch, space.machine, spaceFolder(space, allPanes)].filter(Boolean).join(" · "),
      }));
    }
    if (field === "Worktree") return this.checkouts ?? [];
    return this.agents ?? [];
  }

  matches() {
    const query = this.search.value().trim().toLowerCase();
    return this.options(this.picker).filter(option => `${option.name} ${option.detail ?? ""}`.toLowerCase().includes(query));
  }

  isSelected(field, option) {
    if (field === "Space") return option.id === this.project?.id;
    if (field === "Worktree") return option === this.checkout;
    return option.key === this.agent?.key;
  }

  currentFocus() {
    const field = this.fieldFocus.find(handle => handle.is_focused());
    if (field) return field;
    if (this.branchFocused) return this.branch;
    if (this.submitFocus.is_focused()) return this.submitFocus;
    return this.prompt;
  }

  openPicker(field, cx, source) {
    const options = this.options(field);
    if (!options.length || this.picker === field) return;
    if (!this.picker) this.pickerReturn = source ?? this.currentFocus();
    this.picker = field;
    this.search.set_value("");
    this.highlight = Math.max(0, options.findIndex(option => this.isSelected(field, option)));
    this.scroll.scroll_to_item(this.highlight);
    this.search.focus();
    cx.notify();
  }

  closePicker(cx, target = this.pickerReturn) {
    this.picker = null;
    this.pickerReturn = null;
    const index = this.fieldFocus.indexOf(target);
    if ((target === this.branch && this.checkout !== newWorktree)
      || (target === this.submitFocus && (!this.ready || this.starting))
      || (index >= 0 && !this.options(fields[index]).length)) target = this.prompt;
    target?.focus();
    cx.notify();
  }

  choose(option, cx) {
    if (!option) return;
    const field = this.picker;
    this.launchError = "";
    if (field === "Space" && option.id !== this.project?.id) {
      this.selectSpace(option, cx);
    } else if (field === "Worktree") {
      this.checkout = option;
    } else if (field === "Agent") {
      this.selectedAgentKey = option.key;
    }
    this.closePicker(cx, option === newWorktree ? this.branch : this.pickerReturn);
  }

  moveFocus(offset, cx) {
    const current = this.picker ? this.fieldFocus[fields.indexOf(this.picker)] : this.currentFocus();
    const order = [this.prompt, ...this.fieldFocus.filter((_, index) => this.options(fields[index]).length)];
    if (this.checkout === newWorktree) order.push(this.branch);
    if (this.ready && !this.starting) order.push(this.submitFocus);
    const index = order.indexOf(current);
    const target = index < 0 ? this.prompt : order[(index + offset + order.length) % order.length];
    if (this.picker) this.closePicker(cx, target);
    else target.focus();
  }

  get ready() {
    return Boolean(this.checkout && this.agent && this.prompt.value().trim()
      && (this.checkout !== newWorktree || this.branch.value().trim()));
  }

  start(cx) {
    if (!this.ready || this.starting) return;
    const project = spaces().find(space => space.id === this.project.id);
    if (!project) {
      this.launchError = "That space has closed. Choose another space.";
      cx.notify();
      return;
    }
    const task = this.prompt.value().trim();
    const argv = task.startsWith("-") ? [...this.agent.run, "--"] : this.agent.run;
    const close = () => closeOverlay(props().overlay);
    if (this.checkout === newWorktree) {
      const branch = this.branch.value().trim();
      if (branch.startsWith("-") || branch === "HEAD" || branch.startsWith("@{")) {
        this.launchError = "Enter a valid Git branch name.";
        cx.notify();
        return;
      }
      this.starting = true;
      // The native worktree dialog takes argv but has no separate task prop.
      openOverlay({
        mod: "worktree", kind: "dialog", width: 460, height: 280,
        props: { space: project.id, folder: this.repoFolder, action: "new", branch, argv: [...argv, task] },
      });
      close();
      return;
    }

    this.starting = true;
    const folder = this.checkout.path || undefined;
    if (!this.repoFolder || folder === this.repoFolder) {
      close();
      run("tab.new", { space: project.id, folder, argv, task });
      return;
    }

    this.launchError = "";
    cx.notify();
    const repoFolder = this.repoFolder;
    cx.spawn(async cx => {
      let target;
      try {
        // A stale worktree registration can be listed by Git even when its
        // .git file is broken. Herdr could not nest that checkout in the sidebar.
        const git = (cwd, option) => exec("git", ["rev-parse", "--path-format=absolute", option], { cwd, on: project.machine });
        const [top, common, parent] = await Promise.all([
          git(folder, "--show-toplevel"),
          git(folder, "--git-common-dir"),
          git(repoFolder, "--git-common-dir"),
        ]);
        const available = spaces();
        if (!available.some(space => space.id === project.id)) throw new Error("That space has closed. Choose another space.");
        if (this.project.id !== project.id || this.checkout?.path !== folder) {
          this.starting = false;
          cx.notify();
          return;
        }
        if (top.code !== 0 || common.code !== 0 || parent.code !== 0) {
          throw new Error("Git could not open this worktree. Its checkout or Git link may be missing.");
        }
        if (top.stdout.replace(/\r?\n$/, "") !== folder || common.stdout !== parent.stdout) {
          throw new Error("This checkout no longer belongs to the selected repository.");
        }
        target = spaceForCheckout(folder, project.machine, this.checkouts, available);
      } catch (error) {
        this.launchError = error.message ?? String(error);
        this.starting = false;
        cx.notify();
        return;
      }
      close();
      if (target) run("tab.new", { space: target.id, folder, argv, task });
      else run("space.new", { folder, machine: project.machine ?? "", argv, task });
    });
  }

  moveHighlight(offset, cx) {
    const count = this.matches().length;
    if (!count) return;
    this.highlight = (this.highlight + offset + count) % count;
    this.scroll.scroll_to_item(this.highlight);
    cx.notify();
  }

  renderPicker(palette) {
    const field = this.picker;
    const options = this.matches();
    return v_flex().id("start-work-picker").flex_1().min_h(0).gap(10)
      .child(h_flex().justify_between().items_center()
        .child(h_flex().items_center().gap(10)
          .child(fieldTile(field, palette, 34))
          .child(div().text_size(23).font_semibold().child(`Choose ${field === "Agent" ? "an" : "a"} ${field.toLowerCase()}`)))
        .child(Button.new("start-work-back").h(32).px(8).rounded(7)
          .bg(palette.surface).text_color(palette.ink).hover(s => s.bg(palette.hover))
          .accessibility_label("Back to Start Work (Escape)").on_click((_e, cx) => this.closePicker(cx))
          .child(h_flex().gap(6).items_center().child("Back").child(keycap("Esc", palette.muted, palette.border)))))
      .child(Input.new(this.search).accessibility_label(`Filter ${field.toLowerCase()} choices`)
        .h(38).px(11).rounded(8).border_1().border_color(palette.accent).bg(palette.surface).text_color(palette.ink))
      .child(v_flex().id("start-work-options").role("list_box").accessibility_label(`${field} choices`)
        .flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
        .children(options.map((option, index) => {
          const selected = this.isSelected(field, option);
          return h_flex().id(`start-work-option-${index}`).role("list_box_option").aria_selected(selected)
            .h(rowHeight).flex_none().items_center().gap(10).px(8).rounded(8).cursor_pointer()
            .when(index === this.highlight, el => el.bg(palette.hover).aria_active_descendant())
            .hover(s => s.bg(palette.hover)).on_click((_e, cx) => this.choose(option, cx))
            .child(fieldTile(field, palette, 29))
            .child(v_flex().flex_1().min_w(0)
              .child(div().truncate().font_semibold().child(option.name))
              .when(Boolean(option.detail), el => el.child(div().truncate().text_size(11).text_color(palette.muted).child(option.detail))))
            .when(selected, el => el.child(div().flex_none().text_color(palette.accent).child("✓")));
        }))
        .when(!options.length, el => el.child(div().px(8).py(6).text_color(palette.muted).child("No matches"))))
      .child(h_flex().flex_none().gap(7).items_center().text_size(11).text_color(palette.muted)
        .child(keycap("↑↓", palette.muted, palette.border)).child("Navigate")
        .child(keycap("↵", palette.muted, palette.border)).child("Select"));
  }

  renderSelectors(palette) {
    const values = [
      this.project.name,
      this.checkoutStatus || this.checkout?.name,
      this.agentStatus || this.agent?.name,
    ];
    return h_flex().flex_none().min_w(0).gap(8)
      .children(fields.map((field, index) => {
        const value = values[index] ?? "";
        const key = shortcuts[field].toUpperCase();
        const label = `${field}: ${value} (⌥${key})`;
        return Button.new(`start-work-field-${index}`).track_focus(this.fieldFocus[index]).tab_index(index + 1)
          .accessibility_label(label).tooltip(label).disabled(!this.options(field).length)
          .flex_1().min_w(0).h(54).px(8).rounded(10).border_1().border_color(palette.border)
          .bg(palette.surface).text_color(palette.ink).hover(s => s.bg(palette.hover))
          .focus(s => s.border_color(palette.accent).bg(palette.hover))
          .on_click((_e, cx) => this.openPicker(field, cx, this.fieldFocus[index]))
          .child(h_flex().w_full().min_w(0).gap(7).items_center()
            .child(fieldTile(field, palette, 31))
            .child(v_flex().flex_1().min_w(0)
              .child(div().text_size(11).font_semibold().text_color(palette.muted).child(field))
              .child(div().min_w(0).truncate().font_semibold().child(value)))
            .child(keycap(`⌥${key}`, palette.muted, palette.border))
            .child(svg("mods/workspace-chrome/chevron-down.svg").size(9).flex_none().text_color(palette.muted)));
      }));
  }

  renderFooter(palette, error, errorColor) {
    const ready = this.ready && !this.starting;
    let detail = "";
    if (this.starting) detail = "Starting work…";
    else if (this.checkout === newWorktree) detail = "Create a new worktree";
    else if (this.checkout && this.repoFolder) detail = this.checkout.path === this.repoFolder ? "Primary checkout" : "Linked worktree";
    const ink = ready ? palette.onAccent : palette.muted;
    return h_flex().flex_none().gap(10).items_center()
      .child(h_flex().flex_1().min_w(0).gap(7).items_center()
        .when(Boolean(error || detail), el => el.child(div().size(6).flex_none().rounded_full().bg(error ? errorColor : palette.accent)))
        .child(div().min_w(0).truncate().text_size(12).text_color(error ? errorColor : palette.muted)
          .when(Boolean(error), el => el.tooltip(error)).child(error || detail)))
      .child(Button.new("start-work-submit").track_focus(this.submitFocus).tab_index(fields.length + 2)
        .h(38).px(11).flex_none().rounded(9).border_1().border_color(ready ? palette.accent : palette.border)
        .accessibility_label("Start work").tooltip("Start work (⌘↵)").disabled(!ready)
        .bg(ready ? palette.accent : palette.hover).text_color(ink).focus(s => s.border_color(palette.ink))
        .hover(s => s.opacity(0.88)).on_click((_e, cx) => this.start(cx))
        .child(h_flex().gap(8).items_center()
          .child(div().font_semibold().child("Start work"))
          .child(keycap("⌘↵", ink, ink))));
  }

  render(cx) {
    const t = theme();
    const palette = cx.theme().is_dark ? studio.dark : studio.light;
    const panel = v_flex().id("start-work").track_focus(this.handle)
      .key_context(this.picker ? "StartWorkPicker" : "StartWork")
      .w_full().h_full().p(20).gap(12).bg(palette.panel).text_color(palette.ink).text_size(13)
      .on_action("start_work_next_field", (_e, cx) => this.moveFocus(1, cx))
      .on_action("start_work_previous_field", (_e, cx) => this.moveFocus(-1, cx));
    for (const field of fields) {
      panel.on_action(`start_work_pick_${shortcuts[field]}`, (_e, cx) => this.openPicker(field, cx));
    }
    if (this.picker) {
      return panel.on_action("start_work_back", (_e, cx) => this.closePicker(cx))
        .on_action("start_work_previous_choice", (_e, cx) => this.moveHighlight(-1, cx))
        .on_action("start_work_next_choice", (_e, cx) => this.moveHighlight(1, cx))
        .child(this.renderPicker(palette));
    }
    panel.on_action("start_work_submit", (_e, cx) => this.start(cx))
      .child(h_flex().h(68).flex_none().items_center().justify_between()
        .child(div().text_size(34).font_bold().child("Start work"))
        .child(image("mods/start-work/studio.png").w(144).h(75).flex_none()));
    if (!this.project) return panel.child(div().text_color(palette.muted).child("Open a Herdr space to start work."));

    const error = this.launchError || this.checkoutError || this.agentError;
    return panel
      .child(Textarea.new(this.prompt).tab_index(0).accessibility_label("Prompt")
        .flex_1().min_h(55).px(12).py(10).rounded(10).border_1()
        .border_color(this.promptFocused ? palette.accent : palette.border)
        .bg(palette.surface).text_color(palette.ink).text_size(15))
      .child(this.renderSelectors(palette))
      .when(this.checkout === newWorktree, el => el.child(h_flex().flex_none().gap(10).items_center()
        .child(div().text_size(12).font_semibold().text_color(palette.muted).child("Branch name"))
        .child(Input.new(this.branch).tab_index(fields.length + 1).accessibility_label("Branch name")
          .flex_1().min_w(0).h(33).px(9).rounded(8).border_1()
          .border_color(this.branchFocused ? palette.accent : palette.border)
          .bg(palette.surface).text_color(palette.ink))))
      .child(this.renderFooter(palette, error, t.ansi1));
  }
}

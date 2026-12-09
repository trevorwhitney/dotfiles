import { View, div, svg } from "gpui-kit";
import { Button, Input, InputState, ScrollHandle, Textarea, TextareaState, h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, exec, knownAgents, openOverlay, panes, props, run, spaces, theme } from "herdr";

const fields = ["Space", "Checkout", "Agent"];
const fieldIcons = { Space: "folder", Checkout: "branch", Agent: "terminal" };
const newWorktree = { path: null, name: "New worktree…" };
const rowHeight = 40;
let keysBound = false;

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
    if (!keysBound) {
      // Input has its own Enter, arrow and Tab bindings. Scope ours to this dialog.
      cx.bind_keys([
        { keystroke: "cmd-enter", action: "start_work_submit", context: "StartWork || (StartWork > Input)" },
        { keystroke: "tab", action: "start_work_next_field", context: "StartWork > Input" },
        { keystroke: "shift-tab", action: "start_work_previous_field", context: "StartWork > Input" },
        { keystroke: "escape", action: "start_work_back", context: "StartWorkPicker || (StartWorkPicker > Input)" },
        { keystroke: "up", action: "start_work_previous_choice", context: "StartWorkPicker > Input" },
        { keystroke: "down", action: "start_work_next_choice", context: "StartWorkPicker > Input" },
      ]);
      keysBound = true;
    }
    this.handle = cx.focus_handle();
    this.fieldFocus = fields.map(() => cx.focus_handle());
    this.prompt = TextareaState.new({ placeholder: "What should the agent work on?" });
    this.branch = InputState.new({ placeholder: "feature/my-task" });
    this.search = InputState.new({ placeholder: "Type to filter…" });
    this.scroll = ScrollHandle.new();
    this.prompt.on("change", (_e, cx) => cx.notify());
    this.branch.on("change", (_e, cx) => {
      this.launchError = "";
      cx.notify();
    });
    this.search.on("change", (_e, cx) => {
      this.highlight = 0;
      this.scroll.scroll_to_item(0);
      cx.notify();
    });
    this.search.on("submit", (_e, cx) => this.choose(this.matches()[this.highlight], cx));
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
        this.checkoutStatus = this.checkout ? "" : "Choose a checkout";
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
        this.agentKey = this.agents.find(agent => agent.key === this.agentKey)?.key ?? this.agents[0]?.key;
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
    return this.agents?.find(agent => agent.key === this.agentKey);
  }

  options(field) {
    if (field === "Space") {
      const allPanes = panes();
      return spaces().map(space => ({
        ...space,
        detail: [space.branch, space.machine, spaceFolder(space, allPanes)].filter(Boolean).join(" · "),
      }));
    }
    if (field === "Checkout") return this.checkouts ?? [];
    return this.agents ?? [];
  }

  matches() {
    const query = this.search.value().trim().toLowerCase();
    return this.options(this.picker).filter(option => `${option.name} ${option.detail ?? ""}`.toLowerCase().includes(query));
  }

  openPicker(field, cx) {
    this.picker = field;
    this.search.set_value("");
    this.highlight = 0;
    this.scroll.scroll_to_item(0);
    this.search.focus();
    cx.notify();
  }

  closePicker(cx) {
    const index = fields.indexOf(this.picker);
    this.picker = null;
    this.fieldFocus[index].focus();
    cx.notify();
  }

  choose(option, cx) {
    if (!option) return;
    const field = this.picker;
    this.launchError = "";
    this.closePicker(cx);
    if (field === "Space" && option.id !== this.project?.id) {
      this.selectSpace(option, cx);
    } else if (field === "Checkout") {
      this.checkout = option;
      if (option === newWorktree) this.branch.focus();
    } else if (field === "Agent") {
      this.agentKey = option.key;
    }
    cx.notify();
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

  renderPicker(t) {
    const options = this.matches();
    return v_flex().id("start-work-picker").track_focus(this.handle).key_context("StartWorkPicker")
      .on_action("start_work_back", (_e, cx) => this.closePicker(cx))
      .on_action("start_work_previous_choice", (_e, cx) => this.moveHighlight(-1, cx))
      .on_action("start_work_next_choice", (_e, cx) => this.moveHighlight(1, cx))
      .flex_1().min_h(0).gap(8)
      .child(Input.new(this.search).h(34).px(10).rounded(6).border_1().border_color(t.input).bg(t.background))
      .child(v_flex().id("start-work-options").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
        .children(options.map((option, index) => v_flex().id(`start-work-option-${index}`).h(rowHeight).flex_none()
          .justify_center().px(9).rounded(6).cursor_pointer()
          .when(index === this.highlight, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.choose(option, cx))
          .child(div().truncate().child(option.name))
          .when(Boolean(option.detail), el => el.child(div().truncate().text_size(11).text_color(t.dim).child(option.detail)))))
        .when(!options.length, el => el.child(div().px(9).py(6).text_color(t.dim).child("No matches"))));
  }

  renderFooter(t) {
    const values = [
      this.project.name,
      this.checkoutStatus || this.checkout?.name,
      this.agentStatus || this.agent?.name,
    ];
    const ready = this.ready && !this.starting;
    const selectors = h_flex().flex_1().min_w(0).gap(5).items_center()
      .children(fields.map((field, index) => {
        const value = values[index] ?? "";
        const label = `${field}: ${value}`;
        return Button.new(`start-work-field-${index}`).track_focus(this.fieldFocus[index]).tab_index(index + 2)
          .accessibility_label(label).tooltip(label).disabled(!this.options(field).length)
          .flex_initial().min_w(0).max_w(150).h(32).px(8).rounded(7).bg(t.surface)
          .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.openPicker(field, cx))
          .child(h_flex().min_w(0).gap(5).items_center()
            .child(svg(`mods/workspace-chrome/${fieldIcons[field]}.svg`).size(14).flex_none().text_color(t.muted))
            .child(div().min_w(0).truncate().child(value))
            .child(svg("mods/workspace-chrome/chevron-down.svg").size(11).flex_none().text_color(t.muted)));
      }));

    return h_flex().gap(10).items_center()
      .child(selectors)
      .child(div().flex_none().px(6).py(3).rounded(5).border_1().border_color(t.border)
        .text_size(11).text_color(t.muted).child("⌘↵"))
      .child(Button.new("start-work-submit").tab_index(5).size(34).flex_none().rounded_full()
        .accessibility_label("Start work").tooltip("Start work (⌘↵)")
        .bg(t.solid).text_color(t.solid_foreground).disabled(!ready).opacity(ready ? 1 : 0.5)
        .hover(s => s.opacity(0.85)).on_click((_e, cx) => this.start(cx))
        .child(div().text_size(21).child("↑")));
  }

  render() {
    const t = theme();
    const panel = v_flex().id("start-work")
      .w_full().h_full().p(14).gap(8).bg(t.popover).text_color(t.foreground).text_size(13);
    if (this.picker) {
      return panel.child(div().text_size(15).font_semibold().child(`Choose ${this.picker.toLowerCase()}`))
        .child(this.renderPicker(t));
    }
    panel.track_focus(this.handle).key_context("StartWork")
      .on_action("start_work_submit", (_e, cx) => this.start(cx))
      .on_action("start_work_next_field", () => window.focus_next())
      .on_action("start_work_previous_field", () => window.focus_prev());
    if (!this.project) return panel.child(div().text_color(t.muted).child("Open a Herdr space to start work."));

    const error = this.launchError || this.checkoutError || this.agentError;
    return panel
      .child(Textarea.new(this.prompt).tab_index(0).accessibility_label("Prompt")
        .flex_1().min_h(52).px(4).py(6).text_size(14))
      .when(this.checkout === newWorktree, el => el.child(v_flex().gap(4)
        .child(div().text_size(11).text_color(t.muted).child("Branch name"))
        .child(Input.new(this.branch).tab_index(1).accessibility_label("Branch name")
          .h(32).px(9).rounded(6).border_1().border_color(t.input).bg(t.background))))
      .when(Boolean(error), el => el.child(div().text_size(11).text_color(t.ansi1).child(error)))
      .child(div().h(1).flex_none().bg(t.border))
      .child(this.renderFooter(t));
  }
}

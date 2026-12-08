import { View, div, image } from "gpui-kit";
import { Button, v_flex, h_flex, InputState, Input, ScrollHandle, Scrollbar, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, props, notify, run, shared, setShared, checking, closeOverlay, nextCommand } from "herdr";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();
const previews = globalThis[Symbol.for("herdr.changes-zed.previews")] ??= new Map();
const openingTabs = new Map();
const previewMod = "changes-zed";
const previewRevision = "changes-zed.preview-revision";
const notifyPreview = () => setShared(previewRevision, (shared(previewRevision) ?? 0) + 1);

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const allPanes = f?.pane ? panes() : [];
  const pane = allPanes.find(p => p.pane === f?.pane);
  if (pane?.mod === previewMod && space) {
    const source = previews.get(space.id);
    const cwd = source?.cwd ?? allPanes.find(p => p.cwd && space.tabs.some(tab => tab.id === p.tab))?.cwd ?? space.folder;
    return { space: space.id, cwd, on: source ? source.on : space.machine };
  }
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { space: space?.id, cwd: pane?.cwd || f?.cwd || space?.folder, on };
}
const locationKey = ({ space, cwd, on }) => JSON.stringify([space, cwd, on]);
const key = () => locationKey(location());
// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie):
// the folder watch would see it, and every refresh would start the next one.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

// Keep room for spacing marks and give wide glyphs at least two columns.
function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}

// The diff was laid out for 11px text: 20px rows, 7px characters.
const rowHeight = size => Math.ceil(size * 1.8), charWidth = size => size * 0.64;

// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

// Numbers each diff line once, so a frame only draws the rows on screen.
function diffRows(lines) {
  let old = 0, next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; return { kind: "@", text: line }; }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: untab(line.slice(1)) || " " };
    if (kind === "+") return { kind, number: next++, text: untab(line.slice(1)) || " " };
    if (kind === " ") { old++; return { kind, number: next++, text: untab(line.slice(1)) || " " }; }
    return { kind: "", text: line };
  });
}

export default class Changes extends View {
  init(_props, cx) {
    const { diffSpace, overlay } = props() ?? {};
    this.overlay = overlay;
    if (overlay) {
      if (!checking()) this.openInZed(cx, location());
      return;
    }
    this.diffSpace = diffSpace;
    if (this.diffSpace) {
      openingTabs.delete(this.diffSpace);
      return;
    }
    this.files = []; this.message = ""; this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    cx.spawn(async cx => {
      for (;;) {
        if (await nextCommand() !== "focus") continue;
        this.handle.focus();
        const preview = previews.get(this.context?.space);
        const index = this.files.findIndex(f => f.path === (this.cursor ?? preview?.path));
        this.selectRow(Math.max(0, index));
        cx.notify();
      }
    });
    this.input = InputState.new({ placeholder: "Commit message" });
    this.input.on("change", (_e, cx) => {
      const hadMessage = Boolean(this.message.trim());
      this.message = this.input.value();
      if (hadMessage !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading || this.busy) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  // One visit to a folder: results from an earlier visit to the same folder are stale too.
  current(context) {
    return this.context === context && key() === context.key;
  }

  refresh(cx, force = false) {
    const place = location(), { cwd, on } = place, next = locationKey(place);
    const visiting = next !== this.context?.key;
    if (visiting) {
      this.context?.watch?.pending?.cancel();
      this.context = { ...place, key: next, dirtyAt: 0 }; this.root = null; this.files = [];
      this.message = ""; this.input.set_value(""); this.error = null; this.note = null; this.limited = false;
      this.loading = false;
    }
    // A load left behind in another folder (a slow git, a read that never ends) must not hold this one.
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading || this.busy) return;
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: force || visiting || context.catchUp,
      allowInactive: force || visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
        if (!this.current(context)) return;
        if (top.code !== 0) { this.root = null; this.files = []; this.error = "Not a git repository"; return; }
        const root = top.stdout.trim(), git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
        this.watch(root, context, cx);
        const scan = await repoStatus(root, on, request, cx, () => this.context === context);
        if (!scan || !this.current(context)) return;
        const { status, started, pollAt, watchAt } = scan;
        context.lastStatus = started;
        context.pollAt = pollAt;
        context.watchAt = watchAt;
        // A failed scan still answers the edit that asked for it: retrying at once would spin.
        if (context.dirtyAt <= started) context.dirtyAt = 0;
        if (scan.error) throw scan.error;
        if (status.code !== 0) throw new Error(status.stderr);
        if (request.urgent && request.after > started) context.catchUp = true;
        const entries = status.stdout.split("\0").filter(Boolean), shown = entries.slice(0, 1000);
        const tracked = shown.some(entry => !entry.startsWith("??"));
        const hasHead = tracked && (await git(["rev-parse", "--verify", "HEAD"])).code === 0;
        const stats = {};
        const results = !tracked ? [] : hasHead ? [await git(["diff", "HEAD", "--numstat", "-z", "--no-renames"])] : [await git(["diff", "--cached", "--numstat", "-z", "--no-renames"]), await git(["diff", "--numstat", "-z", "--no-renames"])];
        for (const result of results) {
          if (result.code !== 0) throw new Error(result.stderr);
          for (const entry of result.stdout.split("\0")) {
            const [a, d, ...parts] = entry.split("\t");
            if (!parts.length) continue;
            const path = parts.join("\t"), old = stats[path] ?? { add: 0, del: 0 };
            stats[path] = { add: old.add + (Number(a) || 0), del: old.del + (Number(d) || 0), binary: a === "-" };
          }
        }
        const files = [];
        for (const entry of shown) {
          const xy = entry.slice(0, 2), path = entry.slice(3), fresh = xy === "??";
          const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
          const s = conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
          const stat = stats[path] ?? { add: 0, del: 0 };
          files.push({ path, status: s, fresh, ...stat });
        }
        if (!this.current(context)) return;
        this.root = root; this.on = on; this.hasHead = hasHead; this.files = files; this.limited = entries.length > 1000; this.error = null;
        const preview = previews.get(context.space);
        if (preview?.root === root) await this.loadPreview(preview, context);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  async readDiff(file, { root, on }) {
    const { path } = file;
    let lines;
    if (file.fresh || (!this.hasHead && file.status === "A")) {
      const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
      if (text === null) lines = ["Cannot preview this file (binary, too large, or unreadable)"];
      else if (text.includes("\0")) lines = ["Binary file · no text diff"];
      else {
        file.add = countLines(text);
        lines = [`@@ -0,0 +1,${file.add} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500).map(l => `+${l}`)];
      }
    } else {
      const r = await exec("git", [...READ, "--literal-pathspecs", "diff", ...(this.hasHead ? ["HEAD"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", path], { cwd: root, on });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
      lines = first < 0 ? [file.binary ? "Binary file changed" : "No text diff available"] : all.slice(first);
    }
    return lines.slice(0, 1500).map(line => line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line);
  }

  async loadPreview(preview, context) {
    const request = {};
    preview.request = request;
    const file = this.files.find(f => f.path === preview.path);
    let lines;
    try {
      lines = file ? await this.readDiff(file, preview) : ["This file has no uncommitted changes."];
    } catch {
      lines = ["Cannot preview this diff (too large or unreadable)"];
    }
    if (!this.current(context) || previews.get(context.space) !== preview || preview.request !== request) return;
    if (preview.lines?.length === lines.length && lines.every((line, i) => line === preview.lines[i])) return;
    preview.lines = lines;
    preview.rows = diffRows(lines);
    preview.longest = Math.max(0, ...preview.rows.map(row => displayColumns(row.text)));
    preview.gutterChars = Math.max(4, String(Math.max(0, ...preview.rows.map(row => row.number ?? 0))).length);
    notifyPreview();
  }

  pick(path, cx) {
    const context = this.context;
    const space = spaces().find(s => s.id === context?.space);
    if (!space || !this.root || !this.current(context) || !this.files.some(f => f.path === path)) return;
    const previous = previews.get(space.id);
    const preview = previous?.root === this.root && previous.on === this.on && previous.path === path ? previous
      : { root: this.root, cwd: context.cwd, on: this.on, path };
    preview.cwd = context.cwd;
    previews.set(space.id, preview);
    notifyPreview();
    cx.spawn(async cx => {
      await this.loadPreview(preview, context);
      cx.notify();
    });
    const tab = this.findDiffTab(space);
    if (tab) {
      if (!tab.active) run("tab.select", { id: tab.id });
    } else if (!openingTabs.has(space.id)) {
      const pending = {};
      openingTabs.set(space.id, pending);
      cx.timer.after(1000, () => {
        if (openingTabs.get(space.id) === pending) openingTabs.delete(space.id);
      });
      run("tab.new", { name: "Changes", space: space.id, mod: previewMod, props: { diffSpace: space.id } });
    }
    cx.notify();
  }

  findDiffTab(space) {
    const diffPanes = panes().filter(p => p.mod === previewMod);
    return space.tabs.find(tab => diffPanes.some(p => p.tab === tab.id));
  }

  selectRow(index) {
    const file = this.files[index];
    if (!file) return;
    this.cursor = file.path;
    this.scroll.scroll_to_item(index);
  }

  navigate(event, cx) {
    const key = event.keystroke;
    if (key === "escape" && this.typing) {
      this.typing = false;
      this.handle.focus();
    } else if (!this.handle.is_focused()) {
      return;
    } else if (key === "h") {
      run("pane.go", { direction: "left" });
    } else if (key === "j" || key === "k") {
      const index = this.files.findIndex(f => f.path === this.cursor);
      this.selectRow(index < 0 ? 0 : Math.max(0, Math.min(this.files.length - 1, index + (key === "j" ? 1 : -1))));
    } else if (key === "l" || key === "enter") {
      const path = this.files.find(f => f.path === this.cursor)?.path ?? this.files[0]?.path;
      if (path) this.pick(path, cx);
    } else {
      return;
    }
    cx.stop_propagation();
    cx.notify();
  }

  commit(cx) {
    if (!this.message.trim() || !this.root || this.busy || this.loading || this.context?.key !== key()) return;
    const root = this.root, on = this.on, context = this.context, message = this.message.trim();
    this.busy = true; this.note = null;
    cx.spawn(async (cx) => {
      try {
        for (const args of [["add", "-A"], ["commit", "-m", message]]) {
          const r = await exec("git", args, { cwd: root, on });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        }
        if (this.current(context)) { this.message = ""; this.input.set_value(""); }
      } catch (e) { if (this.current(context)) this.note = `Commit failed: ${e}`; }
      finally { this.busy = false; this.refresh(cx, true); cx.notify(); }
    });
    cx.notify();
  }

  diffRow({ kind, number, text }, t, size, gutter) {
    const height = rowHeight(size);
    if (kind === "@") return div().w_full().px(12).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    return h_flex().w_full().h(height).flex_none().gap(10).when(kind === "+", (e) => e.bg(t.ansi2 + "18")).when(kind === "-", (e) => e.bg(t.ansi1 + "18"))
      .child(div().w(gutter).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(div().flex_1().min_w(0).truncate().child(text));
  }

  renderDiff() {
    const preview = previews.get(this.diffSpace), t = theme();
    const panel = v_flex().size_full().min_h(0).min_w(0).overflow_hidden().text_color(t.foreground);
    if (!preview) return panel.child(div().p(16).text_color(t.dim).child("Select a file in Changes"));
    const content = panel.child(div().id("diff-path").h(36).px(16).flex_none().flex().items_center().border_b(1).border_color(t.border)
      .text_size(13).tooltip(preview.path).child(div().min_w(0).truncate().child(preview.path)));
    if (!preview.rows) return content.child(div().p(16).text_color(t.dim).child("Loading diff…"));
    const size = settings().font_size, gutter = Math.ceil(preview.gutterChars * charWidth(size)) + 2;
    const listId = `changes-diff-${preview.path}`;
    return content.child(div().flex_1().min_h(0).min_w(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
      .child(div().id(`${listId}-horizontal`).size_full().overflow_x_scrollbar()
        .child(div().w_full().min_w(Math.max(300, preview.longest * charWidth(size) + gutter + 24)).h_full()
          .child(v_virtual_list(listId, preview.rows.length, rowHeight(size), i => String(i),
            range => preview.rows.slice(range.start, range.end).map(row => this.diffRow(row, t, size, gutter))).size_full())))
      .child(Scrollbar.vertical(listId).viewport_from_layout().absolute().inset_0()));
  }

  openInZed(cx, { root, cwd, on }) {
    if (this.openingZed) return;
    const command = window()?.platform === "macos" ? "/usr/local/bin/zed" : "zed";
    this.openingZed = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        if (on) throw new Error("The focused worktree is on a remote machine.");
        if (!root) {
          if (!cwd) throw new Error("Focus a worktree in Herdr first.");
          const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd });
          if (top.code !== 0) throw new Error("The focused directory is outside a Git worktree.");
          root = top.stdout.replace(/\r?\n$/, "");
        }
        const result = await exec(command, ["--existing", "--", root]);
        if (result.code !== 0) throw new Error(result.stderr.trim() || `Zed exited with code ${result.code}.`);
      } catch (error) {
        notify({ title: "Couldn’t open Zed", body: error.message ?? String(error), level: "error" });
      } finally {
        this.openingZed = false;
        if (this.overlay) closeOverlay(this.overlay);
        else cx.notify();
      }
    });
  }

  render(cx) {
    if (this.overlay) {
      return div().size_full().flex().items_center().justify_center().text_color(theme().foreground).child("Opening in Zed…");
    }
    if (this.diffSpace) return this.renderDiff();
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme(), add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    const preview = previews.get(this.context?.space);
    const selected = preview && preview.root === this.root ? preview.path : null;
    const enabled = Boolean(this.message.trim() && this.root && !this.busy && !this.loading);
    const bare = props()?.bare === true;
    return v_flex().id("changes").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.navigate(e, cx))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Changes"))
        .child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(`${this.files.length} files`))
        .child(div().flex_1()).child(div().text_size(11).text_color(t.ansi2).child(`+${add}`)).child(div().text_size(11).text_color(t.ansi1).child(`−${del}`))
        .when(Boolean(this.root) && this.on === null, el => el.child(
          Button.new("changes-open-zed").size(26).flex_none().flex().items_center().justify_center().rounded(6)
            .hover(s => s.bg(t.hover)).focus(s => s.bg(t.selected)).cursor_pointer()
            .accessibility_label("Open in Zed").tooltip("Open in Zed").disabled(Boolean(this.openingZed))
            .on_click((_e, cx) => {
              if (this.root && this.on === null && this.current(this.context)) this.openInZed(cx, { root: this.root });
            })
            .child(image("mods/changes-zed/zed.png").size(22)))))
      // overflow_y_scrollbar() wraps the list, so its flex sizing never reached the panel's layout.
      .child(div().flex_1().min_h(44).relative()
        .child(v_flex().id("changes-list").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll).p(6).children(this.files.map((f) => {
        const parts = f.path.split("/"), name = parts.pop();
        return h_flex().id(`change-${f.path}`).w_full().h(28).min_w(0).flex_none().px(8).gap(8).items_center().overflow_hidden().rounded(7).cursor_pointer()
          .when(selected === f.path, e => e.bg(t.selected)).hover(s => s.bg(t.hover))
          .when(this.cursor === f.path, e => e.bg(t.hover).text_color(t.accent))
          .tooltip(f.path).on_click((_e, cx) => { this.cursor = f.path; this.pick(f.path, cx); })
          .child(div().w(14).flex_none().text_size(11).text_color(f.status === "A" ? t.ansi2 : f.status === "D" || f.status === "U" ? t.ansi1 : t.blocked).child(f.status))
          .child(h_flex().flex_1().min_w(0).gap(6).overflow_hidden()
            .child(div().flex_initial().min_w(0).truncate().child(name))
            .when(parts.length > 0, el => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(parts.join("/")))))
          .when(f.add > 0, e => e.child(div().flex_none().text_size(11).text_color(t.ansi2).child(`+${f.add}`)))
          .when(f.del > 0, e => e.child(div().flex_none().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
      })).when(!this.files.length, (e) => e.child(div().p(8).text_color(t.dim).child(this.error || (this.loading ? "Loading changes…" : this.root ? "No uncommitted changes" : "No folder")))))
        .child(Scrollbar.vertical("changes-list").absolute().inset_0()))
      .when(this.limited, el => el.child(div().px(12).py(4).text_size(11).text_color(t.dim).child("Showing the first 1,000 changed files")))
      .when(Boolean(this.note), (e) => e.child(div().px(10).pb(8).text_size(11).text_color(t.ansi1).child(this.note)))
      .child(h_flex().flex_none().p(10).gap(8).border_t(1).border_color(t.border)
        .child(div().id("commit-message").flex_1().min_w(0).h(32).px(10).flex().items_center().rounded(8).border_1().border_color(this.typing ? t.accent : t.border).cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)))
        .child(div().id("commit").h(32).px(14).flex().items_center().rounded(8).bg(enabled ? t.solid : t.raised).text_color(enabled ? t.solid_foreground : t.dim).text_size(12).when(enabled, (e) => e.cursor_pointer()).on_click((_e, cx) => this.commit(cx)).child(this.busy ? "Committing…" : "Commit")));
  }
}

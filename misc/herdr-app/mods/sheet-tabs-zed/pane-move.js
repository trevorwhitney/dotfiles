import { focused, notify, panes, run, spaces, terminals } from "herdr";

// Adapted from herdr-cmux's dropOn and ownTab (MIT, see LICENSE.herdr-cmux).
// https://github.com/andsigno82/herdr-cmux/blob/f9aa19bb5baa4c9ab8d1903d876b41958f6a4e75/cmux/mods/pane-tabs/main.js
const changeTimeout = 6000;

// The tab bar and pane headers are copies of the same mod. Keep pointer state
// in memory so a drag never gets written to Herdr's shared settings.
export const paneGrip = { pressed: null };

export function containsPointer({ bounds, position }) {
  return bounds && position.x >= bounds.x && position.x < bounds.x + bounds.width
    && position.y >= bounds.y && position.y < bounds.y + bounds.height;
}

async function waitFor(read, timeout, cx) {
  const deadline = Date.now() + timeout;
  do {
    const value = read();
    if (value) return value;
    await cx.sleep(75);
  } while (Date.now() < deadline);
  return read();
}

export async function moveTerminal(source, target, cx) {
  const { terminal, space } = source;
  const currentSpace = () => spaces().find(s => s.active);
  const attached = () => panes().find(p => p.terminal === terminal);
  const destination = () => target && panes().find(p => p.pane === target.pane && p.tab === target.tab);
  const sourcePane = attached();
  const sourceTab = currentSpace()?.tabs.find(tab => tab.id === source.tab);
  if (currentSpace()?.id !== space || sourcePane?.pane !== source.pane || sourcePane?.tab !== source.tab) return;
  if (target ? !destination() : (sourceTab?.panes ?? 0) <= 1) return;

  function recover(reason) {
    const live = terminals().some(t => t.address === terminal && t.state === "live");
    const recoverable = live && !attached();
    notify({
      title: recoverable ? "Terminal is still running" : "Could not finish moving terminal",
      body: recoverable ? `${reason} Click to put ${terminal} in its own tab.` : reason,
      level: "warning",
      timeout: 12000,
      ...(recoverable ? { action: { name: "terminal.keep", args: { terminal } } } : {}),
    });
  }

  run("terminal.park", { terminal });
  if (!await waitFor(() => !attached(), changeTimeout, cx)) {
    recover(`${terminal} did not detach in time.`);
    return;
  }

  if (target) {
    if (currentSpace()?.id !== space || !destination()) {
      recover("The destination pane is unavailable.");
      return;
    }
    if (focused()?.pane !== target.pane) run("pane.focus", { pane: target.pane });
    const focusedDestination = () => currentSpace()?.id === space && focused()?.pane === target.pane && destination();
    if (!await waitFor(focusedDestination, 1200, cx) || !focusedDestination()) {
      recover("The destination pane could not receive focus.");
      return;
    }
  } else if (currentSpace()?.id !== space) {
    recover("The active space changed during the move.");
    return;
  }

  run("terminal.keep", { terminal, ...(target ? { place: "right" } : {}) });
  const moved = await waitFor(attached, changeTimeout, cx);
  if (!moved) recover(`${terminal} did not reattach in time.`);
  else if (target && moved.tab !== target.tab) recover(`${terminal} was reattached in a different tab.`);
}

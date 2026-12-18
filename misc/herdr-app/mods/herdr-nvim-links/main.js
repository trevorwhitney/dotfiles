import { View, div } from "gpui-kit";
import { focused, nextCommand, run, terminals } from "herdr";

const directions = new Map([["h", "left"], ["j", "down"], ["k", "up"], ["l", "right"]]);

export default class PaneNavigation extends View {
  init(_props, cx) {
    cx.spawn(async () => {
      for (;;) {
        const [key, space, tab] = (await nextCommand()).split(":");
        const direction = directions.get(key);
        if (!direction) continue;

        const focus = focused();
        const terminal = focus?.shown ?? focus?.terminal;
        const editor = terminal && terminals().some((t) =>
          t.address === terminal && t.labels?.["herdr-nvim.sidebar"] === focus.tab);

        if (space) {
          // An edge callback can arrive after the user has focused another pane.
          if (editor && focus.space === space && focus.tab === tab) run("pane.go", { direction });
        } else if (editor) {
          run("terminal.send_key", { keys: `ctrl-${key}`, terminal });
        } else {
          run("pane.go", { direction });
        }
      }
    });
  }

  render() {
    return div();
  }
}

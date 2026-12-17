// The menus that open as you type: "/" for blocks, "@" and "[[" for pages.
// Each watches the text before the caret; what it finds is kept in a small
// store the menu on screen reads, so typing never re-renders the editor.
import { Extension, type Editor, type Range } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion from "@tiptap/suggestion";

export interface PickerItem {
  key: string;
  title: string;
  hint?: string;
  /** A short mark drawn as text… */
  mark?: string;
  /** …or a page icon's name (null for the plain page). */
  icon?: string | null;
  run(editor: Editor, range: Range): void;
}

export interface PickerView {
  owner: string;
  items: PickerItem[];
  index: number;
  /** Where the caret is, in viewport px. */
  rect: DOMRect | null;
  choose(item: PickerItem): void;
}

export class PickerStore {
  private view: PickerView | null = null;
  private readonly listeners = new Set<() => void>();

  get = (): PickerView | null => this.view;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  set(view: PickerView | null): void {
    if (view === this.view) return;
    this.view = view;
    for (const listener of this.listeners) listener();
  }

  setIndex(index: number): void {
    if (this.view && this.view.index !== index) this.set({ ...this.view, index });
  }
}

export function pickerExtension(options: {
  name: string;
  char: string;
  /** Pages have spaces in their names; block names are typed as one word. */
  allowSpaces: boolean;
  store: PickerStore;
  items(query: string): PickerItem[];
}) {
  const { name, store } = options;
  return Extension.create({
    name,
    addProseMirrorPlugins() {
      // Escape closes the menu for as long as this stretch of typing lasts.
      let dismissed = false;
      let lastQuery: string | null = null;
      return [
        Suggestion<PickerItem, PickerItem>({
          editor: this.editor,
          pluginKey: new PluginKey(name),
          char: options.char,
          allowSpaces: options.allowSpaces,
          startOfLine: false,
          allow: ({ state, range }) => {
            const $from = state.doc.resolve(range.from);
            return $from.parent.type.name !== "codeBlock" && !$from.marks().some((mark) => mark.type.name === "code");
          },
          items: ({ query }) => options.items(query),
          command: ({ editor, range, props }) => props.run(editor, range),
          render: () => {
            const show = (props: { query: string; items: PickerItem[]; clientRect?: (() => DOMRect | null) | null; command: (item: PickerItem) => void }) => {
              if (dismissed || props.items.length === 0) {
                if (store.get()?.owner === name) store.set(null);
                lastQuery = props.query;
                return;
              }
              const current = store.get();
              const keep = current?.owner === name && lastQuery === props.query;
              lastQuery = props.query;
              store.set({
                owner: name,
                items: props.items,
                index: keep ? Math.min(current.index, props.items.length - 1) : 0,
                rect: props.clientRect?.() ?? null,
                choose: (item) => props.command(item),
              });
            };
            return {
              onStart: (props) => {
                dismissed = false;
                lastQuery = null;
                show(props);
              },
              onUpdate: show,
              onKeyDown: ({ event }) => {
                const view = store.get();
                if (!view || view.owner !== name) return false;
                if (event.key === "ArrowDown") {
                  store.setIndex((view.index + 1) % view.items.length);
                  return true;
                }
                if (event.key === "ArrowUp") {
                  store.setIndex((view.index - 1 + view.items.length) % view.items.length);
                  return true;
                }
                if (event.key === "Enter") {
                  const item = view.items[view.index];
                  if (item) view.choose(item);
                  return true;
                }
                if (event.key === "Escape") {
                  dismissed = true;
                  store.set(null);
                  return true;
                }
                return false;
              },
              onExit: () => {
                dismissed = false;
                lastQuery = null;
                if (store.get()?.owner === name) store.set(null);
              },
            };
          },
        }),
      ];
    },
  });
}

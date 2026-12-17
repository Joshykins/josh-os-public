// A recipe — a reusable checklist — placed in a note as a block. The note's
// Markdown keeps it as one line, a link to /recipe/<id>, so the text stays
// readable and the block comes back on load. The card is where a recipe is
// written: its name and steps are edited right here, and "Use" drops a
// fresh copy of it into Next.
import { useMemo, useState } from "react";
import { mergeAttributes, Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { openRunOf, RECIPE_HREF } from "@josh-os/core";
import { useCollection, useStore } from "../../../sync/react";
import { describeTask, openTask, renameTask, runRecipe } from "../../../tasks/actions";
import { indexTasks } from "../../../tasks/model";
import { Steps } from "../../../tasks/Steps";
import { Text } from "../../../tasks/Text";
import { reward } from "../../../ui/feedback";
import { showToast } from "../../actions";
import { recipeHref } from "../../model";
import type { MarkdownState } from "./shared";

/** The recipe whose name should take the caret as soon as its card shows (one just made). */
let naming: string | null = null;

export function nameWhenShown(recipeId: string): void {
  naming = recipeId;
}

function RecipeView({ node, selected, updateAttributes }: NodeViewProps) {
  const id = node.attrs.id as string | null;
  const store = useStore();
  const tasks = useCollection("task");
  const index = useMemo(() => indexTasks(tasks), [tasks]);
  const found = id !== null ? index.byId.get(id) : undefined;
  const recipe = found?.recipe ? found : null;
  /** The copy of this recipe that is out right now: a recipe is used one copy at a time. */
  const run = useMemo(() => (recipe ? openRunOf(tasks, recipe.id) : null), [tasks, recipe]);
  const [focus] = useState(() => {
    if (id === null || naming !== id) return false;
    naming = null;
    return true;
  });

  function rename(title: string): void {
    if (!recipe) return;
    renameTask(store, recipe.id, title);
    // The note's text names the recipe too; telling the page keeps that line current.
    updateAttributes({ label: title });
  }

  function use(button: HTMLElement): void {
    if (!recipe) return;
    if (run) {
      openTask(run.id);
      return;
    }
    const made = runRecipe(store, recipe.id);
    if (made === null) return;
    reward("decide", button);
    showToast("Added to Next", { label: "Open", run: () => openTask(made) }, 4000);
  }

  return (
    <NodeViewWrapper className="nt-block" data-recipe-block={id ?? ""}>
      <div contentEditable={false} className={selected ? "nt-frame nt-recipe selected" : "nt-frame nt-recipe"}>
        {!recipe ? (
          <div className="nt-frame-pad nt-muted">This recipe is gone.</div>
        ) : (
          <>
            <div className="nt-head nt-recipe-head">
              <span className="nt-kind">Recipe</span>
              <Text
                className="nt-recipe-title"
                value={recipe.title}
                label="Recipe name"
                placeholder="Name this recipe"
                oneLine
                focus={focus ? "late" : false}
                onCommit={rename}
              />
              <button type="button" className="btn btn-primary nt-recipe-use" data-reward onClick={(event) => use(event.currentTarget)}>
                {run ? "View run" : "Use"}
              </button>
            </div>
            <div className="nt-recipe-body">
              {recipe.description.trim() ? (
                <Text
                  className="nt-recipe-about"
                  value={recipe.description}
                  label="About this recipe"
                  onCommit={(value) => describeTask(store, recipe.id, value)}
                />
              ) : null}
              <Steps index={index} parentId={recipe.id} numbered />
            </div>
          </>
        )}
      </div>
    </NodeViewWrapper>
  );
}

/**
 * The block node: an atom carrying the recipe's id. On the way out it
 * becomes `[title](/recipe/<id>)` on its own line; on the way in, a
 * paragraph that is only such a link becomes the block again.
 */
export const RecipeBlock = Node.create<{ titleOf: (id: string) => string | null }>({
  name: "recipe",
  group: "block",
  atom: true,
  draggable: true,

  addOptions() {
    return { titleOf: () => null };
  },

  addAttributes() {
    return {
      id: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute("data-recipe"),
        renderHTML: (attributes: { id: string | null }) => ({ "data-recipe": attributes.id }),
      },
      // The words the link carried when it was read: written back as they
      // were whenever the recipe itself isn't on this device to name it.
      label: {
        default: "",
        parseHTML: (element: HTMLElement) => element.getAttribute("data-label") ?? "",
        renderHTML: (attributes: { label: string }) => ({ "data-label": attributes.label }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "div[data-recipe]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes)];
  },

  addNodeView() {
    return ReactNodeViewRenderer(RecipeView);
  },

  addStorage() {
    return {
      markdown: {
        serialize(
          this: { options: { titleOf: (id: string) => string | null } },
          state: MarkdownState,
          node: { attrs: { id: string | null; label: string } },
        ) {
          const id = node.attrs.id ?? "";
          const title = (this.options.titleOf(id) ?? node.attrs.label).replace(/[[\]\n]/g, " ").trim() || "recipe";
          state.write(`[${title}](${recipeHref(id)})`);
          state.closeBlock(node);
        },
        parse: {
          updateDOM(element: HTMLElement) {
            for (const anchor of [...element.querySelectorAll<HTMLAnchorElement>("p > a")]) {
              const match = anchor.getAttribute("href")?.match(RECIPE_HREF);
              const paragraph = anchor.parentElement;
              if (!match || !paragraph || paragraph.textContent?.trim() !== anchor.textContent?.trim()) continue;
              const block = element.ownerDocument.createElement("div");
              block.setAttribute("data-recipe", match[1]!);
              block.setAttribute("data-label", anchor.textContent?.trim() ?? "");
              paragraph.replaceWith(block);
            }
          },
        },
      },
    };
  },
});

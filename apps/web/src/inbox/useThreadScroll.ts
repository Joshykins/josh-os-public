import { useLayoutEffect, useRef, useState, type UIEvent } from "react";

/** Follow the newest bubble unless the reader has scrolled into history. */
export function useThreadScroll() {
  const [expanded, setExpanded] = useState<string>();
  const body = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const prependHeight = useRef<number | null>(null);

  function scrollToEnd() {
    if (body.current && follow.current) body.current.scrollTop = body.current.scrollHeight;
  }

  useLayoutEffect(() => {
    const node = body.current!;
    if (prependHeight.current !== null) {
      node.scrollTop += node.scrollHeight - prependHeight.current;
      prependHeight.current = null;
    } else scrollToEnd();
  });

  useLayoutEffect(() => {
    const observer = new ResizeObserver(scrollToEnd);
    observer.observe(body.current!);
    observer.observe(body.current!.firstElementChild!);
    return () => observer.disconnect();
  }, []);

  return {
    follow,
    detailsFor(id: string) {
      return { expanded: expanded === id, toggle: () => setExpanded(current => current === id ? undefined : id) };
    },
    beforePrepend() {
      prependHeight.current = body.current?.scrollHeight ?? null;
      follow.current = false;
    },
    scrollProps: {
      ref: body,
      className: "ib-convo-body",
      onScroll(event: UIEvent<HTMLDivElement>) {
        const el = event.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
      },
    },
  };
}

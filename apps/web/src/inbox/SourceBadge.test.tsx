// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { InboxSchema } from "@josh-os/core";
import { StoreProvider } from "../sync/react";
import { SyncStore } from "../sync/store";
import { InboxRow } from "./InboxRow";
import { inboxRows } from "./model";
import { Texts } from "./Texts";

const base = { id: "one", at: 1000, createdAt: 1000 };
const sms = InboxSchema.parse({ ...base, kind: "text", app: "sms", sender: "Sam", thread: "+15550123", text: "Hello" });

function render(view: React.ReactNode) {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<StoreProvider store={new SyncStore()}>{view}</StoreProvider>);
  return host;
}

it("keeps the source badge when the notification title is also the app name", () => {
  const item = InboxSchema.parse({ ...base, app: "com.facebook.orca", title: "Messenger", summary: "New chat" });
  const entry = inboxRows([item])[0]!;
  for (const link of [true, false]) {
    const row = render(<InboxRow entry={entry} now={1000} link={link} />);
    expect(row.querySelector(".ib-src")?.textContent).toBe("Messenger");
    expect(row.querySelector(".ib-who")).toBeNull();
    expect(row.querySelector(".ib-line")?.textContent).toBe("New chat");
  }
});

it("shows SMS, contact and number across Inbox, Texts and the conversation", () => {
  for (const view of [
    <InboxRow entry={inboxRows([sms])[0]!} now={1000} />,
    <Texts items={[sms]} thread={null} source="pixel" now={1000} />,
    <Texts source="pixel" items={[sms]} thread={sms.thread} now={1000} />,
  ]) {
    const row = render(view);
    expect(row.querySelector(".ib-src")?.textContent).toBe("SMS");
    expect(row.textContent).toContain("Sam");
    expect(row.textContent).toContain(sms.thread);
  }
});

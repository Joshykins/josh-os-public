// Optional desktop supplement. Never navigate a user's tab or open another.
// A PWA and a regular window can coexist. Recheck the chat before focusing it.
chrome.runtime.onMessageExternal.addListener((request, sender, reply) => {
  if (sender.origin + "/*" !== chrome.runtime.getManifest().externally_connectable.matches[0] ||
      sender.frameId !== 0 || !["peek", "read", "focus"].includes(request?.op)) return;
  (async () => {
    const tabs = await chrome.tabs.query({ url: "https://messages.google.com/web/*" });
    if (!tabs.length) return { state: "closed" };
    const send = (tab, message) => chrome.tabs.sendMessage(tab.id, message, { frameId: 0 })
      .catch(() => ({ state: "reload" }));
    const pages = await Promise.all(tabs.filter(tab => !tab.discarded).map(async tab =>
      ({ tab, page: await send(tab, { op: "peek", salt: request.salt }) })));
    const open = pages.filter(({ page }) => page.state === "open")
      .sort((a, b) => (b.tab.lastAccessed ?? 0) - (a.tab.lastAccessed ?? 0));
    if (request.op === "peek") {
      return (open.find(({ page }) => page.name === request.preferred) ?? open[0])?.page ??
        { state: pages.some(p => p.page.state === "choose") ? "choose" : "reload" };
    }
    const match = open.find(({ page }) => page.chat === request.chat && page.name === request.name);
    if (!match) return { state: "changed" };
    const result = await send(match.tab, request);
    if (request.op === "focus" && result?.state === "focused") {
      await chrome.tabs.update(match.tab.id, { active: true });
      await chrome.windows.update(match.tab.windowId, { focused: true });
    }
    return result;
  })().then(reply, () => reply({ state: "reload" }));
  return true;
});

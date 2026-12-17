// Chrome isolated world, main frame of Messages for web only. No access to
// account storage. A read never navigates, clicks or marks anything as read.
(() => {
  const names = new Map(Object.entries({
    love: "❤️", like: "👍", dislike: "👎", laugh: "😂", surprised: "😮",
    sad: "😢", angry: "😠", questioning: "🤔",
  }));
  const clean = s => s.normalize("NFC").replace(/[\u200e\u200f\ufe0f]/g, "").replace(/\s+/gu, " ").trim();
  const digest = async s => {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
    return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");
  };
  const picture = "mws-image-message-part, mws-video-message-part, mws-audio-message-part, mws-file-message-part";
  const wrap = "mws-message-wrapper";
  const top = (node, selector) => [...node.querySelectorAll(selector)].filter(el =>
    !el.closest("mws-reply-message-part,[data-e2e-replied-to-message-content]") && el.closest(wrap) === node);
  const stamp = /\b(Sent|Received) on ([A-Z][a-z]+ \d{1,2}, \d{4}) at (\d{1,2}:\d{2}(?: [AP]M)?)\./g;
  const icon = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3)(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*$/u;

  // The accessibility label puts the full date after the body and the actual
  // reactions after the date. Never treat a quote or typed phrase as a badge.
  function details(node, title) {
    const out = node.getAttribute("is-outgoing") ?? node.querySelector("[data-e2e-message-outgoing]")?.getAttribute("data-e2e-message-outgoing");
    const id = node.getAttribute("msg-id") || node.querySelector("[data-e2e-message-id]")?.getAttribute("data-e2e-message-id");
    if (!["true", "false"].includes(out) || !/^\d{1,24}$/.test(id)) return;
    const direction = out === "true" ? "out" : "in";
    const labels = top(node, "[aria-label]").map(el => clean(el.getAttribute("aria-label")));
    const records = labels.map(label => {
      const m = [...label.matchAll(stamp)].at(-1);
      if (!m || (m[1] === "Sent") !== (direction === "out")) return null;
      const minute = Math.floor(Date.parse(m[2] + " " + m[3]) / 60000);
      return { minute, suffix: label.slice(m.index + m[0].length).trim() };
    }).filter(Boolean);
    const minute = records[0]?.minute;
    if (!Number.isSafeInteger(minute) || records.some(r => r.minute !== minute)) return;
    const fragments = top(node, "[data-e2e-text-message-content] .text-msg").map(el => {
      const clone = el.cloneNode(true);
      for (const img of clone.querySelectorAll("img[alt]")) img.replaceWith(img.alt);
      return clean(clone.textContent);
    });
    const media = top(node, picture).map(el => ({
      "MWS-IMAGE-MESSAGE-PART": "[Picture]", "MWS-VIDEO-MESSAGE-PART": "[Video]",
      "MWS-AUDIO-MESSAGE-PART": "[Audio]", "MWS-FILE-MESSAGE-PART": "[Attachment]",
    })[el.tagName]);
    const text = clean(fragments.join(" "));
    const badgeCount = top(node, "[data-e2e-reaction]").length;
    const suffix = records.find(r => r.suffix.includes(" reacted with "))?.suffix ?? records[0].suffix;
    const status = direction === "out" && /^(Sending|Sent|Delivered|Read)\./.exec(suffix)?.[1] || "";
    const rcs = !!node.querySelector('[data-e2e-message-rcs="true"]');
    const reactions = {};
    let rest = suffix.replace(/^(?:(?:SMS|MMS|Sending|Sent|Delivered|Read|End-to-end encrypted)\. *)+/, "");
    let seen = 0;
    while (rest) {
      const match = /^(.+?) reacted with (\S+?)\.(?: |$)/u.exec(rest);
      if (!match) return;
      const emoji = names.get(match[2]) || match[2];
      if (!icon.test(emoji) || emoji.length > 64) return;
      const who = match[1];
      if (who === "You") reactions.mine = emoji;
      else if (who === title || who === title.split(" ")[0]) reactions.theirs = emoji;
      else if ([title, title.split(" ")[0]].some(n => who === "You and " + n || who === n + " and You")) {
        reactions.mine = reactions.theirs = emoji;
      } else return;
      rest = rest.slice(match[0].length);
      seen++;
    }
    if (seen !== badgeCount || (!text && !media.length)) return;
    return { node, minute, direction, id, text, media: media.sort().join(" "), status, rcs, ...reactions };
  }

  function current() {
    const chat = /^\/web\/conversations\/(\d{1,24})\/?$/.exec(location.pathname)?.[1];
    const header = document.querySelector("[data-e2e-conversation-header] .title-name");
    const title = clean(header?.textContent || "");
    if (!chat || !title || title === "You" || document.querySelector(".participant-display-name,[data-e2e-group-details-name]")) return;
    return { chat, title };
  }
  async function read(request) {
    const page = current();
    if (!page) return { state: "choose" };
    const { chat, title } = page;
    const name = await digest(request.salt + title);
    if (request.op === "peek") return { state: "open", chat, name };
    if (chat !== request.chat || name !== request.name) return { state: "changed" };
    const nodes = [...document.querySelectorAll(wrap)];
    if (!nodes.length || nodes.length > 2000 || document.querySelector("mws-tombstone-message-wrapper")) return { state: "incomplete" };
    const messages = nodes.map(node => details(node, title));
    const rows = [];
    const candidates = new Map(request.keys.map((key, i) => [key, i]));
    let complete = true;
    for (const entry of messages) {
      if (!entry) { complete = false; continue; }
      const { node, text, media, minute, direction, ...meta } = entry;
      const key = await digest(request.salt + JSON.stringify([minute, direction, text, media]));
      const index = candidates.get(key);
      if (index === undefined) { complete = false; continue; }
      rows.push({ index, ...meta });
    }
    if (current()?.chat !== chat || current()?.title !== title || nodes.some(node => !node.isConnected)) return { state: "changed" };
    if (request.op === "focus") {
      const target = rows.find(row => row.id === request.id);
      const entry = messages.find(row => row?.id === request.id);
      if (!target || !entry || rows.filter(row => row.index === target.index).length !== 1) return { state: "changed" };
      entry.node.scrollIntoView({ block: "center" });
      const animation = entry.node.animate([{outline:"3px solid #4285f4"}, {outline:"3px solid transparent"}], 4500);
      animation.onfinish = () => animation.cancel();
      return { state: "focused" };
    }
    return { state: "ready", rows, complete, latest: nodes.at(-1).getAttribute("is-last") === "true" };
  }
  chrome.runtime.onMessage.addListener((request, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return;
    read(request).then(reply, () => reply({ state: "incomplete" }));
    return true;
  });
})();

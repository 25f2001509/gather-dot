import { describe, expect, it } from "vitest";
import {
  canReact,
  canSendChat,
  defaultControls,
  isModerator,
  parseControls,
  reactionPalette,
} from "../src/lib/meetingControls";

describe("who may send chat", () => {
  it("lets everyone send by default", () => {
    expect(canSendChat(defaultControls, {})).toBe(true);
    expect(canSendChat(defaultControls, { role: "cohost" })).toBe(true);
  });

  it("limits chat to the host and co-hosts when asked", () => {
    const hosts = { ...defaultControls, chat: "hosts" as const };
    expect(canSendChat(hosts, {})).toBe(false);
    expect(canSendChat(hosts, undefined)).toBe(false);
    expect(canSendChat(hosts, { role: "cohost" })).toBe(true);
    expect(canSendChat(hosts, { role: "host" })).toBe(true);
  });

  it("stops everyone, hosts included, when chat is off", () => {
    const off = { ...defaultControls, chat: "off" as const };
    expect(canSendChat(off, { role: "host" })).toBe(false);
    expect(canSendChat(off, {})).toBe(false);
  });
});

describe("reactions", () => {
  it("allows only the chosen reactions", () => {
    const controls = { ...defaultControls, reactions: ["👍"] };
    expect(canReact(controls, "👍")).toBe(true);
    expect(canReact(controls, "🎉")).toBe(false);
    expect(canReact({ ...controls, reactions: [] }, "👍")).toBe(false);
    expect(canReact(defaultControls, "💩")).toBe(false);
  });

  it("starts with a friendly subset of the palette", () => {
    expect(defaultControls.reactions.length).toBeGreaterThan(0);
    defaultControls.reactions.forEach((r) =>
      expect((reactionPalette as readonly string[]).includes(r)).toBe(true),
    );
  });
});

describe("controls received from others", () => {
  it("keeps valid controls in palette order without duplicates", () => {
    expect(parseControls({ reactions: ["🎉", "👍", "🎉"], chat: "hosts" })).toEqual({
      reactions: ["👍", "🎉"],
      chat: "hosts",
    });
  });

  it("rejects anything not in the palette or the chat options", () => {
    expect(parseControls({ reactions: ["👍", "💩"], chat: "everyone" })).toBeUndefined();
    expect(parseControls({ reactions: ["👍"], chat: "toString" })).toBeUndefined();
    expect(parseControls({ reactions: "👍", chat: "everyone" })).toBeUndefined();
    expect(parseControls(null)).toBeUndefined();
  });

  it("knows who moderates", () => {
    expect(isModerator({ role: "host" })).toBe(true);
    expect(isModerator({ role: "cohost" })).toBe(true);
    expect(isModerator({})).toBe(false);
    expect(isModerator(undefined)).toBe(false);
  });
});

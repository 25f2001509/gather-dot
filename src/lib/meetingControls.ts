import type { Participant } from "../types";

/*
 * Meeting controls that the host and co-hosts set for everyone: which
 * reactions are allowed and who may send chat messages. The host's browser
 * keeps the authoritative copy, checks every request against it, and shares
 * it with everyone in the roster.
 */

/** Every reaction the meeting can offer, in display order. */
export const reactionPalette = [
  "👍",
  "❤️",
  "😂",
  "😮",
  "👏",
  "🎉",
  "🙌",
  "🤔",
  "👎",
  "😢",
] as const;

export const reactionNames: Record<string, string> = {
  "👍": "Thumbs up",
  "❤️": "Heart",
  "😂": "Laughing",
  "😮": "Surprised",
  "👏": "Clapping",
  "🎉": "Celebrate",
  "🙌": "Raised hands",
  "🤔": "Thinking",
  "👎": "Thumbs down",
  "😢": "Sad",
};

/** Who may send chat messages. */
export type ChatMode = "everyone" | "hosts" | "off";
export const chatModes: Record<ChatMode, string> = {
  everyone: "Everyone can send messages",
  hosts: "Only the host and co-hosts can send",
  off: "Chat off for everyone",
};

export interface MeetingControls {
  /** Allowed reactions, a subset of the palette. Empty turns reactions off. */
  reactions: string[];
  chat: ChatMode;
}

export const defaultControls: MeetingControls = {
  reactions: ["👍", "❤️", "😂", "😮", "👏", "🎉"],
  chat: "everyone",
};

/** Validates controls received from another participant. */
export function parseControls(value: unknown): MeetingControls | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { reactions, chat } = value as Record<string, unknown>;
  if (!Array.isArray(reactions) || typeof chat !== "string") return undefined;
  if (!Object.prototype.hasOwnProperty.call(chatModes, chat)) return undefined;
  if (!reactions.every((r) => typeof r === "string" && isReaction(r))) return undefined;
  // Keep palette order and drop duplicates.
  return {
    reactions: reactionPalette.filter((r) => reactions.includes(r)),
    chat: chat as ChatMode,
  };
}

export const isReaction = (value: unknown): value is string =>
  typeof value === "string" && (reactionPalette as readonly string[]).includes(value);

export const isModerator = (person?: Pick<Participant, "role">) =>
  person?.role === "host" || person?.role === "cohost";

export const canSendChat = (
  controls: MeetingControls,
  person?: Pick<Participant, "role">,
) => controls.chat === "everyone" || (controls.chat === "hosts" && isModerator(person));

export const canReact = (controls: MeetingControls, emoji: string) =>
  isReaction(emoji) && controls.reactions.includes(emoji);

/** Shortest gap between one person's reactions, so floods are dropped. */
export const REACTION_INTERVAL_MS = 250;

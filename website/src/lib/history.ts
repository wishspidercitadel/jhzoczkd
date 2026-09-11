import { CHAT_LIMITS, type ChatMessage } from "./chat";

export const STORAGE_KEY = "geto-conversation-v1";
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const mediaPaths = new Set([
  "/images/geto.webp",
  "/images/shrine.svg",
  "/images/spirit.svg",
]);

function isGeneratedPng(src: string): boolean {
  const prefix = "data:image/png;base64,";
  if (!src.startsWith(prefix)) return false;
  const data = src.slice(prefix.length);
  if (
    !data.length ||
    data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 ||
    data.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
  )
    return false;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  if ((data.length / 4) * 3 - padding > MAX_IMAGE_BYTES) return false;
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const last = alphabet.indexOf(data[data.length - padding - 1]);
  if ((padding === 2 && last % 16 !== 0) || (padding === 1 && last % 4 !== 0))
    return false;
  return atob(data.slice(0, 12)).startsWith("\x89PNG\r\n\x1a\n");
}

export function validateHistory(
  parsed: unknown,
  allowGeneratedImages = false,
): ChatMessage[] | null {
  if (
    !Array.isArray(parsed) ||
    parsed.length === 0 ||
    parsed.length > CHAT_LIMITS.messages + 1
  )
    return null;
  const ids = new Set<string>();
  let previousRole: string | undefined;
  const messages: ChatMessage[] = [];
  for (const value of parsed) {
    if (
      !value ||
      typeof value !== "object" ||
      typeof value.id !== "string" ||
      !value.id.trim() ||
      value.id.length > 200 ||
      ids.has(value.id) ||
      (value.role !== "assistant" && value.role !== "user") ||
      value.role === previousRole ||
      typeof value.content !== "string" ||
      !value.content.trim() ||
      value.content.length > CHAT_LIMITS.messageCharacters ||
      typeof value.timestamp !== "number" ||
      !Number.isFinite(value.timestamp) ||
      Math.abs(value.timestamp) > 8.64e15
    )
      return null;
    const image =
      value.image &&
      typeof value.image === "object" &&
      typeof value.image.src === "string" &&
      typeof value.image.alt === "string" &&
      value.image.alt.length <= 1000 &&
      (mediaPaths.has(value.image.src) ||
        (allowGeneratedImages && isGeneratedPng(value.image.src)))
        ? { src: value.image.src, alt: value.image.alt }
        : undefined;
    messages.push({
      id: value.id,
      role: value.role,
      content: value.content,
      timestamp: value.timestamp,
      ...(image ? { image } : {}),
    });
    previousRole = value.role;
    ids.add(value.id);
  }
  return messages.at(-1)?.role === "assistant" ? messages : null;
}

export function parseHistory(raw: string | null): ChatMessage[] | null {
  try {
    return validateHistory(JSON.parse(raw || "null"));
  } catch {
    return null;
  }
}

export function serializeHistory(messages: ChatMessage[]): string {
  // Keep the synchronous fallback small: generated images live only in IndexedDB.
  return JSON.stringify(
    messages.map((message) => ({
      id: message.id,
      role: message.role,
      content: message.content,
      timestamp: message.timestamp,
      ...(message.image &&
      mediaPaths.has(message.image.src) &&
      typeof message.image.alt === "string" &&
      message.image.alt.length <= 1000
        ? { image: { src: message.image.src, alt: message.image.alt } }
        : {}),
    })),
  );
}

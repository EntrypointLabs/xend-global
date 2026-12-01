import { pryddNameLabel } from "@/utils/solana";

/**
 * The Prydd name in a send link, or null for any other link. Accepts
 * `https://prydd.co/send/tolu`, the bare path `/send/tolu` the router hands
 * over, and an app-scheme link such as `xend://send/tolu`.
 */
export function sendNameFromUrl(url: string): string | null {
  const path = url
    .replace(/^(?!https?:)[a-z][a-z0-9+.-]*:\/\//i, "/")
    .replace(/^https?:\/\/(www\.)?prydd\.co(?=\/|$)/i, "")
    .split(/[?#]/)[0];
  const match = /^\/send\/([^/]+)\/?$/.exec(path);
  if (!match) return null;
  try {
    return pryddNameLabel(decodeURIComponent(match[1]).toLowerCase());
  } catch {
    return null;
  }
}

let pending: string | null = null;
const listeners = new Set<() => void>();

/**
 * A send link is held until Home can open Send with it, which may be after
 * sign-in. It lives only as long as the app does: a stale link should not
 * open Send days later.
 */
export function queueSendLink(name: string): void {
  pending = name;
  listeners.forEach((listener) => listener());
}

export function takeSendLink(): string | null {
  const name = pending;
  pending = null;
  return name;
}

export function onSendLink(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

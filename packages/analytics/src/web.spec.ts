import type { CaptureResult } from "posthog-js";
import { describe, expect, it } from "vitest";
import { stripUrls } from "./web";

describe("stripUrls", () => {
  it("cuts the SDK's session-entry URLs down like the page URL", () => {
    const entry = "https://pay.prydd.co/checkout?intent=int_123&nonce=abc";
    const event = stripUrls({
      event: "screen_viewed",
      properties: {
        $current_url: entry,
        $session_entry_url: entry,
        $session_entry_pathname: "/orders/ord_789",
        $session_entry_referrer: "https://shop.example/orders/ord_789?x=1",
      },
    } as unknown as CaptureResult);
    const props = JSON.stringify(event?.properties);
    expect(props).not.toMatch(/int_123|abc|ord_789/);
    expect(event?.properties.$session_entry_url).toBe("https://pay.prydd.co/");
    expect(event?.properties.$session_entry_referrer).toBe(
      "https://shop.example",
    );
  });
});

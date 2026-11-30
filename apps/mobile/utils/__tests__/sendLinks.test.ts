import {
  queueSendLink,
  sendNameFromUrl,
  takeSendLink,
} from "@/utils/sendLinks";

jest.mock("expo-crypto", () => ({}));

describe("sendNameFromUrl", () => {
  it.each([
    ["https://prydd.co/send/morningstar", "morningstar"],
    ["https://www.prydd.co/send/Ada-O/", "ada-o"],
    ["/send/tolu", "tolu"],
    ["xend://send/tolu", "tolu"],
    ["https://prydd.co/send/tolu?from=card", "tolu"],
  ])("reads %s as %s", (url, name) => expect(sendNameFromUrl(url)).toBe(name));

  it.each([
    "https://prydd.co/r/PRYDD42",
    "https://prydd.co/send/",
    "https://prydd.co/send/tolu/extra",
    "https://evil.com/send/tolu",
    "https://prydd.co/send/-tolu",
    "https://prydd.co/send/%E0%A4%A",
  ])("ignores %s", (url) => expect(sendNameFromUrl(url)).toBeNull());
});

describe("send link queue", () => {
  it("hands a queued name over once", () => {
    queueSendLink("tolu");
    expect(takeSendLink()).toBe("tolu");
    expect(takeSendLink()).toBeNull();
  });
});

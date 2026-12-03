import { displayLink, referralCodeFromUrl } from "@/utils/referrals";

jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() },
}));

describe("referralCodeFromUrl", () => {
  it.each([
    ["https://prydd.co/r/abc1234", "ABC1234"],
    ["https://www.prydd.co/r/ABC1234/", "ABC1234"],
    ["https://prydd.co/r/ABC1234?utm_source=x", "ABC1234"],
    ["/r/ABC1234", "ABC1234"],
    ["xend://r/ABC1234", "ABC1234"],
    ["exp+xend://r/ABC1234", "ABC1234"],
  ])("reads the code in %s", (url, code) => {
    expect(referralCodeFromUrl(url)).toBe(code);
  });

  it.each([
    "https://prydd.co/approve",
    "xend://approve/ref_123",
    "/approve/ref_123",
    "https://evil.example/r/ABC1234",
    "https://prydd.co/r/",
    "https://prydd.co/r/AB",
    "https://prydd.co/r/ABC1234/extra",
    "https://prydd.co/r/ABC-123",
    "/r/ABCDEFGHIJKLMNOPQ",
  ])("ignores %s", (url) => {
    expect(referralCodeFromUrl(url)).toBeNull();
  });
});

describe("displayLink", () => {
  it("drops the scheme", () => {
    expect(displayLink("https://prydd.co/r/ABC1234")).toBe(
      "prydd.co/r/ABC1234"
    );
  });
});

import { describe, expect, it } from "vitest";
import { acceptsMail } from "../../src/checks/emailSpoofingChecker.js";

describe("acceptsMail", () => {
  it("is true for normal MX records", () => {
    expect(acceptsMail([{ exchange: "mx1.one.com", priority: 10 }])).toBe(true);
  });

  it("is false with no MX records", () => {
    expect(acceptsMail([])).toBe(false);
  });

  it("is false for a null MX ('MX 0 .'), which says the domain accepts no mail", () => {
    // Found live: angelikadyagel.se publishes a null MX and was wrongly treated as receiving mail.
    expect(acceptsMail([{ exchange: "", priority: 0 }])).toBe(false);
    expect(acceptsMail([{ exchange: ".", priority: 0 }])).toBe(false);
  });
});

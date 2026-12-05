import { describe, expect, it } from "vitest";
import {
  describeLookalike,
  interpretLookalikes,
  providerOf,
} from "../../src/checks/lookalikeInterpreter.js";

describe("providerOf", () => {
  it.each([
    ["ns-309.awsdns-38.com.", "awsdns", "Amazon Route 53"],
    ["ns-1778.awsdns-30.co.uk", "awsdns", "Amazon Route 53"],
    ["ns-724.awsdns-26.net", "awsdns", "Amazon Route 53"],
    ["hadlee.ns.cloudflare.com", "cloudflare", "Cloudflare"],
    ["mx1.pub.mailpod14-cph3.one.com", "one", "one.com"],
    ["smtp.google.com", "google", "Google"],
    ["mailstore1.secureserver.net", "secureserver", "GoDaddy"],
    ["ns1.netsons.net", "netsons", "netsons.net"],
  ])("%s -> %s (%s)", (host, key, name) => {
    expect(providerOf(host)).toEqual({ key, name });
  });

  it("returns null for nothing", () => {
    expect(providerOf(undefined)).toBeNull();
    expect(providerOf("")).toBeNull();
  });
});

// The real defentry.com setup, checked by hand 2026-12-05.
const DEFENTRY = {
  nameServers: ["ali.ns.cloudflare.com", "doug.ns.cloudflare.com"],
  mailHost: "aspmx.l.google.com",
};

describe("describeLookalike (found live: Cloudflare was wrongly read as 'may be yours')", () => {
  it("does not treat the same big DNS provider as the same owner", () => {
    const v = describeLookalike(
      {
        domain: "defenty.com",
        hasWebsite: true,
        receivesMail: true,
        mailHost: "smtp.secureserver.net",
        nameServers: ["cesar.ns.cloudflare.com", "hadlee.ns.cloudflare.com"],
      },
      DEFENTRY,
    );
    expect(v.likelySameOwner).toBe(false);
    expect(v.description).toBe(
      "defenty.com: receives email (GoDaddy), website, DNS at Cloudflare. Like you it uses Cloudflare for DNS, but different name servers, which many companies do. Owner unknown: check who owns it",
    );
  });

  it("calls identical name servers very likely the same owner, in any order", () => {
    const v = describeLookalike(
      {
        domain: "defentry.net",
        hasWebsite: false,
        receivesMail: false,
        nameServers: ["doug.ns.cloudflare.com.", "ali.ns.cloudflare.com."],
      },
      DEFENTRY,
    );
    expect(v.likelySameOwner).toBe(true);
    expect(v.description).toContain(
      "Exactly the same name servers as yours: very likely yours",
    );
  });

  it("mentions a shared mail provider without claiming ownership", () => {
    const v = describeLookalike(
      {
        domain: "defentry.io",
        hasWebsite: false,
        receivesMail: true,
        mailHost: "smtp.google.com",
        nameServers: ["ns-cloud-a1.googledomains.com"],
      },
      DEFENTRY,
    );
    expect(v.likelySameOwner).toBe(false);
    expect(v.description).toBe(
      "defentry.io: receives email (Google), no website, DNS at Google. Like you it uses Google for email, which many companies do. Owner unknown: check who owns it",
    );
  });

  it("calls a domain with neither email nor website low risk", () => {
    const v = describeLookalike(
      {
        domain: "defentry.se",
        hasWebsite: false,
        receivesMail: false,
        nameServers: ["ns-724.awsdns-26.net"],
      },
      DEFENTRY,
    );
    expect(v.description).toBe(
      "defentry.se: no email, no website, DNS at Amazon Route 53. No email or website, so low risk",
    );
  });

  it("recognises a look-alike that runs its own mail server", () => {
    const v = describeLookalike(
      {
        domain: "erika.se",
        hasWebsite: true,
        receivesMail: true,
        mailHost: "mail.erika.se",
        nameServers: [],
      },
      DEFENTRY,
    );
    expect(v.description).toMatch(
      /^erika\.se: receives email \(own mail server\), website\./,
    );
  });

  it("says nothing about ownership when the checked domain's servers are unknown", () => {
    const v = describeLookalike(
      { domain: "x.com", hasWebsite: true, receivesMail: false },
      undefined,
    );
    expect(v.description).toBe("x.com: no email, website");
  });
});

describe("interpretLookalikes explained list", () => {
  it("lists every look-alike, the likely-yours ones last", () => {
    const result = interpretLookalikes({
      checked: 40,
      origin: DEFENTRY,
      registered: [
        {
          domain: "aaa.com",
          hasWebsite: false,
          receivesMail: false,
          nameServers: ["ali.ns.cloudflare.com", "doug.ns.cloudflare.com"],
        },
        {
          domain: "defenty.com",
          hasWebsite: true,
          receivesMail: true,
          mailHost: "smtp.secureserver.net",
          nameServers: ["cesar.ns.cloudflare.com"],
        },
      ],
    });
    const lines = String(result.details.explained).split("\n");
    expect(lines[0]).toMatch(/^defenty\.com: .*Owner unknown/);
    expect(lines[1]).toMatch(/^aaa\.com: .*very likely yours/);
  });

  it("is null when nothing is registered", () => {
    expect(
      interpretLookalikes({ checked: 40, registered: [] }).details.explained,
    ).toBeNull();
  });
});

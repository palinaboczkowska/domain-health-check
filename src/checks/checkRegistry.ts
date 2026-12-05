import { createRegistrationChecker } from "./registrationChecker.js";
import { createCertificateChecker } from "./certificateChecker.js";
import { createDnsChecker } from "./dnsChecker.js";
import { createHttpSecurityChecker } from "./httpSecurityChecker.js";
import { createWebsiteChecker } from "./websiteChecker.js";
import { createSecurityHeadersChecker } from "./securityHeadersChecker.js";
import { createEmailSpoofingChecker } from "./emailSpoofingChecker.js";
import { createLookalikeChecker } from "./lookalikeChecker.js";
import { createCertificateTransparencyChecker } from "./ctChecker.js";
import type { DomainChecker } from "./types.js";

export function createDomainCheckers(): DomainChecker[] {
  return [
    createWebsiteChecker(),
    createRegistrationChecker(),
    createCertificateChecker(),
    createDnsChecker(),
    createHttpSecurityChecker(),
    createSecurityHeadersChecker(),
    createEmailSpoofingChecker(),
    createLookalikeChecker(),
    createCertificateTransparencyChecker(),
  ];
}

/**
 * The shape of `details` for the checks whose results are compared over time.
 * Interpreters build these types and the watch diff reads them, so changing a
 * field is a compile error in both places instead of a silent mismatch.
 * (A real bug came from lists stored as text: only the 25 subdomains shown on
 * the card were compared, not the full list.)
 *
 * Declared as `type` aliases, not interfaces, so they fit CheckResult.details.
 */

export type LookalikeDetails = {
  variantsChecked: number;
  registeredCount: number;
  registered: string[];
  canReceiveMail: string[];
  freshCertificates: string[];
  /** Look-alikes whose certificate logs were actually read this run. */
  certificatesChecked: string[];
  /** Variants whose DNS lookup failed even after a retry: unknown, not free. */
  couldNotCheck: string[];
  /** One sentence per look-alike, for people. */
  explained: string[];
};

export type CertificateLogDetails = {
  certificates: number;
  source: string | null;
  subdomainCount: number;
  /** The full list; the page shortens it for display. */
  subdomains: string[];
  issuers: string[];
  recentCertificates: number;
};

export type SecurityHeadersDetails = {
  headersPresent: string;
  missing: string[];
  risks: string[];
  versionLeaks: string[];
};

export type EmailSpoofingDetails = {
  spf: string;
  spfRecord: string | null;
  dmarcPolicy: string;
  dmarcRecord: string | null;
  receivesMail: boolean;
};

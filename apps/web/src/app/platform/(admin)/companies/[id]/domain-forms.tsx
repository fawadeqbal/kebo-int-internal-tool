"use client";

import { CheckDomain, ConnectDomain, RemoveDomain } from "@/components/domains/domain-forms";
import { platformCheckDomainAction, platformConnectDomainAction, platformRemoveDomainAction } from "@/features/platform/domain-actions";

export { CopyText } from "@/components/domains/domain-forms";

/* A client's own domain, set up by the platform admin, in the platform's words: the forms are the shared ones. */

/** "Check now" for the platform admin: the company's domain is looked up again on the spot. */
export function PlatformCheckDomain({ id }: { id: string }) {
  return <CheckDomain action={platformCheckDomainAction.bind(null, id)} variant="secondary" />;
}

/** "+ Add their domain" and its window (?panel=company-domain): for a client who asked us to set it up. */
export function PlatformConnectDomain({ id, name, ours }: { id: string; name: string; ours: string }) {
  return (
    <ConnectDomain
      panel="company-domain"
      label="Add their domain"
      title="Add their own domain"
      description={`${name} · a part of a domain they own, like staff.theircompany.com`}
      action={platformConnectDomainAction.bind(null, id)}
      inputId="company-domain"
      nobody="their domain"
      lines={(shown) => [
        "They add one record where their domain is managed",
        <>
          When we find it, <strong>{shown}</strong> opens their RFQ Desk
        </>,
        <>
          <strong>{ours}</strong> keeps working and sends people on
        </>,
        "Written in their history",
      ]}
      submit="Add and check"
    />
  );
}

/** "Remove domain", after a question: the company's people go back to its address under ours. */
export function PlatformRemoveDomain({ id, domain, ours, connected }: { id: string; domain: string; ours: string; connected: boolean }) {
  return (
    <RemoveDomain label="Remove domain" domain={domain} connected={connected} remove={() => platformRemoveDomainAction(id)}>
      {(inUse) =>
        inUse ? (
          <>
            Their people go back to <strong>{ours}</strong> and sign in once more. Links already sent with {domain} stop working.
          </>
        ) : (
          <>
            They stay at <strong>{ours}</strong>.
          </>
        )
      }
    </RemoveDomain>
  );
}

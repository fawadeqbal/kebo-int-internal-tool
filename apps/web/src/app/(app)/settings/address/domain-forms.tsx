"use client";

import { CheckDomain as Check, ConnectDomain as Connect, CopyText, RemoveDomain as Remove } from "@/components/domains/domain-forms";
import { checkDomainAction, connectDomainAction, removeDomainAction } from "@/features/settings/address-actions";

/* The company's own domain, in its own words: the forms are the shared ones (components/domains). */

/** "+ Connect a domain" in the card's header, and the window it opens (?panel=own-domain). */
export function ConnectDomain({ ours }: { ours: string }) {
  return (
    <Connect
      panel="own-domain"
      label="Connect a domain"
      title="Connect your own domain"
      description="A part of a domain you own, like erp.yourcompany.com"
      action={connectDomainAction}
      inputId="own-domain"
      nobody="Your domain"
      lines={(shown) => [
        "You add one record where your domain is managed",
        <>
          When we find it, <strong>{shown}</strong> opens your RFQ Desk
        </>,
        <>
          <strong>{ours}</strong> keeps working and sends people on
        </>,
        "Everyone signs in once more on the new address",
      ]}
      submit="Continue"
    />
  );
}

/** "Check now": looks the record up again and says what was found. */
export function CheckDomain() {
  return <Check action={checkDomainAction} />;
}

/** "Remove", after a question: the team goes back to the address under ours. */
export function RemoveDomain({ domain, ours, connected }: { domain: string; ours: string; connected: boolean }) {
  return (
    <Remove label="Remove" domain={domain} connected={connected} remove={() => removeDomainAction({}, new FormData())}>
      {(inUse) =>
        inUse ? (
          <>
            Your team goes back to <strong>{ours}</strong>. Everyone signs in once more. Links already sent with {domain} stop working.
          </>
        ) : (
          <>
            Your team stays at <strong>{ours}</strong>.
          </>
        )
      }
    </Remove>
  );
}

/** Copies a record's value. */
export function CopyValue({ value }: { value: string }) {
  return <CopyText text={value} name={`Copy ${value}`} />;
}

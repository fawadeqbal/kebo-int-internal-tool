import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { can, REVISION_STATUS_LABEL } from "@kebo/shared";
import { RefCode, ButtonLink, cn, RevisionBadge, StatusBadge, Notice, RULES } from "@kebo/ui";
import { TabList } from "@/components/lists/tab-list";
import { requireUser } from "@/lib/session";
import { date, money } from "@/lib/format";
import { dealOf, quotationOf } from "@/features/deals/data";
import type { QuotationOfDeal, RevisionView } from "@/lib/types-deals";
import { NewQuotationsButton } from "@/features/deals/components/quotation-tab";
import { checksOf, CheckChip, optionOf, termsFacts } from "@/features/deals/components/quote-view";
import { shortName } from "@/components/deals/offer-facts";
import { newQuotationsAction, offersAction } from "@/features/deals/quotation-actions";
import { isFailed } from "@/lib/part";
import { CouldNotLoad } from "@/components/common/could-not-load";
import { inquiryTitle } from "@/lib/titles";
import { WithSide } from "../side";

export const generateMetadata = inquiryTitle("Quotation");

/** A quotation's total; a draft still without prices says so. */
const totalText = (r: RevisionView) => (r.status === "draft" && !(Number(r.total) > 0) ? "To price" : money(r.total, r.currency));

/** The revision a quotation shows first: its open draft, else its newest one. */
const currentOf = (q: QuotationOfDeal) => q.revisions.find((r) => r.status === "draft") ?? q.revisions[0]!;

/** The list's one line of counts: "3 quotations · 1 draft · 2 sent". */
function summaryOf(quotations: QuotationOfDeal[]) {
  const by = new Map<string, number>();
  for (const x of quotations) {
    const s = REVISION_STATUS_LABEL[currentOf(x).status].toLowerCase();
    by.set(s, (by.get(s) ?? 0) + 1);
  }
  return [`${quotations.length} quotation${quotations.length === 1 ? "" : "s"}`, ...[...by].map(([s, n]) => `${n} ${s}`)].join(" · ");
}

/**
 * Quotations (design "one way, any number", 17 Nov: each on its own page): the deal's quotations, A, B, C…, one
 * row each (its number and offer, total, delivery, payment, warranty, status). A tap opens the quotation's own
 * page. "New quotations" makes one draft per offer.
 */
export default async function QuotationPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ q?: string; rev?: string; start?: string; offer?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const base = `/inquiries/${id}`;
  // Links from before each quotation had its own page (…/quotation?q=<id>&rev=<id>) open that page.
  if (sp.q && sp.q !== "none") redirect(`${base}/quotations/${sp.q}${sp.rev ? `?rev=${sp.rev}` : ""}`);
  const me = await requireUser();
  const [d, q] = await Promise.all([dealOf(id), quotationOf(id)]);
  const quoter = can(me, "quotations.manage");
  const manage = quoter && d.allowed.quote;
  const showCosts = can(me, "sourcing.manage");
  const quotations = q.quotations;

  // New quotations' offers, costed in its own currency.
  const loadOffers = offersAction.bind(null, d.id);
  // Not read: said at the top, and New quotations starts without the offers.
  const offersRead = manage ? await loadOffers(q.newDefaults.currency) : null;
  const offersForNew = isFailed(offersRead) ? null : offersRead;
  // Which quotations each offer is in (an offer can be quoted again on other terms).
  const usedIn: Record<string, string[]> = {};
  for (const x of quotations) for (const o of currentOf(x).options) if (o.supplierQuoteId) (usedIn[o.supplierQuoteId] ??= []).push(x.letter);
  const letters = quotations.map((x) => x.letter);
  const newButton = (variant: "primary" | "secondary" = "secondary") =>
    manage ? (
      <NewQuotationsButton
        key={sp.start === "1" ? "start" : "button"}
        action={newQuotationsAction.bind(null, d.id)}
        offers={offersForNew}
        loadOffers={loadOffers}
        defaults={q.newDefaults}
        usedIn={usedIn}
        letters={letters}
        variant={variant}
        defaultOpen={sp.start === "1"}
        only={sp.start === "1" ? (sp.offer ?? null) : null}
        base={base}
      />
    ) : null;

  const accepted = quotations.flatMap((x) => x.revisions).find((r) => r.status === "accepted");
  const order = d.orders.find((o) => o.status !== "cancelled");

  const statusOf = (x: QuotationOfDeal) => {
    const c = currentOf(x);
    const before = x.revisions.find((r) => r.status !== "draft");
    if (c.status === "draft" && before) return <StatusBadge meaning="neutral">Draft R{c.number}</StatusBadge>;
    return <RevisionBadge status={c.status} />;
  };
  const COLS = "md:grid-cols-[minmax(0,1.5fr)_130px_minmax(0,1.1fr)_96px_20px] roomy:grid-cols-[minmax(0,1.5fr)_130px_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.1fr)_96px_20px]";

  return (
    // The same panel as every tab of the inquiry, beside its quotations.
    <WithSide id={id}>
    <div className="flex flex-col gap-4">
      {isFailed(offersRead) && <CouldNotLoad what={offersRead.what} />}
      {accepted && order && (
        <Notice
          tone="ok"
          title={`${d.customer.name} accepted R${accepted.number}${accepted.answeredOn ? ` on ${date(accepted.answeredOn)}` : ""}.`}
          action={
            <ButtonLink href={`/orders/${order.id}`} size="sm">
              Open the order
            </ButtonLink>
          }
        >
          Sales order <span className="font-medium text-text">{order.refNo}</span> was made ({money(order.total, order.currency)}); the work continues there.
        </Notice>
      )}

      {quotations.length > 0 && !manage && !(accepted && order) && (
        <Notice tone="info" title={quoter && q.whyNotStart ? q.whyNotStart : "Only the person handling this inquiry (or a manager) can change the quotations or record the customer's answer."} />
      )}

      {quotations.length === 0 ? (
        <TabList title="Quotations" buttons={newButton("primary")}>
          <p className={cn(RULES.box.inset, "border-t border-line py-4 text-sm text-text-2")}>
            {manage
              ? "None yet. New quotations makes one draft for each supplier offer you tick, or one priced by hand."
              : (q.whyNotStart ?? "The person handling this inquiry makes the quotations.")}
          </p>
        </TabList>
      ) : (
        <TabList title="Quotations" summary={summaryOf(quotations)} buttons={newButton()}>
          <div aria-hidden className={cn("hidden items-center gap-x-4 border-b border-line bg-surface-2/60 px-5 py-2 text-xs font-medium text-text-2 md:grid", COLS)}>
            <span>Quotation</span>
            <span className="text-right">Total</span>
            <span>Delivery</span>
            <span className="hidden roomy:block">Payment</span>
            <span className="hidden roomy:block">Warranty</span>
            <span>Status</span>
            <span />
          </div>
          <ul>
            {quotations.map((x) => {
              const c = currentOf(x);
              const o = optionOf(c);
              const facts = termsFacts(c);
              const checks = showCosts ? checksOf(c, o) : [];
              const problem = checks.find((k) => !k.ok);
              const from = o?.supplier ? shortName(o.supplier.name) : o && !o.supplierQuoteId ? "Own prices" : null;
              return (
                <li key={x.id} className="border-b border-line last:border-b-0">
                  <Link
                    href={`${base}/quotations/${x.id}`}
                    className={cn(
                      "grid grid-cols-[minmax(0,1fr)_auto_20px] items-start gap-x-4 gap-y-1 px-5 py-3 text-md hover:bg-surface-2/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-text",
                      COLS,
                    )}
                  >
                    <span className="min-w-0">
                      <RefCode>{x.refNo}</RefCode>
                      <span className="block truncate text-xs text-text-2">{[from, `R${c.number}`].filter(Boolean).join(" · ")}</span>
                      <span className="block text-xs font-semibold tabular md:hidden">{totalText(c)}</span>
                    </span>
                    <span className="text-right font-semibold whitespace-nowrap tabular max-md:hidden">{totalText(c)}</span>
                    <span className="min-w-0 max-md:hidden">
                      <span className="block">{facts.delivery}</span>
                      {facts.lead && <span className="block truncate text-xs text-text-2">{facts.lead}</span>}
                    </span>
                    <span className="hidden min-w-0 roomy:block">{facts.payment || "—"}</span>
                    <span className="hidden min-w-0 roomy:block">
                      <span className="block">{facts.warranty ?? "—"}</span>
                      {problem ? <CheckChip check={problem} /> : checks.length > 0 ? <CheckChip check={{ ...checks[0]!, word: "OK" }} /> : null}
                    </span>
                    <span className="justify-self-end md:justify-self-start">{statusOf(x)}</span>
                    <ChevronRight className="mt-0.5 size-4 self-center text-text-2" aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        </TabList>
      )}
    </div>
    </WithSide>
  );
}

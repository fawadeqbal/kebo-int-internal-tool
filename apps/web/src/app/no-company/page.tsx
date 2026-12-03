import Link from "next/link";
import { AuthShell } from "@/components/auth/auth-shell";
import { linkClass, cn } from "@kebo/ui";

export const metadata = { title: "No company here" };

/** An address with no company behind it (a typo, or a company that was removed). */
export default function NoCompanyPage() {
  return (
    <AuthShell subtitle="No company here">
      <h1 className="text-2xl leading-8 font-bold tracking-tight sm:text-2xl sm:leading-9">There is no company at this address</h1>
      <p className="mt-2 text-sm text-muted">
        Check the address you were given. If your company used to be here, ask your admin for its new address.
      </p>
      <Link href="/request-a-demo" className={cn(linkClass, "mt-4 inline-block text-sm")}>
        New here? Request a demo
      </Link>
    </AuthShell>
  );
}

import Link from "next/link";
import { redirect } from "next/navigation";
import { ApiError } from "@/lib/api-error";
import { platformAdminMe } from "@/features/platform/data";
import type { PlatformAdmin } from "@/lib/types-platform";
import { AuthShell } from "@/components/auth/auth-shell";
import { TwoStepPanel } from "@/components/auth/two-step-panel";
import {
  platformConfirmTwoStepAction,
  platformLogoutAction,
  platformNoopAction,
  platformStartTwoStepAction,
} from "@/features/platform/actions";
import { linkClass, cn } from "@kebo/ui";

export const metadata = { title: "Set up two-step sign-in" };

/** Platform admins reach every company, so two-step sign-in is required before anything else opens. */
export default async function PlatformSetUpTwoStepPage() {
  let me: PlatformAdmin;
  try {
    me = await platformAdminMe();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect("/platform/login");
    throw e;
  }
  return (
    <AuthShell wide subtitle="Platform admin">
      <h1 className="text-2xl leading-8 font-bold tracking-tight sm:text-2xl sm:leading-9">Set up two-step sign-in</h1>
      <p className="mt-1 mb-5 text-sm text-text-2">
        Hello {me.name}. A platform admin can open every company, so a code from your phone is needed as well as your password.
      </p>
      <TwoStepPanel
        status={{ on: me.twoStepOn, since: null, recoveryCodesLeft: 10, required: true, roleName: "Platform admin" }}
        sinceText={null}
        start={platformStartTwoStepAction}
        confirm={platformConfirmTwoStepAction}
        newCodes={platformNoopAction}
        turnOff={platformNoopAction}
        doneHref="/platform"
      />
      {me.twoStepOn ? (
        <div className="mt-6 border-t border-line pt-4 text-center">
          <Link href="/platform" className={cn(linkClass, "text-sm")}>
            Go to the platform
          </Link>
        </div>
      ) : (
        <form action={platformLogoutAction} className="mt-6 border-t border-line pt-4 text-center">
          <button type="submit" className="text-xs font-medium text-muted hover:text-text">
            Not now: sign out
          </button>
        </form>
      )}
    </AuthShell>
  );
}

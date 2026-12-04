import Link from "next/link";
import { getCompany, hasFeature, requireUser } from "@/lib/session";
import { Plus } from "lucide-react";
import { PERMISSIONS, permissionInPlan } from "@kebo/shared";
import { Badge, Card, CardHeader, PageHeader, PhoneList, PhoneRow, StatRow, StatusBadge, Table, Td, Th, THead, Tr, StatTile, Notice, Stack, RULES, Pager, toPage, toPageSize } from "@kebo/ui";
import { crumbsFor } from "@/lib/nav";
import { api } from "@/lib/api";
import type { RoleRow, SecurityOverview } from "@/lib/types-people";
import { OpenPanelButton } from "@/components/common/panel";
import { createRoleAction } from "@/features/access/actions";
import { RolePanel } from "../role-form";
import { AccessMapCard, type AccessRoute } from "./access-map";
import { dataOf, failedWhat, part } from "@/lib/part";
import { CouldNotLoad } from "@/components/common/could-not-load";

export const metadata = { title: "Roles" };

/** How people stand (signed in, two-step sign-in, failed attempts) and the roles: what each allows and whether it needs two-step sign-in. */
export default async function RolesPage({ searchParams }: { searchParams: Promise<{ page?: string; size?: string }> }) {
  const sp = await searchParams;
  const [o, roles, company, me, custom, accessPart] = await Promise.all([
    api.get<SecurityOverview>("/security/overview"),
    api.get<RoleRow[]>("/roles"),
    getCompany(),
    requireUser(),
    hasFeature("custom_roles"),
    part("who can open which page", () => api.get<AccessRoute[]>("/security/access-map")),
  ]);
  const access = dataOf(accessPart);
  // The parts that could not be read, said once at the top (the rest works).
  const failed = failedWhat(accessPart);
  const superAdmin = !!roles.find((x) => x.key === me.role)?.superAdmin;
  // Permissions follow the company's plan: what it leaves out nobody has, and it is not counted.
  const available = PERMISSIONS.filter((p) => permissionInPlan(p, company?.features ?? null)).length;
  const frozen = roles.filter((r) => r.frozen);
  // A page at a time, as every list (review 24 Nov: 140 roles on one page).
  const size = toPageSize(sp.size);
  const page = Math.min(toPage(sp.page), Math.max(1, Math.ceil(roles.length / size)));
  const rolesHere = roles.slice((page - 1) * size, page * size);
  return (
    <Stack>
      <PageHeader kind="list" crumbs={crumbsFor("/access/roles")} title="Roles" />
      {failed && <CouldNotLoad what={failed} />}
      <div className={RULES.page.stack}>
      <StatRow facts>
        <StatTile label="Signed in now" value={o.liveSessions} sub="Browsers and phones" href="/access/sessions" />
        <StatTile
          label="Two-step sign-in"
          value={`${o.withTwoStep} of ${o.people}`}
          sub="Active people using it"
          tone={o.people && o.withTwoStep === o.people ? "ok" : undefined}
        />
        <StatTile label="Failed sign-ins" value={o.failedLastDay} sub="In the last 24 hours" tone={o.failedLastDay >= 10 ? "bad" : o.failedLastDay ? "warn" : undefined} href="/access/sign-ins?failed=1" />
        {/* Not a second way to the same list of failed sign-ins (review 24 Nov, A-35): the addresses are among them. */}
        <StatTile label="Blocked addresses" value={o.blockedIpsLastDay} sub="Too many attempts, last 24 hours" tone={o.blockedIpsLastDay ? "bad" : undefined} />
      </StatRow>

      {o.mustSetUp.length > 0 && (
        <Notice tone="todo">
          <p className="font-medium">
            {o.mustSetUp.length === 1 ? "1 person has" : `${o.mustSetUp.length} people have`} not set up two-step sign-in yet, though their role needs it.
          </p>
          <p className="mt-0.5 text-text-2">
            They can only set it up at their next click; nothing else opens for them until they do:{" "}
            {o.mustSetUp.map((p, i) => (
              <span key={p.id}>
                {i > 0 && ", "}
                <Link href={`/users/${p.id}`} className="font-medium underline-offset-2 hover:underline">
                  {p.name}
                </Link>{" "}
                ({p.role})
              </span>
            ))}
            .
          </p>
        </Notice>
      )}

      {frozen.length > 0 && (
        <Notice tone="info">
          <p className="font-medium">
            {frozen.length === 1 ? `The role ${frozen[0]!.name} is` : `${frozen.length} roles your company made are`} frozen: your plan
            {company?.plan ? ` (${company.plan.name})` : ""} does not include custom roles.
          </p>
          <p className="mt-0.5 text-text-2">
            Their people keep working with what the plan includes. They cannot be changed or given to anyone else; move people to Super Admin, Manager or Staff, or ask for a
            plan with custom roles.
          </p>
        </Notice>
      )}

      <Card className="overflow-hidden">
        <CardHeader
          title="Roles"
          description="Each person has one role. A change to a role applies to its people from their next click. The Super Admin always has everything."
          actions={
            // Roles beyond the three built in are a plan feature.
            custom && (
              <OpenPanelButton panel="new-role" variant="ghost" size="sm">
                <Plus aria-hidden /> Add role
              </OpenPanelButton>
            )
          }
        />
        {/* A phone: a row per role — its name, how many people, its two-step rule. */}
        <PhoneList label="Roles">
          {rolesHere.map((r) => (
            <PhoneRow
              key={r.key}
              href={`/access/roles/${r.key}`}
              title={r.name}
              line={`${r.people} ${r.people === 1 ? "person" : "people"} · ${r.superAdmin ? "every permission" : `${r.permissions.length - r.notInPlan.length} of ${available} permissions`}`}
              status={<StatusBadge meaning={r.requireTwoStep ? (r.withoutTwoStep > 0 ? "warn" : "ok") : "neutral"}>{r.requireTwoStep ? "Two-step required" : "Two-step their choice"}</StatusBadge>}
            />
          ))}
        </PhoneList>
        <div className="max-sm:hidden">
        <Table>
          <THead>
            <tr>
              <Th>Role</Th>
              <Th className="text-right">People</Th>
              <Th>Allows</Th>
              <Th>Two-step sign-in</Th>
            </tr>
          </THead>
          <tbody>
            {rolesHere.map((r) => (
              <Tr key={r.key} href={`/access/roles/${r.key}`}>
                <Td className="max-w-md">
                  <Link href={`/access/roles/${r.key}`} className="group block">
                    <span className="flex items-center gap-2 font-medium group-hover:text-primary">
                      {r.name}
                      {r.superAdmin ? <Badge tone="primary">Everything</Badge> : r.preset ? <Badge tone="outline">Built in</Badge> : null}
                      {r.frozen && <StatusBadge meaning="warn">Frozen: not in your plan</StatusBadge>}
                    </span>
                    {r.description && <span className="block text-xs text-muted">{r.description}</span>}
                  </Link>
                </Td>
                <Td className="text-right tabular">{r.people}</Td>
                <Td className="text-xs whitespace-nowrap text-text-2 tabular">
                  {r.superAdmin ? "Every permission" : `${r.permissions.length - r.notInPlan.length} of ${available} permissions`}
                  {r.notInPlan.length > 0 && <span className="block text-muted">+{r.notInPlan.length} kept for a bigger plan</span>}
                </Td>
                <Td>
                  {r.requireTwoStep ? (
                    <span className="inline-flex flex-col items-start gap-0.5">
                      <StatusBadge meaning={r.withoutTwoStep > 0 ? "warn" : "ok"}>Required</StatusBadge>
                      {r.withoutTwoStep > 0 && <span className="text-xs text-warn">{r.withoutTwoStep} still to set it up</span>}
                    </span>
                  ) : (
                    <span className="inline-flex flex-col items-start gap-0.5">
                      <StatusBadge meaning="neutral">Their choice</StatusBadge>
                      {r.people > 0 && <span className="text-xs text-muted">{`${r.people - r.withoutTwoStep} of ${r.people} use it`}</span>}
                    </span>
                  )}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
        </div>
      </Card>
      <Pager base="/access/roles" params={{ size: sp.size }} page={page} total={roles.length} pageSize={size} bare />
      {access && <AccessMapCard routes={access} />}
      {custom && (
        <RolePanel
          name="new-role"
          title="New role"
          description="Choose only what the job needs. You can change it later; people in the role get the change at once."
          action={createRoleAction}
          mine={superAdmin ? null : me.permissions}
          submitLabel="Make the role"
        />
      )}
      </div>
    </Stack>
  );
}

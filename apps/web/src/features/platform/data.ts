import "server-only";
import { platformApi } from "@/lib/api";
import type { DevCompaniesView, DevDataView, DevJobsView, DevOverview, DevSecurityView, DevServicesView, DevSpeedView, PlatformMailView } from "@kebo/shared";
import type { CompanyDetail, CompanyHistory, CompanyRow, LeadDetail, LeadRow, LogPage, Overview, Plan, PlatformAdmin, PlatformCounts, PlatformSettings } from "@/lib/types-platform";
import type { PlatformDomainView } from "./domain-types";
import type { SiteEditorView, SiteNumbers } from "./website-types";

/* What the platform admin's pages read (as the platform's admin, not a company's person): each read written once. */

type Query = Parameters<typeof platformApi.get>[1];

/** The platform's admin signed in now. */
export const platformAdminMe = () => platformApi.get<PlatformAdmin>("/auth/me");
/** The admin's front page: companies, plans, sign-ups. */
export const platformOverview = () => platformApi.get<Overview>("/overview");
/** The menu's counts (new leads, companies waiting). */
export const platformCounts = () => platformApi.get<PlatformCounts>("/counts");
/** The companies, for a search (`status: "deleted"`: the removed ones). */
export const companyList = (query: Query) => platformApi.get<CompanyRow[]>("/companies", query);
/** One company, as its admin page shows it. */
export const companyDetailOf = (id: string) => platformApi.get<CompanyDetail>(`/companies/${id}`);
/** A company's history (`kind`: one kind of event). */
export const companyHistoryOf = (id: string, kind?: string) => platformApi.get<CompanyHistory>(`/companies/${id}/history`, kind ? { kind } : undefined);
/** A company's own domain and how it stands. */
export const companyDomainOf = (id: string) => platformApi.get<PlatformDomainView>(`/companies/${id}/domain`);
/** The client inquiries (leads), for a search. */
export const leadList = (query: Query) => platformApi.get<LeadRow[]>("/leads", query);
/** One client inquiry. */
export const leadOf = (id: string) => platformApi.get<LeadDetail>(`/leads/${id}`);
/** The plans companies can be on. */
export const planList = () => platformApi.get<Plan[]>("/plans");
/** The platform's settings. */
export const platformSettings = () => platformApi.get<PlatformSettings>("/settings");
/** How the platform sends mail. */
export const platformMail = () => platformApi.get<PlatformMailView>("/mail");
/** The marketing site, as its editor shows it. */
export const siteEditor = () => platformApi.get<SiteEditorView>("/site");
/** The marketing site's visitors and leads. */
export const siteNumbers = () => platformApi.get<SiteNumbers>("/site/numbers");
/** The platform's log, a page of it. */
export const platformLog = (query: Query) => platformApi.get<LogPage>("/log", query);
/** Dev tools: the overview, and each tab's view. */
export const devOverview = () => platformApi.get<DevOverview>("/dev-tools/overview");
export const devServices = () => platformApi.get<DevServicesView>("/dev-tools/services");
export const devData = () => platformApi.get<DevDataView>("/dev-tools/data");
export const devSpeed = (query: Query) => platformApi.get<DevSpeedView>("/dev-tools/speed", query);
export const devJobs = () => platformApi.get<DevJobsView>("/dev-tools/jobs");
export const devSecurity = () => platformApi.get<DevSecurityView>("/dev-tools/security");
export const devCompanies = () => platformApi.get<DevCompaniesView>("/dev-tools/companies");

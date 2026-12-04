import { ReportPage, type ReportSearch } from "@/features/reports/components/report-page";

export const metadata = { title: "Suppliers · Reports" };

/** Reports › Suppliers: who supplies on time and wins our orders. */
export default function Page({ searchParams }: { searchParams: Promise<ReportSearch> }) {
  return <ReportPage kind="suppliers" searchParams={searchParams} />;
}

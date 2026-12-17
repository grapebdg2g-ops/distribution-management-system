import { ExpenseIncomeListPage } from "../expense-income-views";

export const metadata = { title: "Other income" };

export default function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  return <ExpenseIncomeListPage kind="INCOME" searchParams={searchParams} />;
}

import { ExpenseIncomeListPage } from "../expense-income-views";

export const metadata = { title: "Expenses" };

export default function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  return <ExpenseIncomeListPage kind="EXPENSE" searchParams={searchParams} />;
}

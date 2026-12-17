import { ExpenseIncomeDetailPage } from "../../expense-income-views";

export const metadata = { title: "Expenses" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <ExpenseIncomeDetailPage kind="EXPENSE" id={(await params).id} />;
}

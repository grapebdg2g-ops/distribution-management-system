import { ExpenseIncomeDetailPage } from "../../expense-income-views";

export const metadata = { title: "Other income" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <ExpenseIncomeDetailPage kind="INCOME" id={(await params).id} />;
}

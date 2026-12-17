import { CategoriesPage } from "../expense-income-views";

export const metadata = { title: "Expense categories" };

export default function Page() {
  return <CategoriesPage kind="EXPENSE" />;
}

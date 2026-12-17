import { CategoriesPage } from "../expense-income-views";

export const metadata = { title: "Income categories" };

export default function Page() {
  return <CategoriesPage kind="INCOME" />;
}

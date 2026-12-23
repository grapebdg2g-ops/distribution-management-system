# Phase 5 — Step 6a + 6b: বর্তমান অবস্থার সারসংক্ষেপ

- **তারিখ:** 20-12-2026
- **রিপোজিটরি:** `grapebdg2g-ops/distribution-management-system` (public)
- **ব্রাঞ্চ:** `phase-5` (সারসংক্ষেপ লেখার সময় HEAD `1c6146f`, remote-এর সঙ্গে একই)
- **PR #4:** Draft, open, merged নয়

---

## ১. এখন কী অবস্থায় আছি

Step 6a ও 6b-এর কাজ, চূড়ান্ত অডিট, বাগ ফিক্স, পূর্ণ যাচাই, commit ও push — সব **শেষ**।
এখন **আপনার রিভিউয়ের অপেক্ষায় আছি**। Step 6c বা পরের কোনো কাজ শুরু করা হয়নি; আপনার আলাদা অনুমতি ছাড়া শুরু হবে না।

| বিষয় | অবস্থা |
|---|---|
| Step 6a (staff ও salary foundation) | সম্পন্ন |
| Step 6b (employee profile ও P2 exit-date) | সম্পন্ন |
| চূড়ান্ত অডিট ও বাগ ফিক্স | সম্পন্ন (৪টি বাগ + ১টি ফরম্যাটিং ত্রুটি ঠিক করা হয়েছে) |
| Commit ও push | সম্পন্ন (`5acb43f`, `1c6146f`) |
| GitHub CI | দুটি job-ই সফল |
| Step 6c | শুরু হয়নি — অনুমতির অপেক্ষায় |

---

## ২. Step 6a-তে কী করা হয়েছে

- **Migration `20261220000800`:** দুটি নতুন approval type — `SALARY_SHEET_REVERSAL`, `SALARY_PAYMENT_REVERSAL`।
- **Migration `20261220000900`:**
  - 6100 Salaries & Wages → system account `SALARIES_EXPENSE` (code, নাম, balance অপরিবর্তিত)।
  - 2410 Salaries Payable (Payroll) — শুধু salary document ও তাদের reversal থেকে পোস্ট হয়, প্রতিটি লাইনে employee থাকে।
  - Employee-তে department, exit date, created/updated by যোগ; employee কখনো delete হয় না।
  - পুরনো (legacy) `nid` ও `salary` কলাম কখনো লেখা বা পড়া হয় না (S13; Prisma global omit)।
  - ৯টি salary টেবিল — database guard ও commit-time check সহ (S7, S10b, P1, P3, P4, P5, P7, Q1–Q3)।
- **db:verify:** 38 → 47 check (সমস্যার বার্তায় শুধু document ও employee code থাকে, কোনো টাকার অঙ্ক নয়)।

## ৩. Step 6b-তে কী করা হয়েছে

- **Migration `20261220001000` (P2):**
  - Exit date ছাড়া কোনো employee-কে inactive করা যায় না; inactive অবস্থায় তৈরিও করা যায় না।
  - Inactive employee-এর exit date মুছে ফেলা যায় না।
  - আগে থেকেই exit date ছাড়া inactive থাকা employee-রা যেমন ছিল তেমনই আছে — কোনো তারিখ অনুমান করে বসানো হয়নি। তাদের তালিকা `employee_p2_legacy_inactive`-এ সংরক্ষিত, যা পরিবর্তন করা যায় না।
- **Staff পেজ:** `/staff`, `/staff/new`, `/staff/[id]` এবং API `/api/v1/employees`।
- **SR/DSR dialog:** inactive করার সময় exit date চাওয়া হয়।
- আগের ৫টি টেস্টে exit date যোগ করা হয়েছে — কোনো assertion বদলানো বা দুর্বল করা হয়নি।

## ৪. চূড়ান্ত অডিটে পাওয়া ও ঠিক করা বাগ

| # | বাগ | ফিক্স |
|---|---|---|
| ১ | SR/DSR পেজে join date-এর আগের exit date দিলে internal error (500) | এখন field error দেখায় |
| ২ | Rep ও employee-এর status আলাদা হলে SR/DSR-এর P2 check ফাঁকি দেওয়া যেত | এখন employee-এর নিজের status-ও দেখা হয় |
| ৩ | Database-এর P2 প্রত্যাখ্যান API-তে 500 হয়ে আসত | এখন পাঠযোগ্য business rule বার্তা |
| ৪ | **নিরাপত্তা:** Admin নিজের login unlink করে নিজের salary line approve করতে পারত (S10b ফাঁকি) | Staff পেজে কেউ নিজের login link/unlink করতে পারে না |
| ৫ | `verify-ledgers.ts`-এ ফরম্যাটিং ত্রুটি | ঠিক করা হয়েছে |

প্রতিটি ফিক্সের জন্য regression test যোগ করা হয়েছে।

**ফিক্স ৪ নিয়ে নোট:** এটা কোনো নতুন business rule নয়, অনুমোদিত S10b/Q3 নিয়মকে রক্ষা করার একটি safeguard। আপনি না চাইলে সহজেই সরানো যাবে।

**রিপোর্ট করা হয়েছে, কিন্তু বদলানো হয়নি (6a/6b-এর বাইরে):**
- Step 2-এর SR/DSR login link-এ একই ধরনের self-link নিয়ম নেই।
- `toAppError`-এর shared pattern পুরনো সব mapped বার্তার শেষে Prisma-র একটি backtick (`` ` ``) রেখে দেয়।

## ৫. যাচাইয়ের ফলাফল (শেষ কোড পরিবর্তনের পরে নতুন করে চালানো)

| যাচাই | ফলাফল |
|---|---|
| পূর্ণ `npx vitest run` | 60 file / **641 test পাস** |
| Unit test | 10 file / 73 test পাস |
| লক্ষ্যভিত্তিক ৮টি suite | 123/123 পাস |
| Clean install migration | 34 migration, schema diff শূন্য, seed দুবার সফল |
| Upgrade (`b7ae72a` → 6a → 6b) | সফল; employee row হুবহু অপরিবর্তিত |
| Migration ব্যর্থতার কেস | ঠিকভাবে প্রত্যাখ্যাত, কিছুই বদলায়নি |
| `db:verify` | **47টি check পাস** |
| `db:check-migrations` | PASS |
| typecheck / lint / build | সব সফল |
| `npm audit` | 0 vulnerability |
| Secret scan | কোনো secret পাওয়া যায়নি |
| GitHub CI | দুটি job-ই সফল |

## ৬. Commit

- `5acb43f` — Phase 5 Step 6a + 6b: staff and salary foundation, employee profiles and P2
- `1c6146f` — docs: record Phase 5 Step 6a + 6b (5acb43f) and its final audit

Push: `origin/phase-5`-এ fast-forward (force push নয়)। `main` অপরিবর্তিত (`712fded`)।

## ৭. বাকি সীমাবদ্ধতা

- Salary payment reversal-এর application-স্তরের record check **Step 6d**-তে আসবে (database ইতিমধ্যে এটা enforce করে)।
- Salary service, screen ও masking এখনো নেই (6c থেকে শুরু)।
- Staff menu লুকানো থাকবে যতক্ষণ না delivered phase 5 করা হয়; URL দিয়ে পেজগুলো কাজ করে।
- আবার active করা employee-এর exit date থেকে যায়, যতক্ষণ না কেউ মুছে দেয়।
- db:verify-এর S10b check বর্তমান login link ব্যবহার করে।

## ৮. পরবর্তী ধাপ

আপনার রিভিউ। Step 6c শুরু করার জন্য আপনার আলাদা স্পষ্ট অনুমতি প্রয়োজন।

import "server-only";
import type { AuthContext } from "../auth/session";
import { getCompany } from "../modules/settings/service";
import { formatDateTime } from "@/lib/dates";
import type { ReportStamp } from "./types";

/** Company, user and time, for the header of every output. */
export async function reportStamp(auth: AuthContext): Promise<ReportStamp> {
  return { company: (await getCompany()).name, by: auth.user.fullName, at: formatDateTime(new Date()) };
}

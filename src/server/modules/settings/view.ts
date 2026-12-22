import "server-only";
import { SETTINGS, type SettingGroup, type SettingKey } from "@/lib/settings-registry";
import type { SettingDefView } from "@/components/forms/settings-form";
import { getSettings } from "./service";

/** Serializable setting definitions + current values for a group (schemas stay on the server). */
export async function settingsView(groups: SettingGroup[]) {
  const values = await getSettings();
  const keys = (Object.keys(SETTINGS) as SettingKey[]).filter((k) => groups.includes(SETTINGS[k].group));
  const defs: SettingDefView[] = keys.map((k) => {
    const d = SETTINGS[k] as (typeof SETTINGS)[SettingKey] & { help?: string; options?: { value: string; label: string }[]; sensitive?: boolean; adminOnly?: boolean; unavailable?: string };
    return { key: k, section: d.section, label: d.label, help: d.help, input: d.input, options: d.options, sensitive: !!d.sensitive, adminOnly: !!d.adminOnly, unavailable: d.unavailable };
  });
  return { defs, values: Object.fromEntries(keys.map((k) => [k, values[k]])) };
}

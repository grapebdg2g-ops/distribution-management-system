import setup from "../global-setup";

/** A new database for every run; SCALE_REUSE=1 keeps the one built by the run before (to measure again without building). */
export default async function scaleSetup() {
  if (process.env.SCALE_REUSE !== "1") await setup();
}

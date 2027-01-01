/** Imports nothing: `lib/etl/duration-margin.ts` relies on that. */

/** `job_run.job` -> `etl_run.source`. A job not listed here is dropped and logged. */
export const JOB_SOURCES: Readonly<Record<string, string>> = {
  // 22:30 UTC daily, the Java institutional client. FORWARD-DECLARED: it gains
  // its row later than the Python jobs, so it is not in TRACKED until its first
  // row is mirrored.
  "reciter-inst-client": "ReCiter-batch",
  // 14:30 UTC daily, update/run_all.py
  reciterdb: "ReCiterDB-nightly",
  // 12:00 UTC daily, buildIdentity.py
  "reciterdb-identity": "ReCiterDB-identity",
  // 03:00 UTC Sundays, webPageSeeds.py
  "reciterdb-web-seeds": "ReCiterDB-web-seeds",
  // 13:00 UTC on the 8th, syncCornellIdentities.py --apply
  "reciterdb-cornell-sync": "ReCiterDB-cornell-sync",
};

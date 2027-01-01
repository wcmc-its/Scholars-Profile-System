// eslint-config-next 16 ships native flat configs, so the FlatCompat shim
// (`compat.extends("next/core-web-vitals", "next/typescript")`) is gone.
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

// Layering (#4149): `lib/` sits below `app/`, `components/` and `etl/`, which
// import from it. A type or helper that `lib/` needs belongs in `lib/`.
const NO_UI_FROM_LIB = {
  regex: "^(@/|(\\.\\./)+)(app|components)/",
  message: "lib/ must not import from app/ or components/. Move the shared code into lib/ (#4149).",
};
const NO_ETL_FROM_LIB = {
  // "@/" only: a relative "../etl/" inside lib/ can mean lib/etl/.
  regex: "^@/etl/",
  message: "lib/ must not import from etl/. Move the shared code into lib/ (#4149).",
};
// Files that already imported from etl/ when the rule landed. Only remove
// entries; the second half of #4149 empties this list.
const LIB_ETL_IMPORTS_TO_FIX = [
  "lib/api/etl-status.ts",
  "lib/api/job-run-live.ts",
  "lib/citations/trials-patents.ts",
  "lib/edit/downstream-reach-report.ts",
  "lib/edit/grant-attribution-decided.server.ts",
  "lib/edit/grant-attribution-decision.ts",
  "lib/edit/grant-attribution-queue.server.ts",
  "lib/edit/news-queue.ts",
  "lib/edit/orcid-lookup-search.server.ts",
  "lib/edit/orcid-not-in-scholars.server.ts",
  "lib/edit/orcid-not-in-scholars.ts",
  "lib/edit/orcid-public-api.server.ts",
  "lib/edit/patent-citations-report.ts",
  "lib/edit/shared-resource-papers.ts",
  "lib/edit/shared-resource-usage.server.ts",
  "lib/edit/title-dashboard.ts",
  "lib/etl/duration-margin.ts",
  "lib/funding/insights.server.ts",
  "lib/funding/unit-view.server.ts",
  "lib/grant-match/best-people.ts",
  "lib/grant-match/eligibility.ts",
  "lib/grant-match/my-grants.ts",
  "lib/grant-match/person-record.ts",
];

const eslintConfig = [
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    // eslint-config-next 16 pulls in eslint-plugin-react-hooks 7, whose
    // recommended preset adds React Compiler diagnostics. This app does not
    // enable the React Compiler (`reactCompiler` is unset in next.config.ts),
    // and on the Next 16 upgrade these rules flagged 78 pre-existing sites
    // (set-state-in-effect 53, refs 11, purity 9, preserve-manual-memoization
    // 2, immutability 2, globals 1) that lint clean under the Next 15 ruleset.
    // Off here so the framework upgrade does not also become a 78-site
    // refactor; `rules-of-hooks` and `exhaustive-deps` stay on as before.
    // Re-enable (and fix) as a separate change.
    rules: {
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/refs": "off",
      "react-hooks/purity": "off",
      "react-hooks/preserve-manual-memoization": "off",
      "react-hooks/immutability": "off",
      "react-hooks/globals": "off",
    },
  },
  {
    // Test fixtures intentionally render raw <a href="/page"> elements to
    // exercise navigation/guard behavior (e.g. the unsaved-changes
    // beforeunload guard); rewriting them to next/link would defeat the
    // test. The no-html-link-for-pages rule only matters for real pages.
    files: ["tests/**"],
    rules: {
      "@next/next/no-html-link-for-pages": "off",
    },
  },
  {
    files: ["lib/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [NO_UI_FROM_LIB, NO_ETL_FROM_LIB] }],
    },
  },
  {
    files: LIB_ETL_IMPORTS_TO_FIX,
    rules: {
      "no-restricted-imports": ["error", { patterns: [NO_UI_FROM_LIB] }],
    },
  },
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "playwright-report/**",
      "test-results/**",
      "next-env.d.ts",
      // cdk/ is a standalone CDK project with its own ESLint config (ADR-008).
      "cdk/**",
    ],
  },
];

export default eslintConfig;

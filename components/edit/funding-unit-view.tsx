"use client";

/**
 * Funding Opportunities for a unit's administrators and leaders (`/edit/funding-insights`): the
 * open grants that suit their own people, soonest first, with a way to send them on. The matches
 * arrive with the page. Related work loads for the rows on screen only, because it needs a
 * person's whole profile. No scores, places or rejected matches. Design: Paul, 2027-01-01.
 */
import { ArrowUpRight, ChevronDown, CircleAlert } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { MessagePreview, copyMessage, downloadEml } from "@/components/edit/matcha-targeted-dialog";
import { DownloadMatches } from "@/components/edit/funding-download";
import {
  MatchAnswerButtons,
  type MatchFeedback,
  matchKey,
  MatchFollowUp,
  useMatchFeedback,
} from "@/components/edit/grant-match-feedback";
import { HeadshotAvatar } from "@/components/scholar/headshot-avatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { buildEml, buildMailto, MAILTO_SOFT_LIMIT, salutationSurname } from "@/lib/edit/matcha-email";
import { layOutFunderText } from "@/lib/funding/funder-text";
import { daysBetween } from "@/lib/funding/insights";
import {
  dateLine,
  emailBody,
  grantEmail,
  grantEmailParts,
  grantText,
  type EmailSender,
  type EmailWords,
} from "@/lib/funding/unit-email";
import {
  byMonth,
  forPeople,
  groupsOf,
  isFirstStep,
  isUrgent,
  SOON_DAYS,
  stepName,
  timeLeft,
  titleParts,
  type SentRow,
  type UnitGrant,
  type UnitMatch,
  type UnitPerson,
  type UnitView,
} from "@/lib/funding/unit-view";
import type { Evidence } from "@/lib/grant-match/best-people";
import type { FeedbackAccess } from "@/lib/grant-match/feedback";
import { formatDue, formatUsd } from "@/lib/match-display";
import { profilePath } from "@/lib/profile-url";

const LINK = "text-[var(--color-accent-slate)] hover:underline";
const MUTED = "text-muted-foreground text-[13px]";
const AMBER = "text-apollo-amber text-[13px]";
const FIELD = "bg-apollo-surface border-apollo-border-strong text-foreground h-10 rounded-lg border px-2.5 text-sm";
const PAGE = 25;
/** The route takes at most this many (`EVIDENCE_PEOPLE`, whose module opens the database). */
const EVIDENCE_AT_ONCE = 5;
/** People shown on a card before it is opened. */
const ROWS = 3;
/** Send starts with every strong fit ticked up to this many. */
const TICKED = 8;
const SEND = "/api/edit/funding-insights/send";
const VIEW_AS_OFF = "Answers and Send are off while you view as someone else: both are kept under your own name.";

const fmt = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, word: string) => `${fmt(n)} ${word}${n === 1 ? "" : "s"}`;
const cut = (s: string) => (s.length > 105 ? `${s.slice(0, 100).replace(/\s+\S*$/, "")} …` : s);
const sentDay = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" });

type Test = (g: UnitGrant, today: string) => boolean;
const within =
  (n: number): Test =>
  (g, today) =>
    g.due !== null && daysBetween(today, g.due) <= n;
const FUNDERS: [string, Test][] = [
  ["Federal", (g) => g.federal],
  ["Private", (g) => !g.federal],
];
/** Behind "More filters". */
const MENUS: { key: string; label: string; options: [string, Test][] }[] = [
  {
    key: "due",
    label: "Deadline",
    options: [
      ["Next 30 days", within(30)],
      ["Next 90 days", within(90)],
      ["Later", (g, t) => g.due !== null && !within(90)(g, t)],
      ["No date", (g) => g.due === null],
    ],
  },
  {
    key: "size",
    label: "Award size",
    options: [
      ["Under $100K", (g) => g.amount !== null && g.amount < 100_000],
      ["$100K to $500K", (g) => g.amount !== null && g.amount >= 100_000 && g.amount < 500_000],
      ["$500K or more", (g) => g.amount !== null && g.amount >= 500_000],
      ["Not listed", (g) => g.amount === null],
    ],
  },
];

type Draft = {
  title: string;
  grants: UnitGrant[];
  /** Due too soon to be in a person's list. */
  leftOut?: number;
  /** `opp` = the grant to look up related work for. A list has none: it gives no reasons. */
  to: { cwid: string; opp?: string; why?: string | null; on: boolean; label: string }[];
};

export function FundingUnitView({
  view,
  today,
  viewer,
  feedback,
  canSend = true,
}: {
  view: UnitView;
  today: string;
  viewer: string;
  feedback: FeedbackAccess;
  /** False turns Send off: a draft made under "View as" would be recorded under the wrong name. */
  canSend?: boolean;
}) {
  const { units, people } = view;
  const [tab, setTab] = useState<"grant" | "person" | "sent">("grant");
  const [filters, setFilters] = useState<Record<string, string>>({});
  /** Everything opened by hand, by key. */
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [draft, setDraft] = useState<Draft | null>(null);
  const [sent, setSent] = useState(view.sent);
  const fb = useMatchFeedback(feedback);
  /** Strong fits already answered when "reviewed" was clicked, left out to show the rest. Fixed then, so
   *  a row doesn't vanish on the click that answers it. */
  const [hidden, setHidden] = useState<ReadonlySet<string> | null>(null);
  const [justSent, setJustSent] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) => setOpen((o) => ({ ...o, [key]: !o[key] }));

  // A researcher may not be in the next unit or division, so changing either clears them.
  const set = (key: string, value: string) =>
    setFilters((f) => ({ ...f, ...(key === "unit" || key === "division" ? { who: "" } : {}), [key]: value }));

  const inUnit = (cwid: string) =>
    (!filters.unit || people[cwid].units.includes(units.indexOf(filters.unit))) &&
    (!filters.division || people[cwid].division === filters.division);
  const ofType = (grants: UnitGrant[], type: string | undefined) =>
    grants.filter((g) => FUNDERS.find(([l]) => l === type)?.[1](g, today) ?? true);
  const found = forPeople(view.grants, (c) => inUnit(c) && (!filters.who || c === filters.who)).filter(
    (g) =>
      (!filters.limited || g.limited) &&
      (!filters.area || g.area === filters.area) &&
      MENUS.every(({ key, options }) => options.find(([l]) => l === filters[key])?.[1](g, today) ?? true),
  );
  const anyType = hidden
    ? groupsOf(found).strong.flatMap((g) => {
        const strong = g.strong.filter((m) => !hidden.has(matchKey(m.opp, m.cwid)));
        return strong.length > 0 ? [{ ...g, strong, look: [] }] : [];
      })
    : found;
  const rows = ofType(anyType, filters.type);
  const groups = groupsOf(rows);
  const soon = groups.strong.filter((g) => isUrgent(g, today));
  const later = groups.strong.filter((g) => !isUrgent(g, today));
  // Closed, unless nothing else would show.
  const soonOpen = open.soon ?? later.length === 0;
  // Counted over every strong fit the filters show, whether or not the list is narrowed to what is left.
  const fits = groupsOf(ofType(found, filters.type)).strong.flatMap((g) => g.strong.map((m) => matchKey(m.opp, m.cwid)));
  const unanswered = fits.filter((key) => !fb.get(key));
  const active = Object.values(filters).filter(Boolean).length;

  const divisions = [...new Set(Object.values(people).flatMap((p) => p.division ?? []))].sort();
  const areas = [...new Set(view.grants.flatMap((g) => g.area ?? []))].sort();
  const researchers = [...new Set(view.grants.flatMap((g) => [...g.strong, ...g.look].map((m) => m.cwid)))]
    .filter(inUnit)
    .sort((a, b) => people[a].sort.localeCompare(people[b].sort));
  type Menu = { key: string; label: string; all?: string; options: [value: string, label: string][] };
  const same = (o: string): [string, string] => [o, o];
  const menus: Menu[] = [
    { key: "who", label: "Researcher", all: "Everyone", options: researchers.map((c) => [c, people[c].name]) },
    ...(units.length > 1 ? [{ key: "unit", label: "Unit", options: units.map(same) }] : []),
    ...(divisions.length > 1 ? [{ key: "division", label: "Division", options: divisions.map(same) }] : []),
  ];
  const moreMenus: Menu[] = [
    ...MENUS.map((m) => ({ ...m, options: m.options.map(([l]) => same(l)) })),
    { key: "area", label: "Research area", options: areas.map(same) },
  ];
  const moreActive = [...moreMenus.map((m) => m.key), "limited"].filter((k) => filters[k]).length;
  const menu = ({ key, label, all = "All", options }: Menu) => (
    <label key={key} className="text-muted-foreground flex min-w-0 flex-col gap-1.5 text-xs font-medium">
      {label}
      <select
        value={filters[key] ?? ""}
        onChange={(e) => set(key, e.target.value)}
        className={`${FIELD} w-[200px] max-w-full font-normal`}
      >
        <option value="">{all}</option>
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );

  const sendGrant = (g: UnitGrant) =>
    setDraft({
      title: "Send this grant",
      grants: [g],
      to: [
        ...g.strong.map((m) => ({ cwid: m.cwid, opp: m.opp, why: m.why, on: g.strong.length <= TICKED, label: "strong fit" })),
        ...g.look.map((m) => ({ cwid: m.cwid, opp: m.opp, why: m.why, on: false, label: "worth a look" })),
      ],
    });
  const sendList = (cwid: string, grants: UnitGrant[], leftOut: number) =>
    setDraft({ title: "Send a list", grants, leftOut, to: [{ cwid, on: true, label: "" }] });

  const list = (grants: UnitGrant[], key: string) => (
    <>
      {byMonth(open[`all ${key}`] ? grants : grants.slice(0, PAGE)).map((m) => (
        <section key={m.name} aria-label={m.name} className="mt-8 first:mt-6">
          <h2 className="mb-3 text-xl font-semibold tracking-tight">{m.name}</h2>
          <ul className="space-y-3">
            {m.grants.map((g) => (
              <GrantCard
                key={g.id}
                g={g}
                today={today}
                people={people}
                fb={fb}
                sent={sent.filter((s) => s.opportunityId === g.id && people[s.cwid])}
                open={Boolean(open[`people ${g.id}`])}
                onToggle={() => toggle(`people ${g.id}`)}
                // Everyone matched, also those left out of "not reviewed".
                onSend={canSend ? () => sendGrant(found.find((f) => f.id === g.id) ?? g) : null}
              />
            ))}
          </ul>
        </section>
      ))}
      {!open[`all ${key}`] && grants.length > PAGE ? (
        <button type="button" onClick={() => toggle(`all ${key}`)} className={`${LINK} py-4 text-sm font-medium`}>
          Show all {fmt(grants.length)} grants
        </button>
      ) : null}
    </>
  );
  const folded = (key: "look" | "broad", label: string, note: string) =>
    groups[key].length > 0 ? (
      <section aria-label={label} className="border-apollo-border-strong mt-8 border-t">
        <Fold open={Boolean(open[key])} onClick={() => toggle(key)} className="w-full py-3 font-semibold">
          {label}{" "}
          <span className={`${MUTED} ml-1 font-normal`}>
            {plural(groups[key].length, "grant")}, {note}
          </span>
        </Fold>
        {open[key] ? list(groups[key], key) : null}
      </section>
    ) : null;

  const nothing = [
    "No strong fits",
    filters.type ? ` from ${filters.type.toLowerCase()} funders` : "",
    filters.who ? ` for ${people[filters.who].name}` : "",
    moreActive || filters.unit || filters.division ? " with these filters" : active ? " right now" : " yet",
    ".",
  ].join("");

  return (
    <div className="mx-auto max-w-[1040px]">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-[1_1_320px]">
          <h1 className="text-[30px] leading-tight font-semibold tracking-tight">
            Funding opportunities for {units.length <= 3 ? units.join(", ") : `${units.length} units`}
          </h1>
          <p className={`${MUTED} mt-1`}>
            AI suggestions for full-time faculty.{" "}
            {view.read < view.total ? `${fmt(view.read)} of ${fmt(view.total)} grants compared so far. ` : ""}
            <button type="button" aria-expanded={Boolean(open.how)} onClick={() => toggle("how")} className={LINK}>
              How matching works
            </button>
          </p>
        </div>
        {view.grants.some((g) => [...g.strong, ...g.look].some((m) => m.why)) ? <DownloadMatches /> : null}
      </div>
      {open.how ? (
        <p className={`${MUTED} mt-2 max-w-[78ch]`}>
          AI reads each open grant and compares it with every full-time faculty member&rsquo;s papers, grants and
          trials. In a small check on cancer grants, judged by AI, about 6 to 9 in 10 strong fits were worth sending,
          and about 3 in 10 marked &ldquo;worth a look&rdquo;. The first people on each grant are usually the closest
          fits. Someone with no suggestion may still have a good match.
          To see every grant, use{" "}
          <Link href="/edit/funding" className={LINK}>
            Browse grants
          </Link>
          .
        </p>
      ) : null}

      <div className="border-apollo-border-strong mt-3 border-b text-sm">
        <nav aria-label="View" className="flex gap-6">
          {(
            [
              ["grant", "By grant"],
              ["person", "By person"],
              ["sent", "Sent"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-current={tab === value ? "page" : undefined}
              onClick={() => {
                setTab(value);
                setHidden(null);
              }}
              className={`py-2 ${tab === value ? "font-semibold shadow-[inset_0_-2px_var(--apollo-maroon)]" : "text-muted-foreground"}`}
            >
              {label}
            </button>
          ))}
        </nav>
      </div>

      {tab !== "sent" ? (
        <div role="group" aria-label="Filters" className="pt-5">
          <div className="flex flex-wrap items-end gap-x-6 gap-y-4">
            {FUNDERS.every(([, test]) => view.grants.some((g) => test(g, today))) ? (
              <div role="group" aria-label="Funder type" className="flex flex-col gap-1.5">
                <span aria-hidden className="text-muted-foreground text-xs font-medium">
                  Funder type
                </span>
                <div className="border-apollo-border-strong bg-apollo-surface-2 flex h-10 gap-0.5 rounded-lg border p-[3px]">
                  {["", ...FUNDERS.map(([l]) => l)].map((type) => {
                    const on = (filters.type ?? "") === type;
                    return (
                      <button
                        key={type}
                        type="button"
                        aria-pressed={on}
                        onClick={() => set("type", type)}
                        className={`rounded-md px-3 text-sm font-medium whitespace-nowrap ${on ? "bg-apollo-surface shadow-sm" : "text-muted-foreground"}`}
                      >
                        {type || "All"}
                        {tab === "grant" ? (
                          <span className="text-muted-foreground font-normal tabular-nums">
                            {" "}
                            {fmt(groupsOf(ofType(anyType, type)).strong.length)}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
            {menus.map(menu)}
            <button
              type="button"
              aria-expanded={Boolean(open.filters)}
              onClick={() => toggle("filters")}
              className={`${LINK} h-10 text-sm font-medium`}
            >
              More filters{moreActive ? ` (${moreActive})` : ""}
            </button>
            {tab === "grant" && !fb.viewAs && fits.length > 0 ? (
              <p role="status" className="text-muted-foreground flex min-h-10 items-center text-sm tabular-nums sm:ml-auto">
                {hidden || unanswered.length === 0 ? (
                  `${fmt(fits.length - unanswered.length)} of ${plural(fits.length, "strong fit")} reviewed`
                ) : (
                  <button
                    type="button"
                    title="Show only the ones not reviewed"
                    onClick={() =>
                      setHidden(
                        new Set(
                          view.grants.flatMap((g) => g.strong.map((m) => matchKey(m.opp, m.cwid))).filter((key) => fb.get(key)),
                        ),
                      )
                    }
                    className={LINK}
                  >
                    {fmt(fits.length - unanswered.length)} of {plural(fits.length, "strong fit")} reviewed
                  </button>
                )}
              </p>
            ) : null}
          </div>
          {open.filters ? (
            <div className="mt-4 flex flex-wrap items-end gap-x-6 gap-y-4">
              {moreMenus.map(menu)}
              <label className="flex h-10 items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={Boolean(filters.limited)}
                  onChange={(e) => set("limited", e.target.checked ? "1" : "")}
                  className="size-4 accent-[var(--color-accent-slate)]"
                />
                Limited submissions only
              </label>
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === "grant" ? (
        <>
          <p className="text-muted-foreground mt-4 text-sm">
            {hidden ? "Only the strong fits you hadn’t reviewed" : "Strong fits"}, soonest deadline first.{" "}
            {hidden ? (
              <button type="button" onClick={() => setHidden(null)} className={LINK}>
                Show all
              </button>
            ) : fb.viewAs ? (
              canSend ? "Answers are off while you view as someone else: nothing would be saved." : VIEW_AS_OFF
            ) : (
              "Tell us if a match is right: it is optional, and only you and the Scholars team see your answers."
            )}
          </p>
          {soon.length > 0 ? (
            <section aria-label="Closing soon" className="border-apollo-border-strong mt-4 border-y">
              <Fold
                open={soonOpen}
                onClick={() => setOpen((o) => ({ ...o, soon: !soonOpen }))}
                className="w-full py-3 font-semibold"
              >
                Closing soon{" "}
                <span className={`${MUTED} ml-1 font-normal`}>{plural(soon.length, "grant")}, due within two weeks</span>
              </Fold>
              {soonOpen ? <div className="pb-4">{list(soon, "soon")}</div> : null}
            </section>
          ) : null}
          {groups.strong.length > 0 ? (
            list(later, "strong")
          ) : (
            <div role="status" className="border-apollo-border bg-apollo-surface mt-6 rounded-xl border p-8 text-center text-sm">
              <p>{nothing}</p>
              {active ? (
                <Button type="button" variant="outline" onClick={() => setFilters({})} className="mt-3">
                  Clear filters
                </Button>
              ) : null}
            </div>
          )}
          {folded("look", "Worth a look only", "about 3 in 10 suggestions worth sending")}
          {folded("broad", "Broad calls", "open to many kinds of work")}
        </>
      ) : null}
      {tab === "person" ? (
        <ByPerson
          rows={rows}
          today={today}
          people={people}
          more={view.unmatched && !active}
          showDivision={divisions.length > 1}
          open={open}
          toggle={toggle}
          onSend={canSend ? sendList : null}
        />
      ) : null}
      {tab === "sent" ? (
        <Sent
          sent={sent}
          people={people}
          canRemove={(s) => s.by === viewer || justSent.has(s.id)}
          onRemoved={(ids) => setSent((had) => had.filter((s) => !ids.includes(s.id)))}
        />
      ) : null}

      {draft ? (
        <SendDialog
          draft={draft}
          people={people}
          trialOnly={fb.viewAs}
          onClose={() => setDraft(null)}
          onSent={(added) => {
            setSent((had) => [...added, ...had]);
            setJustSent((had) => new Set([...had, ...added.map((s) => s.id)]));
          }}
        />
      ) : null}
    </div>
  );
}

function Fold({ open, onClick, className = "", children }: { open: boolean; onClick: () => void; className?: string; children: ReactNode }) {
  return (
    <button type="button" aria-expanded={open} onClick={onClick} className={`text-left ${className}`}>
      <span aria-hidden className="text-muted-foreground inline-block w-4">
        {open ? "▾" : "▸"}
      </span>
      {children}
    </button>
  );
}

const Chip = ({ className, children }: { className: string; children: ReactNode }) => (
  <span className={`rounded-full border px-2 text-xs leading-5 ${className}`}>{children}</span>
);

const Tag = ({ children }: { children: ReactNode }) => (
  <span className="border-apollo-amber-tint-border bg-apollo-amber-tint text-apollo-amber rounded-full border px-2 text-xs leading-5 whitespace-nowrap">
    {children}
  </span>
);

const Title = ({ g, className = LINK }: { g: Pick<UnitGrant, "title" | "url">; className?: string }) =>
  g.url ? (
    <a href={g.url} target="_blank" rel="noopener noreferrer" className={className}>
      {g.title}
    </a>
  ) : (
    <>{g.title}</>
  );

const PersonLink = ({ p }: { p: UnitPerson }) => (
  <a href={profilePath(encodeURIComponent(p.slug))} className={LINK}>
    {p.name}
  </a>
);

/** Under a month's heading, so the day is enough. */
function Deadline({ g, today }: { g: UnitGrant; today: string }) {
  const big = "block text-base leading-6 font-semibold tabular-nums";
  const small = "text-muted-foreground block text-xs leading-4";
  if (g.allYear) return <b className={big}>Any time</b>;
  if (!g.due)
    return (
      <>
        <b className={big}>No date</b>
        <span className={small}>See the call</span>
      </>
    );
  const days = daysBetween(today, g.due);
  return (
    <>
      <b className={big}>
        {new Date(`${g.due}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}
      </b>
      {isFirstStep(g) ? <span className={small}>{stepName(g)}</span> : null}
      {g.dueKind === "closing" ? (
        // The day the listing closes may not be the deadline, so no days are counted.
        <span className="text-apollo-amber block text-xs leading-4">Confirm date</span>
      ) : (
        <span className={days <= SOON_DAYS ? "text-apollo-amber block text-xs leading-4 font-semibold" : small}>
          {g.forecast ? "Expected" : timeLeft(days)}
        </span>
      )}
      {g.wcmDeadline && g.wcmDeadline < g.due ? (
        <span className="text-apollo-amber block text-xs leading-4 font-semibold">
          {formatDue(g.wcmDeadline)} at Weill Cornell
        </span>
      ) : null}
    </>
  );
}

/** True once the element has been on screen. Without an observer (tests), at once. */
function useSeen(): [React.RefObject<HTMLLIElement | null>, boolean] {
  const ref = useRef<HTMLLIElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !ref.current) return;
    if (typeof IntersectionObserver === "undefined") return setSeen(true);
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setSeen(true), { rootMargin: "200px" });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen];
}

/** A person's related work. A failed request is not an empty answer: "stale" means the page's view
 *  or sign-in has ended, so asking again can't help. Undefined while loading. */
type Related = Evidence[] | "failed" | "stale";

/** Related work for the people on screen, a few at a time, and a way to ask again for what failed. */
function useEvidence(matches: UnitMatch[], seen: boolean, query = ""): [Record<string, Related>, () => void] {
  const [evidence, setEvidence] = useState<Record<string, Related>>({});
  const waiting = seen ? matches.filter((m) => !m.why && !evidence[m.cwid]) : [];
  const opp = waiting[0]?.opp ?? "";
  // One batch at a time; saving it changes this and starts the next.
  const batch = waiting
    .filter((m) => m.opp === opp)
    .slice(0, EVIDENCE_AT_ONCE)
    .map((m) => m.cwid)
    .join(",");
  useEffect(() => {
    if (!batch) return;
    let gone = false;
    // Someone with nothing found gets an empty list, so nobody is asked for twice.
    const save = (result: (cwid: string) => Related) =>
      gone || setEvidence((had) => ({ ...had, ...Object.fromEntries(batch.split(",").map((c) => [c, result(c)])) }));
    fetch(`/api/edit/funding-insights/evidence?opp=${encodeURIComponent(opp)}&cwids=${batch}${query}`, { cache: "no-store" })
      .then(async (r) => {
        // "View as" ended in another tab, or the sign-in did.
        if (r.status === 401 || r.status === 403) return save(() => "stale");
        if (!r.ok) throw new Error(String(r.status));
        const found = ((await r.json()) as { evidence: Record<string, Evidence[]> }).evidence;
        save((c) => found[c] ?? []);
      })
      .catch((err) => {
        console.warn("Related work didn't load", err);
        save(() => "failed");
      });
    return () => {
      gone = true;
    };
  }, [batch, opp, query]);
  const retry = () => setEvidence((had) => Object.fromEntries(Object.entries(had).filter(([, e]) => e !== "failed")));
  return [evidence, retry];
}

const InlineButton = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button type="button" onClick={onClick} className={`${LINK} font-medium`}>
    {children}
  </button>
);

/** What to say when related work didn't arrive. */
type NotLoadedWhy = "failed" | "stale";
const NotLoaded = ({ why, retry }: { why: NotLoadedWhy; retry: () => void }) =>
  why === "stale" ? (
    <>
      Related work didn&rsquo;t load: your view or sign-in has changed.{" "}
      <InlineButton onClick={() => window.location.reload()}>Reload the page</InlineButton>
    </>
  ) : (
    <>
      Related work didn&rsquo;t load. <InlineButton onClick={retry}>Try again</InlineButton>
    </>
  );

/** A few people on a card. Their related work loads once the first of them is on screen. */
function PersonRows({
  matches,
  strong,
  people,
  fb,
  leftOut,
  onLeftOut,
  attempt,
  onNotLoaded,
}: {
  matches: UnitMatch[];
  strong: ReadonlySet<UnitMatch>;
  fb: MatchFeedback;
  /** "Worth a look" people we found nothing for. The card keeps them, so closing it forgets nobody. */
  leftOut: ReadonlySet<string>;
  onLeftOut: (cwids: string[]) => void;
  /** Goes up when the card's "Try again" is clicked. */
  attempt: number;
  /** Why related work is missing here, or null. The card says it once for all its rows. */
  onNotLoaded: (first: string, why: NotLoadedWhy | null) => void;
  people: Record<string, UnitPerson>;
}) {
  const [ref, seen] = useSeen();
  const [evidence, retry] = useEvidence(matches.filter((m) => !leftOut.has(m.cwid)), seen);
  // Nothing on this page would say why they are here.
  const nothing = matches.filter((m) => !strong.has(m) && !m.why && evidence[m.cwid]?.length === 0).map((m) => m.cwid);
  const left = nothing.join(",");
  useEffect(() => {
    if (left) onLeftOut(left.split(","));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left]);
  useEffect(() => {
    if (attempt > 0) retry();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);
  const reasons = Object.values(evidence);
  const why = (["stale", "failed"] as const).find((w) => reasons.includes(w)) ?? null;
  const first = matches[0].cwid;
  useEffect(() => {
    onNotLoaded(first, why);
    // Rows that are closed have nothing to say.
    return () => onNotLoaded(first, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first, why]);
  return matches.filter((m) => !leftOut.has(m.cwid) && !nothing.includes(m.cwid)).map((m, i) => {
    const related = evidence[m.cwid];
    const row = { fb, opp: m.opp, cwid: m.cwid, name: people[m.cwid].name };
    return (
      <li key={m.cwid} ref={i === 0 ? ref : undefined} className="border-apollo-border border-t py-2.5">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <div className="min-w-0 flex-[1_1_320px]">
        <p className="text-sm font-semibold">
          <PersonLink p={people[m.cwid]} />
          {strong.has(m) ? null : <span className="text-muted-foreground ml-2 text-xs font-normal">Worth a look</span>}
        </p>
        <p className={`${MUTED} mt-0.5`}>
          {m.why ??
            (related === undefined ? (
              "Loading related work…"
            ) : typeof related === "string" ? (
              "Related work not loaded"
            ) : related[0] ? (
              `${related[0].kind}: ${cut(related[0].title)}`
            ) : (
              "No closely related work found"
            ))}
        </p>
        {m.flag ? (
          <p className="border-apollo-amber-tint-border bg-apollo-amber-tint text-apollo-amber mt-1.5 inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium">
            <CircleAlert aria-hidden className="size-3 shrink-0" />
            {m.flag}
          </p>
        ) : null}
          </div>
          <MatchAnswerButtons {...row} />
        </div>
        <MatchFollowUp {...row} />
      </li>
    );
  });
}

/** A link out, always in a new tab. */
const Out = ({ href, className = LINK, children }: { href: string; className?: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
    {children}
    <ArrowUpRight aria-hidden className="ml-0.5 inline size-3.5 align-[-2px]" />
    <span className="sr-only"> (opens in a new tab)</span>
  </a>
);

/** From the public grant route, which leaves out Weill Cornell's own limits: those came with the page. */
type FunderDetails = {
  synopsis: string | null;
  eligibilityRaw: string | null;
  numberOfAwards: number | null;
  estimatedFunding: number | null;
  awardCeiling: number | null;
  awardFloor: number | null;
  openDate: string | null;
  lastConfirmed: string | null;
};

const FunderText = ({ blocks }: { blocks: ReturnType<typeof layOutFunderText> }) => (
  <div className="mt-2 space-y-3 text-sm leading-relaxed [overflow-wrap:anywhere]">
    {blocks.map((b, i) =>
      "items" in b ? (
        // An "ol" keeps the funder's own "(1)".
        <ul key={i} className={`space-y-1.5 ${b.type === "ul" ? "list-disc pl-5" : "pl-2"}`}>
          {b.items.map((t, n) => (
            <li key={n}>{t}</li>
          ))}
        </ul>
      ) : b.type === "h" ? (
        <h4 key={i} className="text-muted-foreground text-[13px] font-semibold">
          {b.text}
        </h4>
      ) : (
        <p key={i} className="text-pretty">
          {b.text}
        </p>
      ),
    )}
  </div>
);

/** One grant in full: who fits and their related work, then the funder's own words. Mockup approved 2027-01-01. */
function GrantDetails({ g, title, people }: { g: UnitGrant; title: string; people: Record<string, UnitPerson> }) {
  const strong = g.strong.length > 0;
  const all = strong ? g.strong : g.look;
  const [everyone, setEveryone] = useState(false);
  const shown = everyone ? all : all.slice(0, ROWS);
  // `why: null` asks for everyone's work, also where we wrote a reason.
  const [evidence, retry] = useEvidence(shown.map((m) => ({ ...m, why: null })), true, "&for=email");
  const notLoaded = (["stale", "failed"] as const).find((w) => shown.some((m) => evidence[m.cwid] === w));
  const [funder, setFunder] = useState<FunderDetails | "failed" | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let gone = false;
    fetch(`/api/opportunities/${encodeURIComponent(g.id)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const row = (await r.json()) as FunderDetails;
        if (!gone) setFunder(row);
      })
      .catch((err) => {
        console.warn("The funder's text didn't load", err);
        if (!gone) setFunder("failed");
      });
    return () => {
      gone = true;
    };
  }, [g.id, attempt]);
  const f = typeof funder === "string" ? null : funder;
  const facts = (
    [
      ["Awards expected", f?.numberOfAwards && fmt(f.numberOfAwards)],
      ["Total funding", f?.estimatedFunding && formatUsd(f.estimatedFunding)],
      ["Largest award", f?.awardCeiling && formatUsd(f.awardCeiling)],
      ["Smallest award", f?.awardFloor && formatUsd(f.awardFloor)],
      ["Opened", formatDue(f?.openDate ?? null)],
      ["Checked on the funder’s page", formatDue(f?.lastConfirmed ?? null)],
    ] as const
  ).filter(([, v]) => v);
  const who = f?.eligibilityRaw ? <FunderText blocks={layOutFunderText(f.eligibilityRaw)} /> : null;
  const more = all.length - ROWS;
  const h3 = "text-sm font-semibold";
  return (
    <>
      <div className="border-apollo-border border-b py-4 pr-12 pl-4 sm:pl-6">
        <DialogTitle className="leading-snug text-pretty [overflow-wrap:anywhere]">{title}</DialogTitle>
        <DialogDescription className="mt-1 text-[13px]">
          {g.sponsor} · {dateLine(g)}
          {g.wcmDeadline && (!g.due || g.wcmDeadline < g.due) ? (
            <b className="text-apollo-amber"> · {formatDue(g.wcmDeadline)} at Weill Cornell</b>
          ) : null}
        </DialogDescription>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
        <h3 className={h3}>{strong ? "Strong fits" : "Worth a look"} and their related work</h3>
        {notLoaded ? (
          <p role="alert" className={`${AMBER} mt-2`}>
            <NotLoaded why={notLoaded} retry={retry} />
          </p>
        ) : null}
        <ul aria-label="People and their related work">
          {shown.map((m) => {
            const related = evidence[m.cwid];
            return (
              <li key={m.cwid} className="border-apollo-border flex gap-3 border-b py-3.5">
                <HeadshotAvatar cwid={m.cwid} preferredName={people[m.cwid].name} size="roster" />
                <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <p className="text-sm font-semibold">
                    <PersonLink p={people[m.cwid]} />
                  </p>
                  {m.why ? <p className={`${MUTED} mt-0.5`}>{m.why}</p> : null}
                  {m.flag ? <p className={`${AMBER} mt-0.5`}>{m.flag}</p> : null}
                  {related === undefined || typeof related === "string" || related.length === 0 ? (
                    <p className={`${MUTED} mt-1`}>
                      {related === undefined
                        ? "Loading related work…"
                        : typeof related === "string"
                          ? "Related work not loaded"
                          : "No closely related work found"}
                    </p>
                  ) : (
                    <ul className="border-apollo-slate-tint-border mt-1.5 space-y-2 border-l-2 pl-3 text-[13px]">
                      {related.map((w) => (
                        <li key={`${w.kind} ${w.title}`} className="sm:grid sm:grid-cols-[84px_minmax(0,1fr)]">
                          <span className="text-muted-foreground">{w.kind}</span>
                          <div>
                            {w.href ? <Out href={w.href}>{w.title}</Out> : w.title}
                            {w.ref ? <span className="text-muted-foreground block text-xs">{w.ref}</span> : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        {more > 0 ? (
          <button
            type="button"
            aria-expanded={everyone}
            onClick={() => setEveryone(!everyone)}
            className={`${LINK} mt-1 min-h-9 text-[13px] font-medium`}
          >
            {everyone ? "Show fewer" : strong ? `Show ${plural(more, "more strong fit")}` : `Show ${fmt(more)} more worth a look`}
          </button>
        ) : null}
        <h3 className={`${h3} mt-6`}>What the funder says</h3>
        {funder === null ? (
          <p className={`${MUTED} mt-2`}>Loading…</p>
        ) : funder === "failed" ? (
          <p role="alert" className={`${AMBER} mt-2`}>
            The funder&rsquo;s text didn&rsquo;t load.{" "}
            <InlineButton
              onClick={() => {
                setFunder(null);
                setAttempt((n) => n + 1);
              }}
            >
              Try again
            </InlineButton>
          </p>
        ) : funder.synopsis ? (
          <FunderText blocks={layOutFunderText(funder.synopsis, g.title, g.sponsor)} />
        ) : (
          <p className={`${MUTED} mt-2`}>We have no text from the funder. See the call.</p>
        )}
        {who && g.federal ? (
          // Long and mostly standard on federal grants.
          <details className="mt-6">
            <summary className={`${h3} cursor-pointer text-[var(--color-accent-slate)]`}>Who can apply, in the funder&rsquo;s words</summary>
            {who}
          </details>
        ) : who ? (
          <>
            <h3 className={`${h3} mt-6`}>Who can apply, in the funder&rsquo;s words</h3>
            {who}
          </>
        ) : null}
        {facts.length > 0 ? (
          <dl className="border-apollo-border mt-6 flex flex-wrap gap-x-8 gap-y-3 border-t pt-4 text-sm">
            {facts.map(([label, value]) => (
              <div key={label}>
                <dt className="text-muted-foreground text-xs">{label}</dt>
                <dd className="font-semibold">{value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
      {g.url ? (
        <div className="border-apollo-border border-t px-4 py-3 sm:px-6">
          <Button asChild variant="outline" size="sm">
            <Out href={g.url} className="">
              Open the funder&rsquo;s page
            </Out>
          </Button>
        </div>
      ) : null}
    </>
  );
}

function GrantCard({
  g,
  today,
  people,
  fb,
  sent,
  open,
  onToggle,
  onSend,
}: {
  g: UnitGrant;
  today: string;
  people: Record<string, UnitPerson>;
  fb: MatchFeedback;
  sent: SentRow[];
  open: boolean;
  onToggle: () => void;
  /** Null while Send is off. */
  onSend: (() => void) | null;
}) {
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  /** By the first person of each group of rows. */
  const [notLoaded, setNotLoaded] = useState<Record<string, NotLoadedWhy | null>>({});
  const [attempt, setAttempt] = useState(0);
  const why = (["stale", "failed"] as const).find((w) => Object.values(notLoaded).includes(w));
  const { title, tags } = titleParts(g.title);
  // Only a grant with no strong fit shows its weaker ones before it is opened.
  const first = (g.strong.length > 0 ? g.strong : g.look).slice(0, ROWS);
  const rest = [...g.strong, ...g.look].filter((m) => !first.includes(m));
  const strong = new Set(g.strong);
  const restStrong = rest.filter((m) => strong.has(m)).length;
  const more = [
    ...(restStrong ? [`${restStrong} more strong ${restStrong === 1 ? "fit" : "fits"}`] : []),
    ...(rest.length > restStrong ? [`${rest.length - restStrong} more worth a look`] : []),
  ].join(" and ");
  const shown = [first];
  if (open) for (let i = 0; i < rest.length; i += EVIDENCE_AT_ONCE) shown.push(rest.slice(i, i + EVIDENCE_AT_ONCE));
  const out = g.look.filter((m) => leftOut.has(m.cwid)).length;
  const limits = [
    g.wcmLimit && `Weill Cornell limit: ${g.wcmLimit}`,
    g.wcmDeadline && `Weill Cornell's own deadline: ${formatDue(g.wcmDeadline)}`,
  ].filter(Boolean);
  return (
    <li className="border-apollo-border bg-apollo-surface grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-3 rounded-xl border px-4 pt-4 pb-3 sm:grid-cols-[88px_minmax(0,1fr)_auto] sm:px-6">
      <div>
        <Deadline g={g} today={today} />
      </div>
      <div className="col-span-2 row-start-2 [overflow-wrap:anywhere] sm:col-span-1 sm:row-start-auto">
        <h3 className="text-lg leading-snug font-semibold tracking-tight text-pretty">
          <Title g={{ title, url: g.url }} className="hover:underline" />
        </h3>
        <div className={`${MUTED} mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1.5`}>
          <span>{g.sponsor}</span>
          {g.federal ? (
            <Chip className="border-apollo-slate-tint-border bg-apollo-slate-tint text-apollo-slate font-medium">Federal</Chip>
          ) : (
            <Chip className="border-apollo-border-strong text-apollo-ink-2 font-medium">Private</Chip>
          )}
          {tags.map((t) => (
            <Chip key={t} className="border-apollo-border-strong bg-apollo-surface-2 text-apollo-ink-2">
              {t}
            </Chip>
          ))}
          {g.limited ? <Tag>Limited submission</Tag> : null}
          {g.forecast ? <Tag>Not open yet</Tag> : null}
        </div>
        <p className="mt-2.5 max-w-[72ch] text-sm leading-relaxed text-pretty">{g.about}</p>
        <p className={`${MUTED} mt-2`}>
          {g.amount === null ? "Amount not listed" : `Up to ${formatUsd(g.amount)}`}
          {" · "}
          {g.who ? (
            <span className={g.checkWho ? "text-apollo-amber" : undefined}>
              {g.checkWho ? "Check eligibility" : "Who can apply"}: {g.who}
            </span>
          ) : (
            "Eligibility not listed. See the call."
          )}
        </p>
        {limits.length > 0 ? <p className={AMBER}>{limits.join(". ")}</p> : null}
        {g.also.map((a) => (
          <p key={a.label} className={MUTED}>
            Also offered as <Title g={{ title: a.label, url: a.url }} />
            {a.due ? `, ${formatDue(a.due)}` : ""}
          </p>
        ))}
        {[true, false].map((emailed) => {
          const these = sent.filter((s) => s.emailed === emailed);
          return these.length > 0 ? (
            <p key={String(emailed)} className={MUTED}>
              {emailed ? "✓ Sent to" : "Draft for"}{" "}
              {these.map((s) => `${people[s.cwid].name} (${sentDay(s.at)})`).join(", ")}
            </p>
          ) : null;
        })}
      </div>
      <div className="col-start-2 row-start-1 flex items-start gap-2 sm:col-start-auto sm:row-start-auto">
        <Dialog>
          <DialogTrigger asChild>
            <Button type="button" variant="outline" size="sm" aria-label={`Details of ${g.title}`}>
              Details
            </Button>
          </DialogTrigger>
          <DialogContent
            className="flex max-h-[88vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[680px]"
            // Otherwise it starts on "Show more", halfway down.
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              (e.currentTarget as HTMLElement).focus();
            }}
          >
            <GrantDetails g={g} title={title} people={people} />
          </DialogContent>
        </Dialog>
        <Button type="button" variant="outline" size="sm" disabled={!onSend} onClick={() => onSend?.()} aria-label={`Send ${g.title}`}>
          Send
        </Button>
      </div>
      <div className="col-span-2 row-start-3 sm:col-start-2 sm:row-start-auto">
        {why ? (
          <p role="alert" className={`${AMBER} border-apollo-border border-t py-2`}>
            <NotLoaded why={why} retry={() => setAttempt((n) => n + 1)} />
          </p>
        ) : null}
        <ul aria-label="People">
          {shown.map((matches) => (
            <PersonRows
              key={matches[0].cwid}
              matches={matches}
              strong={strong}
              people={people}
              fb={fb}
              leftOut={leftOut}
              onLeftOut={(cwids) => setLeftOut((had) => new Set([...had, ...cwids]))}
              attempt={attempt}
              onNotLoaded={(first, w) => setNotLoaded((had) => ({ ...had, [first]: w }))}
            />
          ))}
        </ul>
        {out > 0 ? (
          <p className={`${MUTED} border-apollo-border border-t py-2`}>
            {out === 1 ? "1 person" : `${fmt(out)} people`} worth a look left out: we found no closely
            related work.
          </p>
        ) : null}
        {more ? (
          <div className="border-apollo-border border-t pt-1">
            <button
              type="button"
              aria-expanded={open}
              onClick={onToggle}
              className={`${LINK} inline-flex min-h-9 items-center gap-1.5 text-left text-[13px] font-medium`}
            >
              <ChevronDown aria-hidden className={`size-3.5 shrink-0 ${open ? "rotate-180" : ""}`} />
              {open ? "Show fewer" : `Show ${more}`}
            </button>
          </div>
        ) : null}
      </div>
    </li>
  );
}

function ByPerson({
  rows,
  today,
  people,
  more,
  showDivision,
  open,
  toggle,
  onSend,
}: {
  rows: UnitGrant[];
  today: string;
  people: Record<string, UnitPerson>;
  more: boolean;
  showDivision: boolean;
  open: Record<string, boolean>;
  toggle: (key: string) => void;
  /** Null while Send is off. */
  onSend: ((cwid: string, grants: UnitGrant[], leftOut: number) => void) | null;
}) {
  const by = new Map<string, { strong: UnitGrant[]; look: UnitGrant[] }>();
  for (const g of rows)
    for (const mark of ["strong", "look"] as const)
      for (const m of g[mark]) {
        const had = by.get(m.cwid) ?? { strong: [], look: [] };
        had[mark].push(g);
        by.set(m.cwid, had);
      }
  const cwids = [...by.keys()].sort((a, b) => people[a].sort.localeCompare(people[b].sort));
  const shown = open["all people"] ? cwids : cwids.slice(0, PAGE);
  const later = (grants: UnitGrant[]) => grants.filter((g) => !isUrgent(g, today));
  return (
    <section aria-label="By person">
      <p className={`${MUTED} my-3`}>
        Showing {fmt(shown.length)} of {fmt(cwids.length)}, by last name.
        {more ? " Some full-time faculty have no suggestion yet." : ""}
        {onSend ? "" : ` ${VIEW_AS_OFF}`}
      </p>
      <ul>
        {shown.map((c) => {
          const mine = by.get(c)!;
          const pick = [later(mine.strong), later(mine.look), mine.strong, mine.look].find((l) => l.length > 0)!;
          const counted = mine.strong.includes(pick[0]) ? mine.strong : [...mine.strong, ...mine.look];
          return (
            <li key={c} className="border-apollo-border flex justify-between gap-4 border-t py-4">
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <h2 className="text-[15px] font-semibold">
                  <PersonLink p={people[c]} />
                </h2>
                {showDivision && people[c].division ? <p className={MUTED}>{people[c].division}</p> : null}
                {(["strong", "look"] as const).map((mark) => {
                  const key = `${mark} of ${c}`;
                  if (mine[mark].length === 0) return null;
                  return (
                    <div key={mark} className="mt-1">
                      <Fold open={Boolean(open[key])} onClick={() => toggle(key)} className={mark === "strong" ? "text-sm" : MUTED}>
                        {mark === "strong" ? plural(mine.strong.length, "strong fit") : `${fmt(mine.look.length)} worth a look`}
                      </Fold>
                      {open[key] ? (
                        <ul className="space-y-1 pl-4 text-sm">
                          {mine[mark].map((g) => (
                            <li key={g.id}>
                              <Title g={g} /> <span className={MUTED}>· {dateLine(g)}</span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!onSend}
                onClick={() => onSend?.(c, pick, counted.length - pick.length)}
                aria-label={`Send ${people[c].name} a list`}
              >
                Send list
              </Button>
            </li>
          );
        })}
      </ul>
      {shown.length < cwids.length ? (
        <button type="button" onClick={() => toggle("all people")} className={`${LINK} py-3 text-sm`}>
          Show all {fmt(cwids.length)}
        </button>
      ) : null}
    </section>
  );
}

function Sent({
  sent,
  people,
  canRemove,
  onRemoved,
}: {
  sent: SentRow[];
  people: Record<string, UnitPerson>;
  canRemove: (s: SentRow) => boolean;
  onRemoved: (ids: string[]) => void;
}) {
  const [failed, setFailed] = useState(false);
  if (sent.length === 0)
    return (
      <p className={`${MUTED} mt-4`}>
        Nothing sent yet. Grants you send are listed here for everyone who can see these faculty on this page, so
        nobody sends the same one twice.
      </p>
    );
  // One email is one entry: its rows share a sender and a time.
  const emails = new Map<string, SentRow[]>();
  for (const s of sent) emails.set(`${s.by} ${s.at}`, [...(emails.get(`${s.by} ${s.at}`) ?? []), s]);
  const remove = (ids: string[]) => {
    setFailed(false);
    fetch(SEND, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids }) })
      .then((r) => (r.ok ? onRemoved(ids) : setFailed(true)))
      .catch(() => setFailed(true));
  };
  return (
    <section aria-label="Sent">
      <p className={`${MUTED} my-3`}>
        A draft was opened, downloaded or copied; only its writer knows if it was sent. Remove any you didn&rsquo;t send.
      </p>
      {failed ? (
        <p role="alert" className={AMBER}>
          That didn&rsquo;t work. Please try again.
        </p>
      ) : null}
      <ul>
        {[...emails].map(([key, rows]) => (
          <li key={key} className="border-apollo-border flex justify-between gap-4 border-t py-4">
            <div className="min-w-0 text-sm [overflow-wrap:anywhere]">
              <p className={MUTED}>
                {rows[0].emailed ? "Sent from Scholars" : "Draft"} · {sentDay(rows[0].at)} · by{" "}
                {rows[0].byName ?? "name not found"}
              </p>
              <ul className="font-semibold">
                {[...new Map(rows.map((r) => [r.opportunityId, r.title]))].map(([id, title]) => (
                  <li key={id}>{title}</li>
                ))}
              </ul>
              <p>To {[...new Set(rows.map((r) => people[r.cwid].name))].join(", ")}</p>
            </div>
            {rows.every(canRemove) ? (
              <button
                type="button"
                onClick={() => remove(rows.map((r) => r.id))}
                aria-label={`Remove what was sent to ${people[rows[0].cwid].name}`}
                className={`${LINK} shrink-0 self-start text-[13px]`}
              >
                Remove
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

type SendReply = {
  contacts: { cwid: string; email: string }[];
  missing: { cwid: string; name: string }[];
  sender: { email: string | null };
  sent: Omit<SentRow, "title">[];
};

const Words = ({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) => (
  <textarea
    aria-label={label}
    value={value}
    onChange={(e) => onChange(e.target.value)}
    className="border-apollo-border-strong text-foreground block h-40 w-full rounded-md border p-2.5 text-sm"
  />
);

/** The email as Scholars sends it, in a frame so neither page's styles reach the other. */
function EmailFrame({ html, subject }: { html: string; subject: string }) {
  const [height, setHeight] = useState(600);
  return (
    <>
      <p className="text-sm">
        <span className={MUTED}>Subject:</span> {subject}
      </p>
      <iframe
        title="The email"
        // No scripts. Links open in a new tab.
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        srcDoc={html.replace("<head>", '<head><base target="_blank">')}
        // 0 when it loads out of sight.
        onLoad={(e) => setHeight(e.currentTarget.contentDocument?.documentElement.scrollHeight || 600)}
        style={{ height }}
        className="border-apollo-border w-full rounded-md border"
      />
    </>
  );
}

/** One message: to one person, or to a group who don't see each other's names. */
function Message({
  name,
  cwids,
  grants,
  email,
  senderName,
  ready,
  canSend,
  trialOnly,
  onSent,
  onOpened,
}: {
  /** The reader, or null for a group. */
  name: string | null;
  cwids: string[];
  grants: UnitGrant[];
  email: EmailWords;
  /** For the foot of an email from Scholars. */
  senderName: string;
  ready: boolean;
  /** This person may try sending from Scholars. It goes to them, as a test. */
  canSend: boolean;
  /** Under "View as": no drafts, only the trial. */
  trialOnly: boolean;
  onSent: (rows: SentRow[]) => void;
  onOpened: () => void;
}) {
  const [edited, setEdited] = useState<Partial<EmailWords>>({});
  const [editing, setEditing] = useState(false);
  const [state, setState] = useState<"idle" | "busy" | "opened" | "downloaded" | "copied" | "sent" | "failed">("idle");
  const [recorded, setRecorded] = useState<{ key: string; reply: SendReply } | null>(null);
  const words = { ...email, ...edited };
  const body = emailBody(words, grants);
  const key = [...cwids].sort().join();
  const reply = recorded?.key === key ? recorded.reply : null;
  // Mail apps cut long links short, so a long message is copied instead. A group's addresses
  // aren't known yet: about 30 characters each.
  const bcc = name ? [] : cwids.map(() => "x".repeat(30));
  const tooLong = buildMailto({ bcc, subject: email.subject, body }).length > MAILTO_SOFT_LIMIT;

  /** Records who it is for and gets the addresses, once for the same people. With `message`,
   *  Scholars sends it too. */
  async function record(message?: EmailWords): Promise<SendReply> {
    if (reply && !message) return reply;
    const r = await fetch(SEND, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ opportunityIds: grants.map((g) => g.id), cwids, message }),
    });
    if (!r.ok) throw new Error(String(r.status));
    const got = (await r.json()) as SendReply;
    const titles = new Map(grants.map((g) => [g.id, g.title]));
    onSent(got.sent.map((s) => ({ ...s, title: titles.get(s.opportunityId) ?? "" })));
    setRecorded({ key, reply: got });
    return got;
  }

  async function act(done: "opened" | "downloaded" | "copied" | "sent") {
    setState("busy");
    try {
      // Before the request: the browser allows a copy only right after the click.
      if (done === "copied" || (done === "opened" && tooLong)) await copyMessage(body);
      const { contacts, missing, sender } = await record(done === "sent" ? words : undefined);
      const emails = contacts.map((c) => c.email);
      if (emails.length > 0 && done === "opened")
        window.location.href = buildMailto({
          to: emails.length === 1 ? emails[0] : sender.email,
          bcc: emails.length === 1 ? [] : emails,
          subject: email.subject,
          body: tooLong ? "" : body,
        });
      if (emails.length > 0 && done === "downloaded")
        downloadEml(
          `Draft to ${salutationSurname(name ?? "") || "colleague"}.eml`,
          buildEml({ to: emails[0], subject: email.subject, body }),
        );
      setState(done);
      if (done === "opened" && missing.length === 0) onOpened();
    } catch (err) {
      console.warn("Send didn't work", err);
      setState("failed");
    }
  }

  const off = !ready || state === "busy";
  const nobody = reply !== null && reply.contacts.length === 0;
  return (
    <section
      aria-label={name ? `Message to ${name}` : "Group message"}
      className="border-apollo-border flex flex-col gap-2.5 rounded-md border p-3 [overflow-wrap:anywhere]"
    >
      {name ? (
        <p className="text-sm font-semibold">
          {name} {reply?.contacts[0] ? <span className={`${MUTED} font-normal`}>{reply.contacts[0].email}</span> : null}
        </p>
      ) : null}
      {editing ? (
        <>
          <Words label="Before the grant" value={words.before} onChange={(before) => setEdited({ ...edited, before })} />
          <MessagePreview body={grantText(grants)} />
          <Words label="After the grant" value={words.after} onChange={(after) => setEdited({ ...edited, after })} />
        </>
      ) : ready && canSend ? (
        <EmailFrame html={grantEmailParts(words, grants, senderName).html} subject={words.subject} />
      ) : ready ? (
        <MessagePreview body={body} />
      ) : (
        <p role="status" className={MUTED}>
          Writing the message…
        </p>
      )}
      {reply && reply.missing.length > 0 ? (
        <p role="status" className={AMBER}>
          We have no email address for {reply.missing.map((m) => m.name).join(", ")}, so nothing was recorded for them.
        </p>
      ) : null}
      {tooLong && !nobody && !trialOnly ? (
        <p className={MUTED}>Too long to open directly, so it is copied: paste it into the email.</p>
      ) : null}
      {canSend && !nobody ? (
        <p className={MUTED}>Send from Scholars is a test: the email goes to you, not to {name}.</p>
      ) : null}
      {nobody ? null : (
        <div className="flex flex-wrap items-center gap-2">
          {canSend ? (
            <Button type="button" variant="apollo" size="sm" disabled={off || state === "sent"} onClick={() => act("sent")}>
              Send from Scholars
            </Button>
          ) : null}
          {trialOnly ? null : (
            <Button
              type="button"
              variant={canSend ? "outline" : "apollo"}
              size="sm"
              disabled={off}
              onClick={() => act("opened")}
            >
              {tooLong ? "Copy message and open my email" : "Open in my email"}
            </Button>
          )}
          {name && !trialOnly ? (
            <Button type="button" variant="outline" size="sm" disabled={off} onClick={() => act("downloaded")}>
              Download draft
            </Button>
          ) : null}
          {trialOnly ? null : (
            <Button type="button" variant="outline" size="sm" disabled={off} onClick={() => act("copied")}>
              Copy
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" disabled={off} onClick={() => setEditing(!editing)}>
            {editing ? "Preview" : "Edit"}
          </Button>
          {state === "failed" ? (
            <span role="alert" className={AMBER}>
              That didn&rsquo;t work. Please try again.
            </span>
          ) : state === "copied" ? (
            <span role="status" className={MUTED}>
              Copied. Pasting into Outlook keeps the bullets and bold.
            </span>
          ) : state === "sent" ? (
            <span role="status" className={MUTED}>
              ✓ Sent to you, not to {name}.
            </span>
          ) : state === "opened" || state === "downloaded" ? (
            <span role="status" className={MUTED}>
              ✓ {state === "opened" ? "Opened" : "Downloaded"}
            </span>
          ) : null}
        </div>
      )}
    </section>
  );
}

function SendDialog({
  draft,
  people,
  trialOnly,
  onClose,
  onSent,
}: {
  draft: Draft;
  people: Record<string, UnitPerson>;
  trialOnly: boolean;
  onClose: () => void;
  onSent: (rows: SentRow[]) => void;
}) {
  const { grants } = draft;
  const [to, setTo] = useState(() => new Set(draft.to.filter((t) => t.on).map((t) => t.cwid)));
  const [group, setGroup] = useState(false);
  /** Undefined while loading. Null leaves the sign-off for them to fill in. */
  const [sender, setSender] = useState<EmailSender | null>();
  const [canSend, setCanSend] = useState(false);
  useEffect(() => {
    fetch(SEND, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const me = (await r.json()) as { sender: EmailSender; canSend: boolean };
        setSender(me.sender);
        setCanSend(me.canSend);
      })
      .catch((err) => {
        console.warn("Your name didn't load", err);
        setSender(null);
      });
  }, []);

  const tooMany = to.size > 50;
  const asGroup = group && to.size > 1;
  // The message names their work under our written reason, so it is loaded for everyone.
  const [evidence, retry] = useEvidence(
    draft.to.flatMap((t) => (t.opp && to.has(t.cwid) ? [{ cwid: t.cwid, opp: t.opp, why: null, flag: null }] : [])),
    !asGroup && !tooMany,
    "&for=email",
  );
  const shared = { grants, onSent, trialOnly, senderName: sender?.name ?? "" };

  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-2xl">
        <DialogTitle>{draft.title}</DialogTitle>
        <DialogDescription>
          {trialOnly
            ? "Drafts are off while you view as someone else. Send from Scholars is a test: it goes to you."
            : "Messages open in your own email. Scholars records who each one was for."}
        </DialogDescription>
        {draft.to.length > 1 ? (
          <ul aria-label="Who gets it" className="text-sm">
            {draft.to.map((t) => (
              <li key={t.cwid}>
                <label className="flex items-center gap-2 py-0.5">
                  <input
                    type="checkbox"
                    checked={to.has(t.cwid)}
                    onChange={(e) => {
                      const next = new Set(to);
                      if (e.target.checked) next.add(t.cwid);
                      else next.delete(t.cwid);
                      setTo(next);
                    }}
                    className="size-4 accent-[var(--color-accent-slate)]"
                  />
                  {people[t.cwid].name} <span className={MUTED}>{t.label}</span>
                </label>
              </li>
            ))}
          </ul>
        ) : null}
        {to.size > 1 && !trialOnly ? (
          <fieldset className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
            <legend className="sr-only">How to send it</legend>
            {[false, true].map((g) => (
              <label key={String(g)} className="flex items-center gap-2">
                <input
                  type="radio"
                  name="funding-send-as"
                  checked={group === g}
                  onChange={() => setGroup(g)}
                  className="size-4 accent-[var(--color-accent-slate)]"
                />
                {g ? "One group message; they won’t see each other’s names" : "A message to each person"}
              </label>
            ))}
          </fieldset>
        ) : null}
        {draft.leftOut ? (
          <p className={MUTED}>
            {plural(draft.leftOut, "grant")} due within two weeks {draft.leftOut === 1 ? "is" : "are"} left out.
          </p>
        ) : null}
        {to.size === 0 ? <p className={MUTED}>Choose who gets it.</p> : null}
        {tooMany ? <p className={AMBER}>Choose at most 50 people.</p> : null}
        {/* Hidden, not removed: unticking someone or switching keeps an edit and what was recorded. */}
        {draft.to.map((t) => {
          const related = evidence[t.cwid];
          const notLoaded = typeof related === "string" ? related : null;
          return (
            <div key={t.cwid} hidden={asGroup || tooMany || !to.has(t.cwid)}>
              {notLoaded ? (
                <p role="alert" className={`${AMBER} mb-1`}>
                  <NotLoaded why={notLoaded} retry={retry} /> The message below doesn&rsquo;t name their work.
                </p>
              ) : null}
              <Message
                {...shared}
                name={people[t.cwid].name}
                cwids={[t.cwid]}
                email={grantEmail({ grants, person: people[t.cwid].name, why: t.why, work: typeof related === "string" ? [] : related, sender: sender ?? null })}
                canSend={canSend}
                ready={sender !== undefined && (!t.opp || related !== undefined)}
                onOpened={() => to.size === 1 && onClose()}
              />
            </div>
          );
        })}
        <div hidden={!asGroup || tooMany}>
          <Message
            {...shared}
            name={null}
            cwids={[...to]}
            email={grantEmail({ grants, person: null, sender: sender ?? null })}
            canSend={false}
            ready={sender !== undefined}
            onOpened={onClose}
          />
        </div>
        <Button type="button" variant="outline" size="sm" onClick={onClose} className="justify-self-start">
          Close
        </Button>
      </DialogContent>
    </Dialog>
  );
}

"use client";

/**
 * Funding Opportunities for a unit's administrators and leaders (`/edit/funding-insights`): the
 * open grants that suit their own people, best first, with a way to send them on. The matches
 * arrive with the page. Related work loads for the rows on screen only, because it needs a
 * person's whole profile. No scores, places or rejected matches. Mockup approved 2026-12-30.
 */
import Link from "next/link";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { MessagePreview, copyMessage, downloadEml } from "@/components/edit/matcha-targeted-dialog";
import { DownloadMatches } from "@/components/edit/funding-download";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { buildEml, buildMailto, MAILTO_SOFT_LIMIT, salutationSurname } from "@/lib/edit/matcha-email";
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
  forPeople,
  groupsOf,
  type SentRow,
  type UnitGrant,
  type UnitMatch,
  type UnitPerson,
  type UnitView,
} from "@/lib/funding/unit-view";
import type { Evidence } from "@/lib/grant-match/best-people";
import { formatDue, formatUsd } from "@/lib/match-display";
import { profilePath } from "@/lib/profile-url";

const LINK = "text-[var(--color-accent-slate)] hover:underline";
const MUTED = "text-muted-foreground text-[13px]";
const AMBER = "text-apollo-amber text-[13px]";
const FIELD = "bg-apollo-surface border-apollo-border-strong text-foreground h-8 rounded-md border px-1.5 text-[13px]";
const PAGE = 25;
/** The route takes at most this many (`EVIDENCE_PEOPLE`, whose module opens the database). */
const EVIDENCE_AT_ONCE = 5;
/** Show everyone up to this many strong fits; past it, the first six. */
const NAMES = 8;
const NAMES_FIRST = 6;
const SEND = "/api/edit/funding-insights/send";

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
const MENUS: { key: string; label: string; options: [string, Test][] }[] = [
  { key: "type", label: "Funder type", options: [["Federal", (g) => g.federal], ["Foundations, societies", (g) => !g.federal]] },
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

export function FundingUnitView({ view, today, viewer }: { view: UnitView; today: string; viewer: string }) {
  const { units, people } = view;
  const [tab, setTab] = useState<"grant" | "person" | "sent">("grant");
  const [filters, setFilters] = useState<Record<string, string>>({});
  /** Everything opened by hand, by key. */
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [draft, setDraft] = useState<Draft | null>(null);
  const [sent, setSent] = useState(view.sent);
  const [justSent, setJustSent] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) => setOpen((o) => ({ ...o, [key]: !o[key] }));

  const keep = (cwid: string) =>
    (!filters.unit || people[cwid].units.includes(units.indexOf(filters.unit))) &&
    (!filters.division || people[cwid].division === filters.division);
  const rows = forPeople(view.grants, keep).filter(
    (g) =>
      (!filters.limited || g.limited) &&
      (!filters.area || g.area === filters.area) &&
      MENUS.every(({ key, options }) => options.find(([l]) => l === filters[key])?.[1](g, today) ?? true),
  );
  const groups = groupsOf(rows, today);
  const active = Object.values(filters).filter(Boolean).length;

  const divisions = [...new Set(Object.values(people).flatMap((p) => p.division ?? []))].sort();
  const areas = [...new Set(view.grants.flatMap((g) => g.area ?? []))].sort();
  const menus: [string, string, string[]][] = [
    ...(units.length > 1 ? [["unit", "Unit", units] as [string, string, string[]]] : []),
    ...(divisions.length > 1 ? [["division", "Division", divisions] as [string, string, string[]]] : []),
    ...MENUS.map((m): [string, string, string[]] => [m.key, m.label, m.options.map(([l]) => l)]),
    ["area", "Research area", areas],
  ];

  const sendGrant = (g: UnitGrant) =>
    setDraft({
      title: "Send this grant",
      grants: [g],
      to: [
        ...g.strong.map((m) => ({ cwid: m.cwid, opp: m.opp, why: m.why, on: g.strong.length <= NAMES, label: "strong fit" })),
        ...g.look.map((m) => ({ cwid: m.cwid, opp: m.opp, why: m.why, on: false, label: "worth a look" })),
      ],
    });
  const sendList = (cwid: string, grants: UnitGrant[], leftOut: number) =>
    setDraft({ title: "Send a list", grants, leftOut, to: [{ cwid, on: true, label: "" }] });

  const list = (grants: UnitGrant[], key: string) => (
    <>
      <ul>
        {(open[`all ${key}`] ? grants : grants.slice(0, PAGE)).map((g) => (
          <GrantRow
            key={g.id}
            g={g}
            today={today}
            people={people}
            sent={sent.filter((s) => s.opportunityId === g.id && people[s.cwid])}
            open={open}
            toggle={toggle}
            onSend={() => sendGrant(g)}
          />
        ))}
      </ul>
      {!open[`all ${key}`] && grants.length > PAGE ? (
        <button type="button" onClick={() => toggle(`all ${key}`)} className={`${LINK} py-3 text-sm`}>
          Show all {fmt(grants.length)}
        </button>
      ) : null}
    </>
  );
  const folded = (key: "urgent" | "look" | "broad", label: string, note: string) =>
    groups[key].length > 0 ? (
      <section aria-label={label} className="border-apollo-border border-t">
        <Fold open={Boolean(open[key])} onClick={() => toggle(key)} className="w-full py-3 font-semibold">
          {label}{" "}
          <span className={`${MUTED} ml-1 font-normal`}>
            {plural(groups[key].length, "grant")}, {note}
          </span>
        </Fold>
        {open[key] ? list(groups[key], key) : null}
      </section>
    ) : null;

  return (
    <div className="mx-auto max-w-[920px]">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <h1 className="text-2xl leading-tight font-semibold">
          Funding opportunities for {units.length <= 3 ? units.join(", ") : `${units.length} units`}
        </h1>
        {view.grants.some((g) => [...g.strong, ...g.look].some((m) => m.why)) ? <DownloadMatches /> : null}
      </div>
      <p className={`${MUTED} mt-1`}>
        AI suggestions for full-time faculty.{" "}
        {view.read < view.total ? `${fmt(view.read)} of ${fmt(view.total)} grants compared so far. ` : ""}
        <button type="button" aria-expanded={Boolean(open.how)} onClick={() => toggle("how")} className={LINK}>
          How matching works
        </button>
      </p>
      {open.how ? (
        <p className={`${MUTED} mt-2 max-w-[78ch]`}>
          AI reads each open grant and compares it with every full-time faculty member&rsquo;s papers, grants and
          trials. In a small check on cancer grants, judged by AI, about 6 to 9 in 10 strong fits were worth sending,
          and about 3 in 10 marked &ldquo;worth a look&rdquo;. Someone with no suggestion may still have a good match.
          To see every grant, use{" "}
          <Link href="/edit/funding" className={LINK}>
            Browse grants
          </Link>
          .
        </p>
      ) : null}

      <div className="border-apollo-border mt-3 flex items-center gap-6 border-b text-sm">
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
              onClick={() => setTab(value)}
              className={`py-2 ${tab === value ? "font-semibold shadow-[inset_0_-2px_var(--apollo-maroon)]" : "text-muted-foreground"}`}
            >
              {label}
            </button>
          ))}
        </nav>
        {tab !== "sent" ? (
          <button
            type="button"
            aria-expanded={Boolean(open.filters)}
            onClick={() => toggle("filters")}
            className="text-muted-foreground ml-auto py-2"
          >
            Filter{active ? ` (${active})` : ""}
          </button>
        ) : null}
      </div>

      {open.filters && tab !== "sent" ? (
        <div role="group" aria-label="Filters" className="flex flex-wrap items-end gap-x-2.5 gap-y-2 pt-3">
          {menus.map(([key, label, options]) => (
            <label key={key} className="text-muted-foreground text-xs">
              {label}
              <select
                value={filters[key] ?? ""}
                onChange={(e) => setFilters({ ...filters, [key]: e.target.value })}
                className={`${FIELD} block w-[150px]`}
              >
                <option value="">All</option>
                {options.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            </label>
          ))}
          <label className="flex h-8 items-center gap-1.5 text-[13px]">
            <input
              type="checkbox"
              checked={Boolean(filters.limited)}
              onChange={(e) => setFilters({ ...filters, limited: e.target.checked ? "1" : "" })}
              className="size-4 accent-[var(--color-accent-slate)]"
            />
            Limited submissions only
          </label>
          {active ? (
            <button type="button" onClick={() => setFilters({})} className={`${LINK} h-8 text-[13px]`}>
              Clear filters
            </button>
          ) : null}
        </div>
      ) : null}

      {tab === "grant" ? (
        <>
          <section aria-label="Strong fits">
            <h2 className="mt-5 text-[15px] font-semibold">Strong fits, more than two weeks left</h2>
            <p className={`${MUTED} mb-2`}>
              {groups.strong.length > 0
                ? `Showing ${fmt(open["all strong"] ? groups.strong.length : Math.min(PAGE, groups.strong.length))} of ${fmt(groups.strong.length)}, soonest first`
                : active
                  ? "None with these filters."
                  : "None yet."}
            </p>
            {list(groups.strong, "strong")}
          </section>
          {folded(
            "urgent",
            "Due within two weeks",
            `${fmt(groups.urgent.filter((g) => g.strong.length > 0).length)} with a strong fit`,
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
          onSend={sendList}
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

const Tag = ({ children }: { children: ReactNode }) => (
  <span className="border-apollo-amber-tint-border bg-apollo-amber-tint text-apollo-amber ml-1.5 rounded-md border px-1.5 text-xs whitespace-nowrap">
    {children}
  </span>
);

const Title = ({ g }: { g: Pick<UnitGrant, "title" | "url"> }) =>
  g.url ? (
    <a href={g.url} target="_blank" rel="noopener noreferrer" className={LINK}>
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

function Deadline({ g, today }: { g: UnitGrant; today: string }) {
  const big = "block text-base leading-tight font-semibold tabular-nums";
  if (g.allYear) return <b className={big}>Any time</b>;
  if (!g.due)
    return (
      <>
        <b className={big}>No date</b>
        <span className={MUTED}>See the call</span>
      </>
    );
  const n = daysBetween(today, g.due);
  return (
    <>
      <b className={big}>{formatDue(g.due)}</b>
      {g.dueKind === "closing" ? (
        <span className={AMBER}>Confirm date</span>
      ) : (
        <span className={MUTED}>
          {g.dueKind === "letter of intent" ? "Letter of intent, " : ""}
          {g.forecast ? "expected" : n <= 0 ? "today" : n === 1 ? "tomorrow" : `${n} days`}
        </span>
      )}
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

/** Related work for the people on screen, a few at a time. */
function useEvidence(matches: UnitMatch[], seen: boolean): Record<string, Evidence[]> {
  const [evidence, setEvidence] = useState<Record<string, Evidence[]>>({});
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
    const save = (found: Record<string, Evidence[]>) =>
      gone ||
      setEvidence((had) => ({ ...had, ...Object.fromEntries(batch.split(",").map((c) => [c, found[c] ?? []])) }));
    fetch(`/api/edit/funding-insights/evidence?opp=${encodeURIComponent(opp)}&cwids=${batch}`, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        save(((await r.json()) as { evidence: Record<string, Evidence[]> }).evidence);
      })
      .catch((err) => {
        console.warn("Related work didn't load", err);
        save({});
      });
    return () => {
      gone = true;
    };
  }, [batch, opp]);
  return evidence;
}

function GrantRow({
  g,
  today,
  people,
  sent,
  open,
  toggle,
  onSend,
}: {
  g: UnitGrant;
  today: string;
  people: Record<string, UnitPerson>;
  sent: SentRow[];
  open: Record<string, boolean>;
  toggle: (key: string) => void;
  onSend: () => void;
}) {
  const all = `strong ${g.id}`;
  const look = `look ${g.id}`;
  const strong = open[all] || g.strong.length <= NAMES ? g.strong : g.strong.slice(0, NAMES_FIRST);
  const [ref, seen] = useSeen();
  const evidence = useEvidence(strong, seen);
  const limits = [
    g.wcmLimit && `Weill Cornell limit: ${g.wcmLimit}`,
    g.wcmDeadline && `Weill Cornell's own deadline: ${formatDue(g.wcmDeadline)}`,
  ].filter(Boolean);
  return (
    <li
      ref={ref}
      className="border-apollo-border grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 border-t py-4 sm:grid-cols-[108px_minmax(0,1fr)_auto]"
    >
      <div>
        <Deadline g={g} today={today} />
      </div>
      <div className="col-span-2 row-start-2 [overflow-wrap:anywhere] sm:col-span-1 sm:row-start-auto">
        <h3 className="text-[15px] leading-snug font-semibold">
          <Title g={g} />
        </h3>
        <p className={MUTED}>
          {g.sponsor} · {g.amount === null ? "amount not listed" : `up to ${formatUsd(g.amount)}`}
          {g.limited ? <Tag>Limited submission</Tag> : null}
          {g.forecast ? <Tag>Not open yet</Tag> : null}
        </p>
        <p className="mt-1 text-sm">{g.about}</p>
        {limits.length > 0 ? <p className={AMBER}>{limits.join(". ")}</p> : null}
        <p className={g.who && g.checkWho ? AMBER : MUTED}>
          {g.who
            ? `${g.checkWho ? "Check eligibility" : "Who can apply"}: ${g.who}`
            : "Eligibility not listed. See the call."}
        </p>
        {g.also.map((a) => (
          <p key={a.label} className={MUTED}>
            Also offered as <Title g={{ title: a.label, url: a.url }} />
            {a.due ? `, ${formatDue(a.due)}` : ""}
          </p>
        ))}
        {strong.length > 0 ? (
          <ul aria-label="Strong fits" className="mt-2 space-y-1.5 text-sm">
            {strong.map((m) => {
              const work = evidence[m.cwid]?.[0];
              return (
                <li key={m.cwid}>
                  <PersonLink p={people[m.cwid]} />
                  <span className={MUTED}>
                    {" · "}
                    {m.why ??
                      (work
                        ? `${work.kind}: ${cut(work.title)}`
                        : evidence[m.cwid]
                          ? "No closely related work found"
                          : "Loading related work…")}
                  </span>
                  {m.flag ? <span className={`${AMBER} block`}>{m.flag}</span> : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {strong.length < g.strong.length ? (
          <button type="button" onClick={() => toggle(all)} className={`${LINK} mt-1 text-[13px]`}>
            Show {g.strong.length - strong.length} more strong fits
          </button>
        ) : null}
        {g.look.length > 0 ? (
          <div className="mt-1.5">
            <Fold open={Boolean(open[look])} onClick={() => toggle(look)} className={MUTED}>
              {g.look.length} {g.strong.length > 0 ? "more " : ""}worth a look
            </Fold>
            {open[look] ? (
              <ul aria-label="Worth a look" className="flex flex-wrap gap-x-3 pl-4 text-sm">
                {g.look.map((m) => (
                  <li key={m.cwid}>
                    <PersonLink p={people[m.cwid]} />
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        {[true, false].map((emailed) => {
          const these = sent.filter((s) => s.emailed === emailed);
          return these.length > 0 ? (
            <p key={String(emailed)} className={`${MUTED} mt-1.5`}>
              {emailed ? "✓ Sent to" : "Draft for"}{" "}
              {these.map((s) => `${people[s.cwid].name} (${sentDay(s.at)})`).join(", ")}
            </p>
          ) : null;
        })}
      </div>
      <div className="col-start-2 row-start-1 sm:col-start-auto sm:row-start-auto">
        <Button type="button" variant="outline" size="sm" onClick={onSend} aria-label={`Send ${g.title}`}>
          Send
        </Button>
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
  onSend: (cwid: string, grants: UnitGrant[], leftOut: number) => void;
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
  const later = (grants: UnitGrant[]) => {
    const urgent = new Set(groupsOf(grants, today).urgent.map((g) => g.id));
    return grants.filter((g) => !urgent.has(g.id));
  };
  return (
    <section aria-label="By person">
      <p className={`${MUTED} my-3`}>
        Showing {fmt(shown.length)} of {fmt(cwids.length)}, by last name.
        {more ? " Some full-time faculty have no suggestion yet." : ""}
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
                onClick={() => onSend(c, pick, counted.length - pick.length)}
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
      {tooLong && !nobody ? (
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
          <Button
            type="button"
            variant={canSend ? "outline" : "apollo"}
            size="sm"
            disabled={off}
            onClick={() => act("opened")}
          >
            {tooLong ? "Copy message and open my email" : "Open in my email"}
          </Button>
          {name ? (
            <Button type="button" variant="outline" size="sm" disabled={off} onClick={() => act("downloaded")}>
              Download draft
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" disabled={off} onClick={() => act("copied")}>
            Copy
          </Button>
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
  onClose,
  onSent,
}: {
  draft: Draft;
  people: Record<string, UnitPerson>;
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
  const evidence = useEvidence(
    draft.to.flatMap((t) => (t.opp && to.has(t.cwid) ? [{ cwid: t.cwid, opp: t.opp, why: null, flag: null }] : [])),
    !asGroup && !tooMany,
  );
  const shared = { grants, onSent, senderName: sender?.name ?? "" };

  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-2xl">
        <DialogTitle>{draft.title}</DialogTitle>
        <DialogDescription>
          Messages open in your own email. Scholars records who each one was for.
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
        {to.size > 1 ? (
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
        {draft.to.map((t) => (
          <div key={t.cwid} hidden={asGroup || tooMany || !to.has(t.cwid)}>
            <Message
              {...shared}
              name={people[t.cwid].name}
              cwids={[t.cwid]}
              email={grantEmail({ grants, person: people[t.cwid].name, why: t.why, work: evidence[t.cwid], sender: sender ?? null })}
              canSend={canSend}
              ready={sender !== undefined && (!t.opp || evidence[t.cwid] !== undefined)}
              onOpened={() => to.size === 1 && onClose()}
            />
          </div>
        ))}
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

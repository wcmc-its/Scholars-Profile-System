"use client";

/**
 * "Best people" for one grant, on `/edit/grant-matcha` and behind the counts on
 * `/edit/funding-insights`: the faculty the AI matched, in two
 * sections. The list arrives with the page; each person's related work is loaded for the rows on
 * screen only, because it needs their whole profile. There are no rank numbers, because places
 * from different blocks of people can't be compared.
 */
import { useEffect, useState } from "react";

import {
  MatchAnswerButtons,
  type MatchFeedback,
  MatchFollowUp,
  useMatchFeedback,
} from "@/components/edit/grant-match-feedback";
import type { Evidence, GrantPeople, GrantPerson } from "@/lib/grant-match/best-people";
import type { FeedbackAccess } from "@/lib/grant-match/feedback";
import { profilePath } from "@/lib/profile-url";

export const GRANT_PEOPLE_PATH = "/api/edit/grant-matcha/people";
/** The route takes at most this many (`EVIDENCE_PEOPLE`, which can't be imported here: its
 *  module opens the database). */
const EVIDENCE_AT_ONCE = 5;
const STRONG_FIRST = 8;
const LOOK_FIRST = 5;

/** The grant's best people. `null` while loading, "failed" when the request did. */
export function useGrantPeople(id: string | null): GrantPeople | "failed" | null {
  const [loaded, setLoaded] = useState<{ id: string; result: GrantPeople | "failed" } | null>(null);
  useEffect(() => {
    if (!id) return;
    let active = true;
    fetch(`${GRANT_PEOPLE_PATH}?opp=${encodeURIComponent(id)}`, {
      cache: "no-store",
      credentials: "same-origin",
    })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        return (await r.json()) as GrantPeople;
      })
      .catch(() => "failed" as const)
      .then((result) => {
        if (active) setLoaded({ id, result });
      });
    return () => {
      active = false;
    };
  }, [id]);
  // Lags a change of `id` by a render.
  return loaded && loaded.id === id ? loaded.result : null;
}

/** Whom the viewer may answer about (null = anyone), with their own answers. */
type Access = FeedbackAccess & { cwids: string[] | null };
/** The controls for one grant, and who has them. */
type Answers = { fb: MatchFeedback; opp: string; about: (cwid: string) => boolean };

/** Undefined while loading, or when it failed: the list then shows without the controls. */
function useAccess(opp: string): Access | undefined {
  const [loaded, setLoaded] = useState<{ opp: string; access: Access }>();
  useEffect(() => {
    let gone = false;
    fetch(`/api/edit/funding-insights/feedback?opp=${encodeURIComponent(opp)}`, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const access = (await r.json()) as Access;
        if (!gone) setLoaded({ opp, access });
      })
      .catch((err) => console.warn("Your answers didn't load", err));
    return () => {
      gone = true;
    };
  }, [opp]);
  return loaded?.opp === opp ? loaded.access : undefined;
}

const NO_ACCESS: Access = { saved: [], viewAs: false, cwids: [] };

function PeopleWithAnswers({ opp, people }: { opp: string; people: GrantPerson[] }) {
  const access = useAccess(opp) ?? NO_ACCESS;
  const fb = useMatchFeedback(access);
  const mine = access.cwids && new Set(access.cwids);
  const about = (cwid: string) => !mine || mine.has(cwid);
  return (
    <>
      {people.some((p) => about(p.cwid)) ? (
        <p className="text-muted-foreground mt-1 text-[13px]">
          {access.viewAs
            ? "Answers are off while you view as someone else: nothing would be saved."
            : "Tell us if a match is right: it is optional, and only you and the Scholars team see your answers."}
        </p>
      ) : null}
      <PeopleList opportunityId={opp} people={people} answers={{ fb, opp, about }} />
    </>
  );
}

function PersonRow({
  person,
  evidence,
  answers,
}: {
  person: GrantPerson;
  evidence: Evidence[] | undefined;
  answers: Answers;
}) {
  const { name, slug, title, department, areas, why, note } = person;
  const row = answers.about(person.cwid) ? { fb: answers.fb, opp: answers.opp, cwid: person.cwid, name } : null;
  return (
    <li className="border-apollo-border border-t py-3 first:border-t-0">
      <div className="flex items-baseline justify-between gap-3.5">
        <div>
          <a
            href={profilePath(encodeURIComponent(slug))}
            className="text-[15px] font-medium text-[var(--color-accent-slate)] underline-offset-4 hover:underline"
          >
            {name}
          </a>
          <div className="text-muted-foreground text-[13px]">
            {[title, department && !title?.includes(department) ? department : null]
              .filter(Boolean)
              .join(" · ")}
          </div>
        </div>
        {note ? (
          <span className="bg-apollo-amber-tint text-apollo-amber rounded px-1.5 py-px text-xs">{note}</span>
        ) : null}
      </div>
      {why ? <p className="mt-1 text-[13px]">{why}</p> : null}
      {!why && evidence === undefined ? (
        <p className="text-muted-foreground mt-1 text-[13px]">Loading related work…</p>
      ) : null}
      {!why && evidence?.length ? (
        <ul className="mt-1 text-[13px]">
          {evidence.map((e) => (
            <li key={`${e.kind} ${e.title}`}>
              <span className="text-muted-foreground">{e.kind}:</span> {e.title}
            </li>
          ))}
        </ul>
      ) : null}
      {areas.length ? (
        <ul aria-label="Research areas" className="mt-1.5 flex flex-wrap gap-1.5">
          {areas.map((a) => (
            <li key={a} className="border-apollo-border-strong rounded-full border px-2 py-px text-xs">
              {a}
            </li>
          ))}
        </ul>
      ) : null}
      {row ? (
        <div className="mt-2">
          <MatchAnswerButtons {...row} />
          <MatchFollowUp {...row} />
        </div>
      ) : null}
    </li>
  );
}

function Section({
  heading,
  hint,
  caution,
  people,
  first,
  showAll,
  onShowAll,
  evidence,
  answers,
}: {
  heading: string;
  hint: string;
  caution?: string;
  people: GrantPerson[];
  first: number;
  showAll: boolean;
  onShowAll: () => void;
  evidence: Record<string, Evidence[]>;
  answers: Answers;
}) {
  return (
    <section className="mt-6" aria-label={heading}>
      <h2 className="text-[15px] font-semibold">
        {heading}{" "}
        <span className="text-muted-foreground text-[13px] font-normal">
          {people.length} · {hint}
        </span>
      </h2>
      {caution && people.length ? <p className="text-muted-foreground text-[13px]">{caution}</p> : null}
      {people.length ? (
        <ul>
          {(showAll ? people : people.slice(0, first)).map((p) => (
            <PersonRow key={p.cwid} person={p} evidence={evidence[p.cwid]} answers={answers} />
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground mt-1 text-[13px]">No one here.</p>
      )}
      {!showAll && people.length > first ? (
        <button
          type="button"
          onClick={onShowAll}
          className="text-sm text-[var(--color-accent-slate)] underline-offset-4 hover:underline"
        >
          Show all {people.length}
        </button>
      ) : null}
    </section>
  );
}

function PeopleList({
  opportunityId,
  people,
  answers,
}: {
  opportunityId: string;
  people: GrantPerson[];
  answers: Answers;
}) {
  const [department, setDepartment] = useState("");
  const [open, setOpen] = useState({ strong: false, look: false });
  const [evidence, setEvidence] = useState<Record<string, Evidence[]>>({});

  const departments = [...new Set(people.flatMap((p) => p.department ?? []))].sort();
  const inScope = department ? people.filter((p) => p.department === department) : people;
  const strong = inScope.filter((p) => p.mark === 3);
  const look = inScope.filter((p) => p.mark === 2);

  const onScreen = [
    ...(open.strong ? strong : strong.slice(0, STRONG_FIRST)),
    ...(open.look ? look : look.slice(0, LOOK_FIRST)),
  ];
  // One batch at a time; saving it changes this and starts the next.
  const batch = onScreen
    .filter((p) => !p.why && !evidence[p.cwid])
    .slice(0, EVIDENCE_AT_ONCE)
    .map((p) => p.cwid)
    .join(",");

  useEffect(() => {
    if (!batch) return;
    const save = (found: Record<string, Evidence[]>) =>
      // Someone with nothing found gets an empty list, so nobody is asked for twice.
      setEvidence((had) => ({
        ...had,
        ...Object.fromEntries(batch.split(",").map((c) => [c, found[c] ?? []])),
      }));
    fetch(`${GRANT_PEOPLE_PATH}?opp=${encodeURIComponent(opportunityId)}&evidence=${batch}`, {
      cache: "no-store",
      credentials: "same-origin",
    })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        save(((await r.json()) as { evidence: Record<string, Evidence[]> }).evidence);
      })
      .catch((err) => {
        console.warn("Related work didn't load", err);
        save({}); // The research areas still show.
      });
  }, [batch, opportunityId]);

  return (
    <>
      {departments.length > 1 ? (
        <label className="text-muted-foreground mt-4 inline-flex items-center gap-2 text-[13px]">
          Department
          <select
            value={department}
            onChange={(e) => setDepartment(e.target.value)}
            className="border-apollo-border-strong bg-background text-foreground h-8 rounded-md border px-2"
          >
            <option value="">All ({people.length} people)</option>
            {departments.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <Section
        heading="Strong fit"
        hint="matches work they do now"
        people={strong}
        answers={answers}
        first={STRONG_FIRST}
        showAll={open.strong}
        onShowAll={() => setOpen((o) => ({ ...o, strong: true }))}
        evidence={evidence}
      />
      <Section
        heading="Worth a look"
        hint="same field, or a thin record in this area"
        caution={
          look.some((p) => !p.why) ? "Most come from a quick first read, so expect some misses." : undefined
        }
        people={look}
        answers={answers}
        first={LOOK_FIRST}
        showAll={open.look}
        onShowAll={() => setOpen((o) => ({ ...o, look: true }))}
        evidence={evidence}
      />
    </>
  );
}

export function GrantBestPeople({
  opportunityId,
  result,
}: {
  opportunityId: string;
  result: Exclude<GrantPeople, { state: "unread" }>;
}) {
  if (result.state === "closed")
    return <p className="mt-4 text-sm">Our faculty can&rsquo;t lead this grant: {result.why}.</p>;
  const who = result.who ? (
    <p className="text-muted-foreground mt-4 text-[13px]">Who can apply: {result.who}</p>
  ) : null;
  if (result.state === "anyField")
    return (
      <>
        {who}
        <p className="mt-4 text-sm">
          Open to nearly any field, so its topic can&rsquo;t tell one person from another and no one is
          listed.
        </p>
      </>
    );
  return (
    <>
      {who}
      <p className="text-muted-foreground mt-4 text-[13px]">
        Full-time faculty, matched by AI from their papers, grants and trials.
      </p>
      {result.people.length ? (
        <PeopleWithAnswers opp={opportunityId} people={result.people} />
      ) : (
        <p className="mt-4 text-sm">No one here.</p>
      )}
    </>
  );
}

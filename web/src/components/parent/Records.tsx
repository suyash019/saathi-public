import { useDeferredValue, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowUp, Camera, FileHeart, NotebookPen, Plus, Search, Star, X } from "lucide-react";
import { useActivePatient, useSession } from "../../lib/session";
import { has } from "../../lib/family";
import { firstName } from "../../lib/words";
import { Snippet } from "../documents/parts";
import { fmtDate, type DocumentItem } from "../documents/types";
import { ErrorNote, Spinner } from "../ui";
import { CompanionMark } from "../Brand";
import ParentAsk from "./ParentAsk";
import { ParentDialog, RecordForm, type RecordKind } from "./ParentActions";
import { date, group, RecordLabel, title, toggleId, useLibrary } from "./library";

const recordKinds = [["Health PDF", FileHeart], ["Photo", Camera], ["Note", NotebookPen]] as const;

export default function Records({ caregiver }: { caregiver: boolean }) {
  const patient = useActivePatient();
  const { me } = useSession();
  const pid = patient.id;
  const name = firstName(patient);
  const [adding, add] = useState<RecordKind | "choose" | null>(null);
  const [filter, setFilter] = useState("All");
  const [sort, setSort] = useState("Newest first");
  const [search, setSearch] = useState("");
  const [meaning, setMeaning] = useState(false);
  const [params, setParams] = useSearchParams();
  const ids = params.getAll("selected");
  const select = (selected: string[]) => setParams({ selected }, { replace: true });
  const [right, show] = useState(() => ids.length > 0);
  const key = `saathi.starred.${me?.caregiver.id}.${pid}`;
  const [stars, setStars] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "[]");
      return Array.isArray(saved) ? saved : [];
    } catch { return []; }
  });
  const [temporary, setTemporary] = useState(false);
  function star(id: string) {
    const next = toggleId(stars, id);
    setStars(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { setTemporary(true); }
  }
  const canRead = has(patient, "medical.read");
  const q = useDeferredValue(search.trim().toLowerCase());
  const library = useLibrary(pid, "", canRead);
  const hits = useLibrary(pid, new URLSearchParams({ [meaning ? "semantic" : "content"]: q }).toString(), canRead && q.length >= 2);
  const docs = library.isError ? [] : library.data?.documents ?? [];
  const selected = docs.filter(d => ids.includes(d.id));
  const matches = new Map(hits.isError ? [] : hits.data?.documents.map(d => [d.id, d.matches]));
  const visible = docs.filter(d => (filter === "All" || filter === group(d) || (filter === "Starred" && stars.includes(d.id))) &&
    (!q || matches.has(d.id) || [title(d), d.filename, date(d), fmtDate(date(d)), d.author, d.category_label].join(" ").toLowerCase().includes(q)))
    .sort((a,b) => sort === "Title" ? title(a).localeCompare(title(b)) : (sort === "Oldest first" ? 1 : -1) * date(a).localeCompare(date(b)));
  const options = recordKinds.filter(([kind]) => has(patient, kind === "Note" ? "notes.write" : "documents.upload"));
  return <div className="parent-day cc-shell">
    <header className="cc-heading">
      <h1>{caregiver ? "Available records" : `${name}’s records`}</h1>
      {!caregiver && !!options.length && <button className="cc-primary" onClick={() => add("choose")}><Plus size={17}/>Add record</button>}
      <Link className="cc-close" aria-label={caregiver ? "Back to Shared with me" : "Back to Today"} to={caregiver ? "/about" : "/prepare"}><X size={20}/></Link>
    </header>
    {!canRead || library.isError ? <div className="p-6" role="alert">Records unavailable. Check your access or try again later.</div> : <>
    <div className="cc-tabs"><button aria-pressed={!right} onClick={() => show(false)}>Library</button><button aria-pressed={right} onClick={() => show(true)}>{selected.length ? `Ask selected (${selected.length})` : "Ask Saathi"}</button></div>
    <div className="cc-columns cc-records" data-right={right}>
      <div className="cc-library">
        <label className="cc-search"><Search size={19}/><input type="search" maxLength={500} aria-label="Search records" placeholder="Search records" value={search} onChange={e => setSearch(e.target.value)}/></label>
        {q.length >= 2 && <label className="cc-caption"><input type="checkbox" checked={meaning} onChange={e => setMeaning(e.target.checked)}/> Search by meaning</label>}
        <div className="cc-filters">{["All","Healthcare","School","Family","Starred"].map(f => <button key={f} aria-pressed={f === filter} onClick={() => setFilter(f)}>{f === "Starred" && <Star size={13}/>}{f}</button>)}</div>
        <div className="pd-between cc-sort">
          {selected.length ? <button className="pd-link" onClick={() => select([])}>Clear selection ({selected.length})</button> : <span>{visible.length} {visible.length === 1 ? "document" : "documents"}</span>}
          <select aria-label="Sort records" value={sort} onChange={e => setSort(e.target.value)}><option>Newest first</option><option>Oldest first</option><option>Title</option></select>
        </div>
        {hits.isError && <p role="alert">Content search unavailable. Showing matching file details only.</p>}
        <div className="cc-list">
          {library.isLoading || hits.isLoading ? <Spinner label="Finding documents"/> : !visible.length && <p className="pd-empty">No matching records.</p>}
          {visible.map(d => <div className="cc-document" key={d.id}>
            <div className="cc-row">
              <input type="checkbox" aria-label={`Select ${title(d)}`} disabled={ids.length >= 50 && !ids.includes(d.id)} checked={ids.includes(d.id)} onChange={() => select(toggleId(ids,d.id))}/>
              <Link to={`/documents/${d.id}`} title={d.filename}><RecordLabel doc={d}/></Link>
              <button aria-label={`Star ${title(d)}`} aria-pressed={stars.includes(d.id)} onClick={() => star(d.id)}><Star size={18} fill={stars.includes(d.id) ? "currentColor" : "none"}/></button>
            </div>
            {d.warnings.some(w => w.kind === "prompt_injection") && <p className="text-warn">Suspicious text · Check the original</p>}
            {matches.get(d.id)?.slice(0,1).map(m => <Link className="cc-match" key={m.url} to={m.url}><Snippet text={m.snippet}/> · p. {m.page}</Link>)}
          </div>)}
        </div>
        <div className="pd-between">{!caregiver && <Link to="/family" className="pd-link">Manage sharing</Link>}<small className="cc-caption">{temporary && "Stars last until you leave this view."}</small></div>
      </div>
      {ids.length && !selected.length ? <button className="pd-link" onClick={() => select([])}>Clear unavailable selection</button> : selected.length ? <SelectedSearch key={selected.map(d => d.id).join(",")} docs={selected} clear={() => select([])}/> :
        <ParentAsk name={name} surface="records"/>}
    </div></>}
    {adding && <ParentDialog title={`Add to ${name}’s records`} close={() => add(null)}>
      {adding === "choose" ? <div className="grid gap-2">{options.map(([kind, Icon]) => <button key={kind} className="cc-secondary" onClick={() => add(kind)}><Icon size={18}/>{kind}</button>)}</div> :
        <RecordForm pid={pid} name={name} kind={adding} onOpen={() => add(null)}/>}
    </ParentDialog>}
  </div>;
}

// Chat and passage search share the same explicit selection.
function SelectedSearch({ docs, clear }: { docs: DocumentItem[]; clear: () => void }) {
  const patient = useActivePatient();
  const [draft, setDraft] = useState("");
  const [q, set] = useState("");
  const result = useLibrary(patient.id, new URLSearchParams({ semantic: q }).toString(), !!q);
  const matches = (result.data?.documents ?? []).filter(d => docs.some(item => item.id === d.id) && d.matches?.length);
  return <aside className="min-w-0 overflow-y-auto">
    <div className="px-4 pt-3 text-sm font-medium">Only these records · {docs.map(title).join(" · ")}</div>
    <ParentAsk name={firstName(patient)} surface="records"/>
    <details className="px-4 py-3"><summary className="cursor-pointer font-medium">Search passages</summary>
    <div className="pd-heading"><CompanionMark className="w-8"/><strong>Search selected records</strong></div>
    <p>{docs.map(title).join(" · ")}</p>
    <p className="cc-caption">Passage results and answers are limited to the selected files.</p>
    <button className="pd-link" onClick={clear}>Clear selection for full chat</button>
    <div className="cc-results" aria-live="polite">
      {result.isError ? <ErrorNote error={result.error}/> : result.isLoading ? <Spinner label="Looking for passages"/> : q && !matches.length ? "No matching passages in these files." :
        matches.map(d => <div key={d.id}><strong>{title(d)}</strong>{d.matches?.map((m,i) => <Link className="cc-match" key={i} to={m.url}><Snippet text={m.snippet}/> · p. {m.page}</Link>)}</div>)}
    </div>
    <form className="pd-question" onSubmit={e => { e.preventDefault(); set(draft.trim()); }}>
      <input aria-label="Search selected records" placeholder="Search selected records" maxLength={500} value={draft} onChange={e => setDraft(e.target.value)}/>
      <button className="pd-send" aria-label="Find passages" disabled={draft.trim().length < 2}><ArrowUp size={20}/></button>
    </form>
  </details></aside>;
}

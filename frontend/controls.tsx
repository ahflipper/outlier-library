import {useMemo, useState} from "react"
import {Check, Clipboard, Eye, EyeOff, Pause, Play, Plus, Square, X} from "lucide-react"
import type {State,Settings,Submit,Queue,Video} from "./api"
import {Cover} from "./video"
import {age, short, stamp, type Filter} from "./library"

export function Filters({f,change,clear}:{f:Filter,change:(part:Partial<Filter>)=>void,clear:()=>void}){
  const input=(label:string,name:keyof Filter,type="number")=>
    <label>{label}<input type={type} value={String(f[name])} min={type==="number"?0:undefined}
      step={name.endsWith("Raw")?"any":1} onChange={e=>change({[name]:e.target.value})}/></label>
  return <div className="filters panel">
    <label>Date<select aria-label="Date field" value={f.dateField} onChange={e=>change({dateField:e.target.value})}>
      <option value="published">Published</option><option value="added">Added</option><option value="refreshed">Refreshed</option>
    </select></label>
    {input("From","since","date")}{input("To","until","date")}
    <label>Source<select aria-label="Source" value={f.source} onChange={e=>change({source:e.target.value})}>
      <option value="">All sources</option><option value="manual">Manual</option><option value="extension">Extension</option>
      <option value="discovery">Discovery</option>
    </select></label>
    <label>Usage<select aria-label="Usage" value={f.used} onChange={e=>change({used:e.target.value})}>
      <option value="">All videos</option><option value="used">Used</option><option value="unused">Unused</option>
    </select></label>
    {input("Min multiplier","minRaw")}{input("Max multiplier","maxRaw")}
    {input("Min views","minViews")}{input("Max views","maxViews")}
    <div className="stack"><label className="check"><input type="checkbox" checked={f.newOnly}
      onChange={e=>change({newOnly:e.target.checked})}/>New discoveries</label>
      <button className="text" onClick={clear}>Clear filters</button></div>
  </div>
}

export function RefreshStatus({q,submit}:{q:Queue,submit:Submit}){
  const [dismissed,dismiss]=useState<Queue>()
  const pending=q.queued+q.running, done=q.completed+q.failed+q.skipped
  if(!q.paused&&!pending&&(!done||JSON.stringify(q)===JSON.stringify(dismissed))) return null
  return <section className="panel refresh">
    <div>
      <div className="row"><strong>{q.paused?"Queue paused":pending?"Refreshing":"Refresh complete"}</strong>
        {pending>0&&<><progress aria-label="Refresh progress" value={done} max={done+pending}/>
          {!q.paused&&q.eta!=null&&<span>~{Math.max(1,Math.ceil(q.eta/60))} min left</span>}</>}</div>
      <div className="muted">{q.queued} queued · {q.running} running · {q.completed} completed · {q.failed} failed · {q.skipped} skipped</div>
      {q.reason&&<div className="warning">{q.reason}</div>}
    </div>
    <div className="row">
      {(pending>0||q.paused)&&<button onClick={()=>submit("queue",{action:q.paused?"resume":"pause"})}>
        {q.paused?<><Play/>Resume queue</>:<><Pause/>Pause queue</>}</button>}
      {pending>0?<button onClick={()=>submit("queue",{action:"cancel"},"Refresh cancelled")}><Square/>Cancel refresh</button>:
        !q.paused&&<button className="icon" aria-label="Dismiss progress" onClick={()=>dismiss(q)}><X/></button>}
    </div>
  </section>
}

function Pairing({token}:{token:string}){
  const [shown,show]=useState(false)
  const [copied,setCopied]=useState("")
  async function copy(){
    try{await navigator.clipboard.writeText(token);setCopied("Copied")}
    catch{show(true);setCopied("Select and copy manually")}
    setTimeout(()=>setCopied(""),3000)
  }
  return <section className="panel">
    <h2>Extension pairing</h2>
    <p>Paste this private token into the Outlier extension on this computer.</p>
    <div className="row">
      <input className="grow" aria-label="Pairing token" type={shown?"text":"password"} readOnly value={token} onFocus={e=>e.target.select()}/>
      <button aria-label={shown?"Hide token":"Show token"} onClick={()=>show(!shown)}>{shown?<EyeOff/>:<Eye/>}</button>
      <button onClick={copy}><Clipboard/>{copied||"Copy token"}</button>
    </div>
  </section>
}

export function Preferences({settings,submit,token}:{settings:Settings,submit:Submit,token:string}){
  const field=(key:keyof Settings,label:string,min:number,max:number,hint="")=>
    <label>{label}<input name={key} type="number" required min={min} max={max} step={key==="multiplier"?"any":1} defaultValue={settings[key]}/>
    {hint&&<span className="muted">{hint}</span>}</label>
  return <div className="narrow">
    <h1>Settings</h1><Pairing token={token}/>
    <form onSubmit={e=>{
      e.preventDefault()
      const data=Object.fromEntries(Array.from(new FormData(e.currentTarget),([key,val])=>[key,Number(val)]))
      submit("settings",data,"Settings saved")
    }}>
      <section className="panel"><h2>Discovery thresholds</h2>
        <p>Only eligible long-form uploads that meet every threshold are saved. Manual captures bypass these filters.</p>
        <div className="fields">
          {field("multiplier","Minimum multiplier",0.1,1000)}
          {field("min_views","Minimum views",0,1e12)}
          {field("days","Maximum age in days",0,36500,"0 for unlimited")}
          {field("samples","Comparable uploads",5,20,"Up to 20 recent uploads")}
          {field("minimum","Minimum valid samples",5,20,"At most the comparable count")}
        </div>
      </section>
      <section className="panel"><h2>Session limits</h2>
        <div className="fields">
          {field("rounds","Rounds",1,100)}{field("candidates","Candidates",1,1000)}{field("extractions","Extractions",1,500)}
        </div>
      </section>
      <section className="panel"><h2>Extraction queue</h2>
        <div className="fields">
          {field("interval","Job interval in seconds",10,3600,"At least 10 seconds")}
          {field("ttl","Channel cache in hours",1,168)}
          {field("retries","Retry limit",0,4,"Transient errors only")}
        </div>
      </section>
      <button className="primary"><Check/>Save settings</button>
    </form>
  </div>
}

/** Outliers found by auto-scan wait here until you add them to the library or dismiss them. */
function Review({videos,sessions,submit,busy}:{videos:Video[],sessions:State["sessions"],submit:Submit,busy:boolean}){
  const waiting=useMemo(()=>videos.filter(v=>v.review).sort((a,b)=>(b.raw??-1)-(a.raw??-1)),[videos])
  const [picked,setPicked]=useState<string[]>([])
  const chosen=picked.filter(id=>waiting.some(v=>v.id===id))
  const all=waiting.length>0&&chosen.length===waiting.length
  const checking=sessions.filter(s=>s.status!=="stopped").reduce((n,s)=>n+Math.max(0,s.shortlisted-s.analysed),0)
  const now=Date.now()/1000
  const plural=(n:number)=>n+" video"+(n===1?"":"s")
  async function act(ids:string[],action:"add"|"dismiss"){
    if(action==="dismiss"&&ids.length>1&&!window.confirm(`Dismiss ${plural(ids.length)}? Discovery won't offer them again.`)) return
    if(await submit("review",{ids,action},(action==="add"?"Added ":"Dismissed ")+plural(ids.length)+(action==="add"?" to your library":"")))
      setPicked(p=>p.filter(id=>!ids.includes(id)))
  }
  const targets=chosen.length?chosen:waiting.map(v=>v.id)
  return <section className="review">
    <div className="review-head">
      <h2>Review found outliers <span>{waiting.length} waiting</span></h2>
      {waiting.length>0&&<div className="row">
        <label className="check"><input type="checkbox" checked={all} onChange={()=>setPicked(all?[]:waiting.map(v=>v.id))}/>Select all</label>
        <button className="primary" disabled={busy} onClick={()=>act(targets,"add")}>
          <Plus/>{chosen.length?`Add selected (${chosen.length})`:"Add all to library"}</button>
        <button className="danger" disabled={busy} onClick={()=>act(targets,"dismiss")}>
          <X/>{chosen.length?`Dismiss selected (${chosen.length})`:"Dismiss all"}</button>
      </div>}
    </div>
    {checking>0&&<p className="muted">Checking {plural(checking)} from your scans. Outliers appear here as they're found.</p>}
    {!waiting.length?<p className="muted">Nothing to review yet. Run <b>Start auto-scan</b> in the extension and found outliers will appear here.</p>:
      <div className="grid">{waiting.map(v=>{
        const label=v.title||v.id, on=chosen.includes(v.id)
        return <article key={v.id} className={on?"selected":""}>
          <a className="card" href={v.url} target="_blank" rel="noopener noreferrer" title="Open on YouTube">
            <Cover v={v}/><span className="title" title={label}>{label}</span></a>
          <input aria-label={"Select "+label} type="checkbox" checked={on}
            onChange={()=>setPicked(on?chosen.filter(id=>id!==v.id):[...chosen,v.id])}/>
          <div className="channel">{v.channel||"Channel unknown"}</div>
          <div className="muted">{short(v.views)} views · {age(v.published,now)}</div>
          <div className="muted">{short(v.median)} median · {short(v.mean)} avg</div>
          <div className="review-actions">
            <button disabled={busy} onClick={()=>act([v.id],"add")}><Plus/>Add</button>
            <button className="danger" disabled={busy} onClick={()=>act([v.id],"dismiss")}><X/>Dismiss</button>
          </div>
        </article>})}</div>}
  </section>
}

export function Discovery({sessions,settings,submit,videos,busy}:{sessions:State["sessions"],settings:Settings,submit:Submit,
    videos:Video[],busy:boolean}){
  const current=sessions.find(s=>s.status==="active"||s.status==="paused")
  return <>
    <h1>Discovery</h1>
    <Review videos={videos} sessions={sessions} submit={submit} busy={busy}/>
    <section className="panel">
      <h2>Scan YouTube recommendations</h2>
      <p>In an Incognito window, watch a video like the ones you want, then go to the YouTube homepage. Open the Outlier Library extension and click <b>Start auto-scan</b>. It keeps scrolling and collecting until YouTube stops loading new videos (up to {settings.rounds} rounds, {settings.candidates} videos); keep the tab open and in front. Outliers it finds wait above for you to add or dismiss.</p>
      <div className="row">
        <span className="muted">{settings.multiplier}× minimum · {settings.min_views.toLocaleString()} views · {settings.days?settings.days+" days":"Any age"} · {settings.rounds} rounds</span>
        {current&&<><button onClick={()=>submit("discovery",{id:current.id,action:current.status==="active"?"pause":"resume"})}>
          {current.status==="active"?<><Pause/>Pause</>:<><Play/>Resume</>}</button>
          <button onClick={()=>submit("discovery",{id:current.id,action:"stop"})}><Square/>Stop</button></>}
      </div>
    </section>
    <h2>Session history</h2>
    {!sessions.length?<p>No discovery sessions yet.</p>:<div className="table-wrap"><table>
      <thead><tr><th>Started</th><th>Status</th><th>Rounds</th><th>Seen</th><th>Checked</th><th>Analysed</th>
      <th>Found</th><th>Skipped</th><th>Failed</th></tr></thead>
      <tbody>{sessions.map(s=><tr key={s.id}>
        <td>{stamp(s.started)}</td><td>{s.status}</td><td>{s.rounds}</td><td>{s.encountered}</td><td>{s.shortlisted}</td>
        <td>{s.analysed}</td><td>{s.saved}</td><td>{s.skipped}</td><td>{s.failed}</td>
      </tr>)}</tbody>
    </table></div>}
  </>
}


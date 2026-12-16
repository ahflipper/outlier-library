import {useEffect, useRef, useState} from "react"
import {Archive, ArchiveRestore, Check, ExternalLink, LoaderCircle, MoreHorizontal, RefreshCw, Trash2, VideoOff, X} from "lucide-react"
import {type Submit, type Video} from "./api"
import {age,date,duration,full,rising,score,short,stamp} from "./library"

export function Cover({v}:{v:Video}){
  const [broken,setBroken]=useState(false)
  return <div className="cover">
    {v.thumbnail&&!broken?<img src={v.thumbnail} alt="" loading="lazy" onError={()=>setBroken(true)}/>:
      v.status==="pending"?<LoaderCircle className="spin"/>:<VideoOff aria-label="No thumbnail"/>}
    {v.raw!=null&&<b title="Views divided by channel median">{score(v.raw)}</b>}
    {v.duration!=null&&<span>{duration(v.duration)}</span>}
  </div>
}

type ItemProps = {v:Video,submit:Submit}
export function Card({v,submit,selected,toggle,open,smart,showRising,now}:ItemProps & {
  selected:boolean,toggle:()=>void,open:()=>void,smart:boolean,showRising:boolean,now:number
}){
  const label=v.title||v.id
  return <article className={selected?"selected":""}>
    <button className="card" onClick={open} aria-label={"Details for "+label}>
      <Cover key={String(v.thumbnail)+v.refreshed} v={v}/>
      <span className="title" title={label}>{label}</span>
    </button>
    {!v.archived&&<input aria-label={"Select "+label} type="checkbox" checked={selected} onChange={toggle}/>}
    <button className="icon more" aria-label={"Actions for "+label} onClick={open}><MoreHorizontal/></button>
    <div className="channel">{v.channel||"Channel unknown"}</div>
    {v.status==="pending"?<span>Pending</span>:<>
      <div className="muted">{short(v.views)} views · <span title={date(v.published)}>{age(v.published,now)}</span></div>
      <div className="muted">{short(v.median)} median · {short(v.mean)} avg</div>
      <div className="flags">
        {v.fresh&&<strong>New</strong>}{v.used&&<span>Used</span>}
        {v.confidence==="low"&&<span>Low confidence</span>}
        {smart&&<span>Smart {score(v.smart)}</span>}
        {showRising&&<span>{short(rising(v))} views/day</span>}
        {v.refreshed!=null&&now-v.refreshed>=86400&&<span title={stamp(v.refreshed)}>Stale</span>}
      </div>
    </>}
    {v.status==="error"&&<div className="error">
      <span>{v.error||"Extraction failed"}</span>
      <button className="text" onClick={()=>submit("retry",{id:v.id})}>Retry</button>
    </div>}
  </article>
}

export function Details({v,submit,close,busy,failure,notice,offline}:ItemProps & {
  close:()=>void,busy:boolean,failure:string,notice:string,offline:boolean
}){
  const ref=useRef<HTMLDialogElement>(null)
  const [force,setForce]=useState(false)
  const [confirm,setConfirm]=useState(false)
  const [confirmDelete,setConfirmDelete]=useState(false)
  const [draft,setDraft]=useState(v.notes)
  useEffect(()=>{
    const dialog=ref.current!
    dialog.showModal()
    return ()=>dialog.close()
  },[])
  async function edit(data:object,message:string,exit=false){
    if(await submit("video",{id:v.id,...data},message)&&exit) close()
  }
  return <dialog ref={ref} aria-labelledby="detail-title" onCancel={close}>
    <div className="detail-top">
      <h2 id="detail-title">{v.title||v.id}</h2>
      <button aria-label="Close details" className="icon" onClick={close}><X/></button>
    </div>
    <div className="row">
      {v.channel_url?<a href={v.channel_url} target="_blank" rel="noopener noreferrer">{v.channel||v.channel_id}</a>:<span>{v.channel||"Unknown channel"}</span>}
      <a href={v.url} target="_blank" rel="noopener noreferrer"><ExternalLink/>Open original</a>
    </div>
    <dl>
      <div><dt>Views</dt><dd>{full(v.views)}</dd></div>
      <div><dt>Multiplier</dt><dd>{score(v.raw)}</dd></div>
      <div><dt>Peak</dt><dd>{score(v.peak)}</dd></div>
      <div><dt>Smart score</dt><dd>{score(v.smart)}</dd></div>
      <div><dt>Channel median</dt><dd>{full(v.median)}</dd></div>
      <div><dt>Channel average</dt><dd>{full(v.mean)}</dd></div>
      <div><dt>Samples</dt><dd>{full(v.sample)}</dd></div>
      <div><dt>Confidence</dt><dd>{v.confidence||"—"}</dd></div>
      <div><dt>Source</dt><dd>{v.source}</dd></div>
      <div><dt>Published</dt><dd>{date(v.published)}</dd></div>
      <div><dt>Added</dt><dd>{date(v.added)}</dd></div>
      <div><dt>Refreshed</dt><dd title={stamp(v.refreshed)}>{date(v.refreshed)}</dd></div>
    </dl>
    <p>Multiplier compares views to recent channel uploads. Smart score requires enough local observations at a similar video age. A dash means unavailable.</p>
    <details><summary>Snapshot history ({v.snapshots.length})</summary>
      <div className="table-wrap"><table><thead><tr><th>Recorded</th><th>Views</th><th>Multiplier</th><th>Smart</th></tr></thead>
        <tbody>{[...v.snapshots].sort((a,b)=>b.at-a.at).map((s,i)=>
          <tr key={i}><td>{stamp(s.at)}</td><td>{full(s.views)}</td><td>{score(s.raw)}</td><td>{score(s.smart)}</td></tr>)}</tbody>
      </table></div>
    </details>
    {v.error&&<div className="error">{v.error}<button onClick={()=>submit("retry",{id:v.id})}>Retry</button></div>}
    <fieldset disabled={busy||offline}>
      <label>Notes<textarea maxLength={20000} placeholder="What stood out?" value={draft} onChange={e=>setDraft(e.target.value)} rows={3}/></label>
      <div className="row">
        <button className="primary" disabled={draft===v.notes} onClick={()=>edit({notes:draft},"Notes saved")}>Save notes</button>
        <button onClick={()=>edit({used:!v.used},v.used?"Marked unused":"Marked used")}><Check/>Mark {v.used?"unused":"used"}</button>
        {v.fresh&&<button onClick={()=>edit({fresh:false},"Marked seen")}>Mark seen</button>}
        <button onClick={()=>edit({archived:!v.archived},v.archived?"Restored":"Archived",true)}>
          {v.archived?<><ArchiveRestore/>Restore</>:<><Archive/>Archive</>}</button>
        {v.source==="discovery"&&<button className="danger" onClick={()=>confirm?edit({reject:true},"Discovery rejected",true):setConfirm(true)}>
          {confirm?"Permanently reject":"Reject"}</button>}
        <button className="danger" onClick={async()=>{
          if(!confirmDelete) return setConfirmDelete(true)
          if(await submit("delete",{ids:[v.id]},"Video deleted")) close()
        }}><Trash2/>{confirmDelete?"Click again to delete":"Delete"}</button>
      </div>
      {!v.archived&&<div className="row">
        <button onClick={async()=>{if(await submit("refresh",{ids:[v.id],force},"Refresh submitted")) close()}}><RefreshCw/>Refresh video</button>
        <label className="check"><input type="checkbox" checked={force} onChange={e=>setForce(e.target.checked)}/>Include refreshed within 24h</label>
      </div>}
    </fieldset>
    {offline&&<p role="alert">Disconnected. Reconnecting…</p>}
    {failure&&<p role="alert" className="warning">{failure}</p>}
    {notice&&<p role="status">{notice}</p>}
  </dialog>
}


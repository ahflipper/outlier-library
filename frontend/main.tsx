import {createRoot} from "react-dom/client"
import {useEffect, useMemo, useState} from "react"
import {ArrowDown, ArrowUp, Check, Compass, Dices, Download, Library, Lightbulb, Archive, Plus, ScrollText, Power, RefreshCw, Search, Settings, SlidersHorizontal, Trash2, X} from "lucide-react"
import {useLibrary, shutdown, type InboxFile, type Submit, type State} from "./api"
import {Card, Details} from "./video"
import {Filters, RefreshStatus, Preferences, Discovery} from "./controls"
import {defaults, sorts, browse, type Filter, type Sort} from "./library"
import {TransferMenu} from "./transfer"
import {Ideas, forget} from "./ideas"
import {Guidelines} from "./guidelines"
import {decodeIds} from "./code"
import "./style.css"

function Capture({submit,busy}:{submit:Submit,busy:boolean}){
  const [text,setText]=useState("")
  const bulk=text.trim().split(/\s+/).length>1
  async function capture(){
    if(!text.trim()||busy) return
    // Share codes expand to their videos; anything else goes to the server as a link.
    const urls=text.trim().split(/\s+/).flatMap(t=>decodeIds(t)?.map(id=>"https://www.youtube.com/watch?v="+id)??[t])
    if(await submit("capture",{urls,source:"manual"})) setText("")
  }
  return <form className="capture" onSubmit={e=>{e.preventDefault();capture()}}>
    <textarea aria-label="YouTube URLs" rows={bulk?3:1} value={text} disabled={busy}
      placeholder="Paste YouTube links or a share code" onChange={e=>setText(e.target.value)}
      onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();capture()}}}/>
    <button className="primary" disabled={busy||!text.trim()}><Plus/> Add{bulk?" videos":""}</button>
  </form>
}


const pageSize=48
const navigation={Library,Discovery:Compass,Archive,Ideas:Lightbulb,Guidelines:ScrollText,Settings}
type Section=keyof typeof navigation

function preference(key:string,fallback:string) {
  try{return localStorage.getItem(key)??fallback}catch{return fallback}
}
function remember(key:string,value:string){
  try{localStorage.setItem(key,value)}catch{/* Preferences remain in memory. */}
}

/** The open tab lives in the address (#guidelines), so a refresh reopens it and Back returns to the previous tab. */
function sectionFromHash():Section{
  const name=decodeURIComponent(location.hash.slice(1)).toLowerCase()
  return (Object.keys(navigation) as Section[]).find(s=>s.toLowerCase()===name)??"Library"
}
function useSection():[Section,(next:Section)=>void]{
  const [section,setSection]=useState<Section>(sectionFromHash)
  useEffect(()=>{
    const follow=()=>setSection(sectionFromHash())
    window.addEventListener("hashchange",follow)
    return ()=>window.removeEventListener("hashchange",follow)
  },[])
  function navigate(next:Section){
    setSection(next)
    if(sectionFromHash()!==next) location.hash=next.toLowerCase()
  }
  return [section,navigate]
}

type Client=ReturnType<typeof useLibrary>
function Gallery({archive,state,client}:{archive:boolean,state:State,client:Client}){
  const {submit,busy,notice,failure,offline,setFailure}=client
  const [filter,setFilter]=useState(defaults)
  const [sort,setSort]=useState<Sort>(()=>Object.hasOwn(sorts,preference("sort",""))?preference("sort","") as Sort:"added")
  const [ascending,setAscending]=useState(()=>preference("asc","")==="true")
  const [smart,setSmart]=useState(()=>preference("smart","")==="true")
  const [page,setPage]=useState(1)
  const [showFilters,setShowFilters]=useState(false)
  const [selection,select]=useState<string[]>([])
  const [force,setForce]=useState(false)
  const [id,setId]=useState<string>()
  const [now,setNow]=useState(()=>Date.now()/1000)
  useEffect(()=>{
    const timer=setInterval(()=>setNow(Date.now()/1000),60000)
    return ()=>clearInterval(timer)
  },[])
  function change(part:Partial<Filter>){
    setPage(1)
    setFilter({...filter,...part})
    select([])
  }
  function open(next?:string){setFailure(""); setId(next)}
  const videos=useMemo(()=>state.videos.filter(v=>v.archived===archive&&!v.review),[state.videos,archive])
  const results=useMemo(()=>browse(videos,filter,sort,ascending),[videos,filter,sort,ascending])
  const numPages=Math.ceil(results.length/pageSize)
  const current=Math.max(1,Math.min(page,numPages))
  const items=results.slice((current-1)*pageSize,current*pageSize)
  const detail=videos.find(v=>v.id===id)
  const checked=results.filter(v=>selection.includes(v.id)).map(v=>v.id)
  const allChecked=items.length>0&&items.every(v=>checked.includes(v.id))
  const available=results.filter(v=>v.raw!=null&&v.raw>1)
  const applied=Object.keys(defaults).filter(k=>k!=="query"&&k!=="dateField"&&filter[k as keyof Filter]!==defaults[k as keyof Filter]).length

  async function refresh(){
    if(await submit("refresh",{ids:checked.length?checked:null,force},"Refresh submitted")){
      setForce(false)
      select([])
    }
  }
  async function remove(){
    const n=checked.length
    if(!window.confirm(`Delete ${n} video${n===1?"":"s"} from your library? This removes their history and can't be undone.`)) return
    if(await submit("delete",{ids:checked},`Deleted ${n} video${n===1?"":"s"}`)) select([])
  }
  function paginate(next:number){
    setPage(next)
    window.scrollTo(0,0)
  }
  return <>
    <div className="heading">
      <h1>{archive?"Archive":"Library"} <small>{results.length===videos.length?videos.length:results.length+" of "+videos.length}</small></h1>
      {!archive&&<Capture submit={async(...args)=>{
        const ok=await submit(...args)
        if(ok){
          change(defaults);setSort("added");setAscending(false)
        }
        return ok
      }} busy={busy||offline}/>}
    </div>
    <div className="toolbar">
      <div className="search grow"><Search/>
        <input aria-label="Search title or channel" type="search" placeholder="Search title or channel" value={filter.query}
          onChange={e=>change({query:e.target.value})}/>
      </div>
      <button aria-expanded={showFilters} className={showFilters||applied?"active":""} onClick={()=>setShowFilters(!showFilters)}>
        <SlidersHorizontal/>Filters{applied?" ("+applied+")":""}</button>
      <div className="sort">
        <select aria-label="Sort by" value={sort} onChange={e=>{setSort(e.target.value as Sort);remember("sort",e.target.value);setPage(1)}}>
          {Object.entries(sorts).map(([field,title])=><option key={field} value={field}>{title}</option>)}
        </select>
        <button aria-label={ascending?"Sort descending":"Sort ascending"} onClick={()=>{
          setAscending(!ascending);remember("asc",String(!ascending));setPage(1)
        }}>{ascending?<ArrowUp/>:<ArrowDown/>}</button>
      </div>
      <button disabled={!available.length} title="Random video above 1× from these results"
        onClick={()=>open(available[Math.floor(Math.random()*available.length)].id)}><Dices/>Random outlier</button>
    </div>
    {showFilters&&<Filters f={filter} change={change} clear={()=>change(defaults)}/>}
    {videos.length>0&&<div className="tools">
      {!archive&&<>
        <label className="check"><input type="checkbox" checked={allChecked} disabled={!items.length}
          onChange={()=>select(allChecked?checked.filter(i=>!items.some(v=>v.id===i)):[...new Set([...checked,...items.map(v=>v.id)])])}/>Select page</label>
        {checked.length>0&&<button className="text" onClick={()=>select([])}><X/>Clear {checked.length}</button>}
        {checked.length>0&&<button className="danger" disabled={busy||offline} onClick={remove}>
          <Trash2/>Delete selected ({checked.length})</button>}
      </>}
      <label className="check"><input type="checkbox" checked={smart} onChange={()=>{
        remember("smart",String(!smart));setSmart(!smart)
      }}/>Smart score</label>
      {!archive&&<div className="row right">
        <label className="check"><input type="checkbox" checked={force} onChange={e=>setForce(e.target.checked)}/>Include refreshed within 24h</label>
        <button disabled={busy||offline||state.queue.queued+state.queue.running>0} onClick={refresh}
          title={checked.length?"Refresh checked videos":"Refresh the entire active library, including hidden results"}>
          <RefreshCw/>{checked.length?"Refresh selected ("+checked.length+")":"Refresh all"}</button>
      </div>}
    </div>}
    {!items.length?<section className="empty">
      {videos.length?<><h2>No matching videos</h2><button onClick={()=>change(defaults)}>Clear filters</button></>:
        archive?<><Archive/><h2>Your archive is empty</h2><p>Open a video and choose Archive to move it here.</p></>:
        <><Library/><h2>Your library is empty</h2><p>Paste YouTube links above or capture a video with the extension.</p></>}
    </section>:<div className="grid">{items.map(v=>
      <Card key={v.id} v={v} submit={submit} selected={checked.includes(v.id)} now={now}
        toggle={()=>select(checked.includes(v.id)?checked.filter(key=>key!==v.id):[...checked,v.id])}
        open={()=>open(v.id)} smart={smart} showRising={sort==="rising"}/>
    )}</div>}
    {numPages>1&&<div className="pagination">
      <button disabled={current<=1} onClick={()=>paginate(current-1)}>Previous</button>
      <label className="check">Page <select aria-label="Page number" value={current} onChange={e=>paginate(Number(e.target.value))}>
        {Array.from({length:numPages},(_,i)=><option key={i}>{i+1}</option>)}
      </select> of {numPages}</label>
      <button disabled={current===numPages} onClick={()=>paginate(current+1)}>Next</button>
    </div>}
    {detail&&<Details key={id} v={detail} submit={submit} close={()=>open()} busy={busy} failure={failure} notice={notice} offline={offline}/>}
  </>
}

function App({closed}:{closed:()=>void}){
  const client=useLibrary()
  const {state,submit,notice,failure,offline,setFailure,token}=client
  const [section,navigate]=useSection()
  const waiting=state?.videos.filter(v=>v.review).length??0
  const [incoming,setIncoming]=useState<InboxFile>()
  const [handled,setHandled]=useState<string[]>([])
  const arrived=state?.inbox?.find(f=>!handled.includes(f.key))
  function dismiss(file:InboxFile){
    setHandled(h=>[...h,file.key])
    forget(file.key)
  }
  const [closing,setClosing]=useState(false)
  async function close(){
    const jobs=state?state.queue.queued+state.queue.running:0
    if(jobs&&!window.confirm(jobs+" queued job"+(jobs>1?"s":"")+" will wait until you start Outlier again. Close the server?")) return
    setClosing(true)
    try{
      await shutdown()
      closed()
    }catch(e){
      setFailure(e instanceof Error?e.message:"Could not close the server.")
      setClosing(false)
    }
  }
  return <>
    <header><div className="wrap">
      <strong className="brand"><svg width="25" height="24" viewBox="0 0 25 24" aria-hidden="true">
        <path d="M1 14h6v9H1zM9 9h6v14H9z" fill="currentColor"/><path d="M17 1h6v22h-6z" fill="#d94c15"/>
      </svg>Outlier</strong>
      <nav>{(Object.keys(navigation) as Section[]).map(name=>{
        const Icon=navigation[name]
        return <button key={name} aria-current={section===name?"page":undefined} onClick={()=>{
          navigate(name);setFailure("");window.scrollTo(0,0)
        }}><Icon/>{name}{name==="Discovery"&&waiting>0&&<span className="badge" aria-hidden="true" title={waiting+" found outliers to review"}>{waiting}</span>}</button>
      })}</nav>
      <div className="header-actions">
      <span className={"connection "+(offline?"off":state?"on":"")}>{offline?"Disconnected":state?"Connected":"Connecting…"}</span>
      {state&&<TransferMenu results={state.videos.filter(v=>!v.archived&&!v.review)} guidelines={state.guidelines??[]} busy={client.busy||offline}
        failed={setFailure} importIds={client.importIds}/>}
      <button className="quit" disabled={offline||!state||closing} onClick={close}
        title="Stop the Outlier server on this computer"><Power/>{closing?"Closing…":"Close server"}</button>
      </div>
    </div></header>
    <main className="wrap">
      {offline&&<div role="alert" className="panel warning">Disconnected. Start Outlier Library from its taskbar button. Reconnecting automatically…</div>}
      {state?<>
        <RefreshStatus key={client.refreshVersion} q={state.queue} submit={submit}/>
        {arrived&&!incoming&&<section className="panel arrived" role="status">
          <div><strong>New idea received</strong><div className="muted">{arrived.name.replace(/\.idea$/,"")} · in your Downloads</div></div>
          <div className="row">
            <button className="primary" onClick={()=>{setHandled(h=>[...h,arrived.key]);setIncoming(arrived);navigate("Ideas")}}>
              <Download/>Import</button>
            <button className="icon" aria-label="Dismiss" title="Don't offer this file again" onClick={()=>dismiss(arrived)}><X/></button>
          </div>
        </section>}
        {section==="Settings"?<Preferences settings={state.settings} submit={submit} token={token}/>:
          section==="Ideas"?<Ideas state={state} importIds={client.importIds} failed={setFailure}
            incoming={incoming} received={()=>setIncoming(undefined)}/>:
          section==="Guidelines"?<Guidelines state={state} failed={setFailure}/>:
          section==="Discovery"?<Discovery sessions={state.sessions} settings={state.settings} submit={submit} videos={state.videos} busy={client.busy||offline}/>:
          <Gallery key={section} archive={section==="Archive"} state={state} client={client}/>}
      </>:!offline&&<div className="empty" role="status">Loading library…</div>}
    </main>
    <div className="toast">
      {failure&&<div role="alert"><span>{failure}</span><button className="icon" aria-label="Dismiss error" onClick={()=>setFailure("")}><X/></button></div>}
      {notice&&<div role="status"><Check/>{notice}</div>}
    </div>
  </>
}
function Root(){
  const [closed,setClosed]=useState(false)
  useEffect(()=>{
    if(!closed) return
    document.title="Outlier Library (closed)"
    window.close() // Browsers only allow this for tabs a script or launcher opened; otherwise the page below stays.
  },[closed])
  // Unmounting App also stops its polling, so the closed page never reports "Disconnected".
  return closed?<main className="wrap"><section className="empty" role="status">
    <Power/><h2>Outlier Library is closed</h2>
    <p>The server has stopped. You can close this tab. Click Outlier Library on your taskbar to start it again.</p>
  </section></main>:<App closed={()=>setClosed(true)}/>
}
createRoot(document.getElementById("root")!).render(<Root/>)



import {useEffect, useMemo, useRef, useState, type ReactNode} from "react"
import {Check, Copy, Download, FileUp, ImagePlus, Lightbulb, Plus, Search, Trash2, VideoOff, X} from "lucide-react"
import {request, type Idea, type InboxFile, type State, type Video} from "./api"
import {score} from "./library"
import {readImport} from "./transfer"
import {fileName, ideaKey, readIdeaFile, toBase64, writeIdeaFile} from "./ideafile"

type Fields = Omit<Idea,"id"|"created"|"updated">
const blank:Fields = {topic:"",description:"",notes:"",titles:[],thumbnails:[],outliers:[],shots:[]}
const fields = ({topic,description,notes,titles,thumbnails,outliers,shots}:Idea):Fields =>
  ({topic,description,notes,titles,thumbnails,outliers,shots})
const plural = (n:number,word:string)=>n+" "+word+(n===1?"":"s")

/** Screenshots are shrunk to at most 1920 px wide and stored as WebP, which keeps them small. */
async function shrink(file:Blob):Promise<string>{
  const bitmap=await createImageBitmap(file)
  const scale=Math.min(1,1920/bitmap.width)
  const canvas=document.createElement("canvas")
  canvas.width=Math.round(bitmap.width*scale)
  canvas.height=Math.round(bitmap.height*scale)
  canvas.getContext("2d")!.drawImage(bitmap,0,0,canvas.width,canvas.height)
  bitmap.close()
  const blob=await new Promise<Blob>((done,fail)=>canvas.toBlob(b=>b?done(b):fail(Error("Could not read that image.")),"image/webp",.88))
  return toBase64(new Uint8Array(await blob.arrayBuffer()))
}

type Props = {state:State, importIds:(ids:string[])=>Promise<boolean>, failed:(message:string)=>void,
  incoming?:InboxFile, received:()=>void}
/** Stops this computer offering the file again (it was imported, sent from here, or dismissed). */
export const forget=(key:string)=>request("inbox/seen",{key}).catch(()=>undefined)

export function Ideas({state,importIds,failed,incoming,received}:Props){
  // This page owns the ideas while it is open, so polling never overwrites what you are typing.
  const [ideas,setIdeas]=useState<Idea[]>(state.ideas??[])
  const [openId,setOpenId]=useState<string|undefined>(state.ideas?.[0]?.id)
  const timers=useRef(new Map<string,number>())
  const pending=useRef(new Map<string,Idea>())
  const chain=useRef(Promise.resolve())
  const filePicker=useRef<HTMLInputElement>(null)
  const [importing,setImporting]=useState(false)
  const current=ideas.find(i=>i.id===openId)??ideas[0]

  function persist(id:string){
    const idea=pending.current.get(id)
    pending.current.delete(id)
    timers.current.delete(id)
    if(!idea) return
    chain.current=chain.current.then(()=>request("idea",{id,...fields(idea)}))
      .then(()=>undefined,(e:unknown)=>failed("Idea not saved: "+(e instanceof Error?e.message:"try again")))
  }
  function change(idea:Idea){
    setIdeas(list=>list.map(i=>i.id===idea.id?idea:i))
    pending.current.set(idea.id,idea)
    clearTimeout(timers.current.get(idea.id))
    timers.current.set(idea.id,window.setTimeout(()=>persist(idea.id),500))
  }
  useEffect(()=>{
    const flush=()=>{ for(const id of [...pending.current.keys()]) persist(id) }
    window.addEventListener("beforeunload",flush)
    return ()=>{ window.removeEventListener("beforeunload",flush); for(const t of timers.current.values()) clearTimeout(t); flush() }
  },[]) // eslint-disable-line react-hooks/exhaustive-deps

  async function create(){
    try{
      const idea=await request<Idea>("idea",blank)
      setIdeas(list=>[idea,...list])
      setOpenId(idea.id)
    }catch(e){ failed(e instanceof Error?e.message:"Could not create the idea.") }
  }
  async function remove(idea:Idea){
    if(!window.confirm(`Delete "${idea.topic||"Untitled idea"}" and its screenshots? Outliers stay in your Library.`)) return
    clearTimeout(timers.current.get(idea.id))
    pending.current.delete(idea.id)
    try{
      await chain.current
      await request("idea/delete",{id:idea.id})
      setIdeas(list=>list.filter(i=>i.id!==idea.id))
      setOpenId(undefined)
    }catch(e){ failed(e instanceof Error?e.message:"Could not delete the idea.") }
  }

  /** Opens a .idea file as a new idea: its screenshots are stored here and its outliers join the Library. */
  async function importFile(file:Blob){
    setImporting(true)
    try{
      const data=await readIdeaFile(file)
      const key=ideaKey(new Uint8Array(await file.slice(0,64).arrayBuffer()))
      const shots:string[]=[]
      for(const bytes of data.shots) shots.push((await request<{id:string}>("shot",{data:toBase64(bytes)})).id)
      const outliers=data.outliers.filter((o,i)=>data.outliers.findIndex(x=>x.id===o.id)===i)
      const known=new Set(state.videos.map(v=>v.id))
      const missing=outliers.map(o=>o.id).filter(id=>!known.has(id))
      if(missing.length) await importIds(missing)
      const {topic,description,notes,titles,thumbnails}=data
      const idea=await request<Idea>("idea",{topic,description,notes,titles,thumbnails,outliers,shots})
      setIdeas(list=>[idea,...list])
      setOpenId(idea.id)
      await forget(key)
    }catch(e){ failed(e instanceof Error?e.message:"Could not import that file.") }
    finally{ setImporting(false) }
  }
  // A file received in Downloads that you chose to import from the banner.
  const handled=useRef("")
  useEffect(()=>{
    if(!incoming||handled.current===incoming.key) return
    handled.current=incoming.key
    request<{data:string}>("inbox/read",{name:incoming.name})
      .then(({data})=>importFile(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))])),
        (e:unknown)=>failed(e instanceof Error?e.message:"Could not open that file."))
      .finally(received)
  },[incoming]) // eslint-disable-line react-hooks/exhaustive-deps
  const importButton=<>
    <button className="import" disabled={importing} onClick={()=>filePicker.current?.click()}>
      <FileUp/>{importing?"Importing…":"Import .idea file"}</button>
    <input ref={filePicker} type="file" accept=".idea" hidden aria-label="Choose a .idea file"
      onChange={e=>{const f=e.target.files?.[0]; e.target.value=""; if(f) importFile(f)}}/>
  </>

  if(!current) return importing?<section className="empty" role="status"><Lightbulb/><h2>Importing idea…</h2></section>:
    <section className="empty"><Lightbulb/><h2>No ideas yet</h2>
    <p>Start an idea to collect a topic, screenshots, outliers and notes in one place.</p>
    <div className="row center"><button className="primary" onClick={create}><Plus/>New idea</button>{importButton}</div></section>

  return <div className="ideas">
    <aside className="idea-list">
      <div className="idea-list-head"><h1>Ideas <small>{ideas.length}</small></h1>
        <button className="primary" onClick={create} aria-label="New idea" title="New idea"><Plus/>New</button></div>
      {ideas.map(i=><button key={i.id} className={i.id===current?.id?"current":""} aria-current={i.id===current?.id||undefined}
        onClick={()=>setOpenId(i.id)}>
        <b>{i.topic.trim()||"Untitled idea"}</b>
        <span>{i.outliers.length||i.shots.length?plural(i.outliers.length,"outlier")+" · "+plural(i.shots.length,"screenshot"):"Empty"}</span>
      </button>)}
      <div className="idea-list-foot">{importButton}</div>
    </aside>
    <IdeaPage key={current.id} idea={current} change={change} remove={()=>remove(current)}
      videos={state.videos} importIds={importIds} failed={failed}/>
  </div>
}

function IdeaPage({idea,change,remove,videos,importIds,failed}:{idea:Idea,change:(idea:Idea)=>void,remove:()=>void,
  videos:Video[],importIds:(ids:string[])=>Promise<boolean>,failed:(message:string)=>void}){
  const set=(part:Partial<Idea>)=>change({...idea,...part})
  const latest=useRef(idea)
  latest.current=idea
  const [uploading,setUploading]=useState(0)
  const [viewing,setViewing]=useState<string>()
  const [adding,setAdding]=useState(false)
  const [saving,setSaving]=useState(false)
  const [copying,setCopying]=useState<""|"busy"|"done">("")
  const picker=useRef<HTMLInputElement>(null)
  const library=useMemo(()=>new Map(videos.map(v=>[v.id,v])),[videos])

  async function addShots(files:Blob[]){
    const images=files.filter(f=>f.type.startsWith("image/"))
    if(!images.length) return failed("That isn't an image. Paste or drop a screenshot.")
    setUploading(n=>n+images.length)
    for(const file of images){
      try{
        const {id}=await request<{id:string}>("shot",{data:await shrink(file)})
        change({...latest.current,shots:[...latest.current.shots,id]})
      }catch(e){ failed(e instanceof Error?e.message:"Could not add the screenshot.") }
      finally{ setUploading(n=>n-1) }
    }
  }
  async function copyFile(){
    setCopying("busy")
    try{
      const blob=await writeIdeaFile(latest.current)
      await request("idea/copy",{name:fileName(latest.current.topic),data:toBase64(new Uint8Array(await blob.arrayBuffer()))})
      setCopying("done")
      setTimeout(()=>setCopying(c=>c==="done"?"":c),6000)
    }catch(e){ setCopying(""); failed(e instanceof Error?e.message:"Could not copy the idea.") }
  }
  async function saveFile(){
    setSaving(true)
    try{
      const blob=await writeIdeaFile(latest.current)
      forget(ideaKey(new Uint8Array(await blob.slice(0,64).arrayBuffer()))) // so your own Downloads copy isn't offered back to you
      const url=URL.createObjectURL(blob)
      const link=document.createElement("a")
      link.href=url
      link.download=fileName(latest.current.topic)
      link.click()
      setTimeout(()=>URL.revokeObjectURL(url),60000)
    }catch(e){ failed(e instanceof Error?e.message:"Could not save the idea file.") }
    finally{ setSaving(false) }
  }
  async function addOutliers(ids:string[]){
    const fresh=ids.filter(id=>!latest.current.outliers.some(o=>o.id===id))
    if(!fresh.length) return true
    const missing=fresh.filter(id=>!library.has(id))
    if(missing.length&&!await importIds(missing)) return false
    change({...latest.current,outliers:[...latest.current.outliers,...fresh.map(id=>({id,note:""}))]})
    return true
  }
  useEffect(()=>{
    function paste(e:ClipboardEvent){
      if(document.querySelector("dialog[open]")) return
      const files=[...e.clipboardData?.files??[]].filter(f=>f.type.startsWith("image/"))
      if(files.length){ e.preventDefault(); addShots(files); return }
      const target=e.target as HTMLElement
      if(target.closest("input,textarea")) return // ordinary typing
      const {ids}=readImport(e.clipboardData?.getData("text")??"")
      if(ids.length){ e.preventDefault(); addOutliers(ids) }
    }
    document.addEventListener("paste",paste)
    return ()=>document.removeEventListener("paste",paste)
  })

  return <div className="idea">
    <div className="idea-main">
      <div className="idea-head"><div>
        <div className="eyebrow">Topic</div>
        <textarea className="topic" aria-label="Topic" rows={1} placeholder="Untitled idea" value={idea.topic} autoFocus={!idea.topic}
          onChange={e=>set({topic:e.target.value.replace(/\n/g," ")})}
          onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();e.currentTarget.blur()}}}/>
        <textarea className="describe" aria-label="Description" rows={1} placeholder="Add a short description or angle"
          value={idea.description} onChange={e=>set({description:e.target.value})}/>
      </div>
        <div className="idea-actions">
          <button className="primary" disabled={copying==="busy"||uploading>0} onClick={copyFile}
            title="Copy this idea as a file, then press Ctrl+V in a WhatsApp chat to send it">
            {copying==="done"?<><Check/>Copied! Ctrl+V in WhatsApp</>:<><Copy/>{copying==="busy"?"Copying…":"Copy to send"}</>}</button>
          <button disabled={saving||uploading>0} onClick={saveFile} title="Save this idea and its screenshots as a .idea file">
            <Download/>{saving?"Saving…":"Save as .idea"}</button>
        </div>
      </div>

      <section onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();addShots([...e.dataTransfer.files])}}>
        <h2>Screenshots <span>Press Ctrl+V anywhere on this page to paste, or drop images here</span></h2>
        <div className="shots">
          {idea.shots.map(shot=><div key={shot} className="shot">
            <button className="card" aria-label="View screenshot" onClick={()=>setViewing(shot)}><img src={"/shot/"+shot} alt=""/></button>
            <button className="icon remove" aria-label="Remove screenshot" onClick={()=>set({shots:idea.shots.filter(s=>s!==shot)})}><X/></button>
          </div>)}
          {Array.from({length:uploading},(_,i)=><div key={"u"+i} className="shot adding">Adding screenshot…</div>)}
        </div>
        <button className="shot-add" onClick={()=>picker.current?.click()}><ImagePlus/>Paste, drop or choose a screenshot</button>
        <div>
          <input ref={picker} type="file" accept="image/*" multiple hidden onChange={e=>{addShots([...e.target.files??[]]);e.target.value=""}}/>
        </div>
      </section>

      <section>
        <h2>Outliers <span>Paste a YouTube link or code, or add from your Library</span></h2>
        <div className="idea-outliers">
          {idea.outliers.map((o,i)=>{
            const v=library.get(o.id)
            const label=v?.title||(v?.status==="pending"?"Loading details…":o.id)
            return <div key={o.id} className="idea-outlier">
              <a className="cover" href={"https://www.youtube.com/watch?v="+o.id} target="_blank" rel="noreferrer" title="Open on YouTube">
                {v?.thumbnail?<img src={v.thumbnail} alt=""/>:<VideoOff aria-label="No thumbnail"/>}
                {v?.raw!=null&&<b>{score(v.raw)}</b>}
              </a>
              <button className="icon remove" aria-label={"Remove "+label+" from this idea"}
                onClick={()=>set({outliers:idea.outliers.filter(x=>x.id!==o.id)})}><X/></button>
              <div className="title" title={label}>{label}</div>
              {!v&&<div className="muted">Not in your Library</div>}
              <input className="note" aria-label={"Note for "+label} placeholder="Add a note…" value={o.note}
                onChange={e=>set({outliers:idea.outliers.map((x,j)=>j===i?{...x,note:e.target.value}:x)})}/>
            </div>
          })}
          <button className="idea-outlier add" onClick={()=>setAdding(true)}><Plus/>Add outlier</button>
        </div>
      </section>
      <button className="text delete" onClick={remove}><Trash2/>Delete idea</button>
    </div>

    <div className="idea-side">
      <section className="panel"><h2>Notes</h2>
        <textarea aria-label="Notes" rows={6} placeholder="Angles, script thoughts, anything" value={idea.notes}
          onChange={e=>set({notes:e.target.value})}/></section>
      <section className="panel"><h2>Title ideas</h2>
        <Items items={idea.titles} label="title" change={titles=>set({titles})}/></section>
      <section className="panel"><h2>Thumbnail ideas</h2>
        <Items items={idea.thumbnails} label="thumbnail idea" change={thumbnails=>set({thumbnails})}/></section>
    </div>

    {viewing&&<Viewer shot={viewing} close={()=>setViewing(undefined)}/>}
    {adding&&<AddOutliers videos={videos} chosen={idea.outliers.map(o=>o.id)} add={addOutliers} close={()=>setAdding(false)}/>}
  </div>
}

function Items({items,label,change}:{items:string[],label:string,change:(items:string[])=>void}){
  const [draft,setDraft]=useState("")
  function add(){
    if(!draft.trim()) return
    change([...items,draft.trim()])
    setDraft("")
  }
  return <div className="items">
    {items.map((item,i)=><div key={i} className="row">
      <textarea aria-label={label+" "+(i+1)} rows={1} value={item} onChange={e=>change(items.map((x,j)=>j===i?e.target.value:x))}
        onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();e.currentTarget.blur()}}}/>
      <button className="icon" aria-label={"Remove "+label} onClick={()=>change(items.filter((_,j)=>j!==i))}><X/></button>
    </div>)}
    <input aria-label={"Add a "+label} placeholder={"+ Add "+label+", then press Enter"} value={draft}
      onChange={e=>setDraft(e.target.value)} onBlur={add} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();add()}}}/>
  </div>
}

function Modal({label,close,children,className=""}:{label:string,close:()=>void,children:ReactNode,className?:string}){
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const dialog=ref.current!
    dialog.showModal()
    return ()=>dialog.close()
  },[])
  return <dialog ref={ref} aria-label={label} className={className} onClose={close}
    onClick={e=>{if(e.target===ref.current) close()}}>{children}</dialog>
}

function Viewer({shot,close}:{shot:string,close:()=>void}){
  return <Modal label="Screenshot" close={close} className="viewer">
    <button className="icon close" aria-label="Close" onClick={close}><X/></button>
    <img src={"/shot/"+shot} alt="Screenshot"/>
  </Modal>
}

function AddOutliers({videos,chosen,add,close}:{videos:Video[],chosen:string[],add:(ids:string[])=>Promise<boolean>,close:()=>void}){
  const [query,setQuery]=useState("")
  const [links,setLinks]=useState("")
  const [error,setError]=useState("")
  const found=useMemo(()=>{
    const q=query.trim().toLowerCase()
    return videos.filter(v=>!v.archived&&!v.review&&(!q||[v.title,v.channel,v.id].some(t=>t?.toLowerCase().includes(q))))
      .sort((a,b)=>(b.raw??-1)-(a.raw??-1)).slice(0,60)
  },[videos,query])
  async function paste(){
    const {ids,damaged}=readImport(links)
    if(damaged) return setError("That code is damaged or incomplete. Copy the whole code again.")
    if(!ids.length) return setError("No YouTube links or code found.")
    if(await add(ids)) close()
  }
  return <Modal label="Add outliers" close={close} className="picker">
    <div className="detail-top"><h2>Add outliers</h2><button className="icon" aria-label="Close" onClick={close}><X/></button></div>
    <div className="row">
      <input className="grow" aria-label="YouTube links or code" placeholder="Paste YouTube links or a code" value={links}
        onChange={e=>{setLinks(e.target.value);setError("")}} onKeyDown={e=>{if(e.key==="Enter") paste()}}/>
      <button disabled={!links.trim()} onClick={paste}>Add</button>
    </div>
    {error&&<p className="error">{error}</p>}
    <div className="search"><Search/><input type="search" aria-label="Search your Library" placeholder="Or search your Library"
      value={query} onChange={e=>setQuery(e.target.value)}/></div>
    <div className="pick-list">
      {!found.length&&<p>No matching videos in your Library.</p>}
      {found.map(v=>{
        const added=chosen.includes(v.id)
        return <button key={v.id} disabled={added} onClick={()=>add([v.id])}>
          <span className="cover">{v.thumbnail?<img src={v.thumbnail} alt=""/>:<VideoOff aria-hidden="true"/>}</span>
          <span className="pick-text"><b>{v.title||v.id}</b><span>{v.channel||"Channel unknown"} · {score(v.raw)}</span></span>
          <span className="muted">{added?"Added":"Add"}</span>
        </button>
      })}
    </div>
    <div className="row right"><button className="primary" onClick={close}>Done</button></div>
  </Modal>
}

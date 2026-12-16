import {useEffect, useRef, useState} from "react"
import {Check, Copy, Download, Eye, FileUp, Send, Lock, LockOpen, Pencil, Plus, ScrollText, Trash2} from "lucide-react"
import {request, type Guideline, type State} from "./api"
import {copyText} from "./transfer"
import {Markdown} from "./markdown"

type Props = {state:State, failed:(message:string)=>void}
/** The file a guideline is sent as. Import text file turns the name back into the guideline's name. */
export const mdName=(name:string)=>(name.replace(/[\\/:*?"<>|\x00-\x1f]/g," ").replace(/\s+/g," ").trim()
  .replace(/[. ]+$/,"").slice(0,100)||"Guideline")+".md"
const words=(text:string)=>{const n=text.trim()?text.trim().split(/\s+/).length:0; return n+" word"+(n===1?"":"s")}

/** Saved instructions (for example AI-written title rules) to paste into an AI alongside exported outliers. */
export function Guidelines({state,failed}:Props){
  // This page owns the guidelines while it is open, so polling never overwrites what you are typing.
  const [list,setList]=useState<Guideline[]>(state.guidelines??[])
  const [openId,setOpenId]=useState<string|undefined>(state.guidelines?.[0]?.id)
  const timers=useRef(new Map<string,number>())
  const pending=useRef(new Map<string,Guideline>())
  const chain=useRef(Promise.resolve())
  const filePicker=useRef<HTMLInputElement>(null)
  const current=list.find(g=>g.id===openId)??list[0]

  function persist(id:string){
    const g=pending.current.get(id)
    pending.current.delete(id)
    timers.current.delete(id)
    if(!g) return
    chain.current=chain.current.then(()=>request("guideline",{id,name:g.name,text:g.text,locked:!!g.locked}))
      .then(()=>undefined,(e:unknown)=>failed("Guideline not saved: "+(e instanceof Error?e.message:"try again")))
  }
  /** Locking saves at once, so the lock never waits behind the typing delay. */
  function setLocked(g:Guideline,locked:boolean){
    const next={...g,locked}
    setList(all=>all.map(x=>x.id===g.id?next:x))
    clearTimeout(timers.current.get(g.id))
    pending.current.set(g.id,next)
    persist(g.id)
  }
  function change(g:Guideline){
    if(g.locked) return
    setList(all=>all.map(x=>x.id===g.id?g:x))
    pending.current.set(g.id,g)
    clearTimeout(timers.current.get(g.id))
    timers.current.set(g.id,window.setTimeout(()=>persist(g.id),500))
  }
  useEffect(()=>{
    const flush=()=>{ for(const id of [...pending.current.keys()]) persist(id) }
    window.addEventListener("beforeunload",flush)
    return ()=>{ window.removeEventListener("beforeunload",flush); for(const t of timers.current.values()) clearTimeout(t); flush() }
  },[]) // eslint-disable-line react-hooks/exhaustive-deps

  async function create(name="",text=""){
    try{
      const g=await request<Guideline>("guideline",{name,text})
      setList(all=>[g,...all])
      setOpenId(g.id)
    }catch(e){ failed(e instanceof Error?e.message:"Could not create the guideline.") }
  }
  async function remove(g:Guideline){
    if(!window.confirm(`Delete the guideline "${g.name||"Untitled guideline"}"?`)) return
    clearTimeout(timers.current.get(g.id))
    pending.current.delete(g.id)
    try{
      await chain.current
      await request("guideline/delete",{id:g.id})
      setList(all=>all.filter(x=>x.id!==g.id))
      setOpenId(undefined)
    }catch(e){ failed(e instanceof Error?e.message:"Could not delete the guideline.") }
  }
  async function importFile(file:File){
    try{ await create(file.name.replace(/\.(txt|md|markdown)$/i,""),await file.text()) }
    catch{ failed("Could not read that file.") }
  }
  const importButton=<>
    <button className="import" onClick={()=>filePicker.current?.click()}><FileUp/>Import text file</button>
    <input ref={filePicker} type="file" accept=".txt,.md,.markdown,text/plain" hidden aria-label="Choose a text file"
      onChange={e=>{const f=e.target.files?.[0]; e.target.value=""; if(f) importFile(f)}}/>
  </>

  if(!current) return <section className="empty"><ScrollText/><h2>No guidelines yet</h2>
    <p>Save instructions you give an AI, such as rules for writing titles. Copy one here, or attach it to Export → Copy as JSON for AI.</p>
    <div className="row center"><button className="primary" onClick={()=>create()}><Plus/>New guideline</button>{importButton}</div></section>

  return <div className="ideas">
    <aside className="idea-list">
      <div className="idea-list-head"><h1>Guidelines <small>{list.length}</small></h1>
        <button className="primary" onClick={()=>create()} aria-label="New guideline" title="New guideline"><Plus/>New</button></div>
      {list.map(g=><button key={g.id} className={g.id===current.id?"current":""} aria-current={g.id===current.id||undefined}
        onClick={()=>setOpenId(g.id)}>
        <b>{g.locked&&<Lock className="lock"/>}{g.name.trim()||"Untitled guideline"}</b><span>{g.text.trim()?words(g.text):"Empty"}</span>
      </button>)}
      <div className="idea-list-foot">{importButton}</div>
    </aside>
    <GuidelinePage key={current.id} guideline={current} change={change} remove={()=>remove(current)} failed={failed}
      lock={locked=>setLocked(current,locked)}/>
  </div>
}

function GuidelinePage({guideline,change,remove,failed,lock}:{guideline:Guideline,change:(g:Guideline)=>void,
    remove:()=>void,failed:(message:string)=>void,lock:(locked:boolean)=>void}){
  const locked=!!guideline.locked
  const [copied,setCopied]=useState(false)
  const [preview,setPreview]=useState(false)
  const [sending,setSending]=useState<""|"busy"|"done">("")
  const sendTimer=useRef<number>(undefined)
  useEffect(()=>()=>clearTimeout(sendTimer.current),[])
  async function copyFile(){
    setSending("busy")
    try{
      await request("guideline/copy",{name:mdName(guideline.name),text:guideline.text})
      setSending("done")
      clearTimeout(sendTimer.current)
      sendTimer.current=window.setTimeout(()=>setSending(s=>s==="done"?"":s),6000)
    }catch(e){ setSending(""); failed(e instanceof Error?e.message:"Could not copy the guideline.") }
  }
  function saveFile(){
    const url=URL.createObjectURL(new Blob([guideline.text],{type:"text/markdown;charset=utf-8"}))
    const link=document.createElement("a")
    link.href=url
    link.download=mdName(guideline.name)
    link.click()
    setTimeout(()=>URL.revokeObjectURL(url),60000)
  }
  const formatted=locked||preview
  const timer=useRef<number>(undefined)
  useEffect(()=>()=>clearTimeout(timer.current),[])
  async function copy(){
    if(!await copyText(guideline.text)) return failed("Copy failed. Select the text and copy it instead.")
    setCopied(true)
    clearTimeout(timer.current)
    timer.current=window.setTimeout(()=>setCopied(false),2500)
  }
  return <div className={"guideline"+(locked?" locked":"")}>
    <div className="guideline-head">
      <input className="title-input" aria-label="Guideline name" placeholder="Untitled guideline" value={guideline.name}
        readOnly={locked} onChange={e=>change({...guideline,name:e.target.value})}/>
      <div className="row">
        {!locked&&<div className="segmented" role="group" aria-label="View">
          <button className={!preview?"active":""} aria-pressed={!preview} onClick={()=>setPreview(false)}><Pencil/>Edit</button>
          <button className={preview?"active":""} aria-pressed={preview} onClick={()=>setPreview(true)}><Eye/>Preview</button>
        </div>}
        <button className="primary" disabled={!guideline.text.trim()} onClick={copy}>
          {copied?<><Check/>Copied</>:<><Copy/>Copy</>}</button>
        <button onClick={()=>lock(!locked)} title={locked?"Allow editing again":"Stop this guideline being edited or deleted"}>
          {locked?<><LockOpen/>Unlock</>:<><Lock/>Lock</>}</button>
        {!locked&&<button className="icon" aria-label="Delete guideline" title="Delete guideline" onClick={remove}><Trash2/></button>}
      </div>
    </div>
    {formatted?<div className="markdown-page" aria-label="Guideline text">
        {guideline.text.trim()?<Markdown text={guideline.text}/>:<p className="muted">Nothing written yet.</p>}</div>:
      <textarea aria-label="Guideline text" placeholder="Paste or write the guideline here. Markdown works: # headings, **bold**, - lists. It saves as you type."
        value={guideline.text} onChange={e=>change({...guideline,text:e.target.value})}/>}
    <div className="guideline-foot">
      <p className="muted">{words(guideline.text)} · {locked?"Locked: unlock to edit or delete":"Saved automatically"}</p>
      <div className="row">
        <button disabled={!guideline.text.trim()||sending==="busy"} onClick={copyFile}
          title="Copy this guideline as a .md file, then press Ctrl+V in a chat to send it. They add it with Import text file.">
          {sending==="done"?<><Check/>Copied! Ctrl+V in a chat</>:<><Send/>{sending==="busy"?"Copying…":"Copy file to send"}</>}</button>
        <button disabled={!guideline.text.trim()} onClick={saveFile} title="Download this guideline as a .md file">
          <Download/>Save as .md</button>
      </div>
    </div>
  </div>
}

import {useEffect, useRef, useState} from "react"
import {Braces, ChevronDown, ChevronRight, Clipboard, Download, Hash, Upload} from "lucide-react"
import type {Guideline, Video} from "./api"
import {decodeIds, encodeIds} from "./code"
import {duration} from "./library"

const ID=/^[A-Za-z0-9_-]{11}$/
const HOSTS=new Set(["youtube.com","www.youtube.com","m.youtube.com","music.youtube.com"])

function videoId(token:string){
  if(ID.test(token)) return token
  try{
    const url=new URL(token.includes("://")?token:"https://"+token)
    const host=url.hostname.toLowerCase()
    const parts=url.pathname.split("/").filter(Boolean)
    let candidate=""
    if(HOSTS.has(host)){
      if(url.pathname==="/watch") candidate=url.searchParams.get("v")??""
      else if(parts.length>=2&&["shorts","live","embed"].includes(parts[0])) candidate=parts[1]
    } else if(host==="youtu.be"||host==="www.youtu.be") candidate=parts[0]??""
    return ID.test(candidate)?candidate:null
  }catch{return null}
}

/** Share codes, YouTube links or IDs in any text, each video once. Other words are ignored;
 * long letter-and-digit words that fail the code check are counted as damaged codes. */
export function readImport(text:string){
  const ids:string[]=[]
  let damaged=0
  for(const token of text.split(/\s+/).filter(Boolean)){
    const id=videoId(token)
    if(id){ ids.push(id); continue }
    const decoded=decodeIds(token)
    if(decoded) ids.push(...decoded)
    else if(/^[0-9A-Za-z]{15,}$/.test(token)) damaged++
  }
  return {ids:[...new Set(ids)],damaged}
}

export async function copyText(text:string){
  try{
    await navigator.clipboard.writeText(text)
    return true
  }catch{
    const area=document.createElement("textarea")
    area.value=text
    document.body.append(area)
    area.select()
    const ok=document.execCommand("copy")
    area.remove()
    return ok
  }
}

const round2=(x:number|null)=>x==null?null:Math.round(x*100)/100
const whole=(x:number|null)=>x==null?null:Math.round(x)
/** Fields the JSON for AI export can include, in output order. */
export const jsonFields={
  title:{label:"Title",value:(v:Video)=>v.title},
  outlier_score:{label:"Outlier score",value:(v:Video)=>round2(v.raw)},
  median_views:{label:"Channel median views",value:(v:Video)=>whole(v.median)},
  average_views:{label:"Channel average views",value:(v:Video)=>whole(v.mean)},
  views:{label:"Views",value:(v:Video)=>v.views},
  smart_score:{label:"Smart score",value:(v:Video)=>round2(v.smart)},
  channel:{label:"Channel",value:(v:Video)=>v.channel},
  url:{label:"Link",value:(v:Video)=>v.url},
  published:{label:"Publish date",value:(v:Video)=>v.published==null?null:new Date(v.published*1000).toISOString().slice(0,10)},
  duration:{label:"Length",value:(v:Video)=>v.duration==null?null:duration(v.duration)},
  notes:{label:"Your notes",value:(v:Video)=>v.notes||null},
  used:{label:"Used",value:(v:Video)=>v.used},
}
export type JsonField=keyof typeof jsonFields
const defaultFields:JsonField[]=["title","outlier_score","median_views"]
const fieldsKey="outlier-json-fields"
const guidelineKey="outlier-json-guideline"

function savedFields():JsonField[]{
  try{
    const saved=JSON.parse(localStorage.getItem(fieldsKey)??"null")
    if(Array.isArray(saved)) return saved.filter((f):f is JsonField=>f in jsonFields)
  }catch{/* Fall back to the defaults. */}
  return defaultFields
}

/** The chosen fields for each video, highest outlier score first, for pasting into an AI. */
export function aiJson(videos:Video[],fields:JsonField[]=defaultFields){
  const keys=(Object.keys(jsonFields) as JsonField[]).filter(f=>fields.includes(f))
  const outliers=[...videos].sort((a,b)=>(b.raw??-1)-(a.raw??-1))
    .map(v=>Object.fromEntries(keys.map(f=>[f,jsonFields[f].value(v)])))
  return JSON.stringify({outliers},null,2)
}

/** Navbar menu: copy the library as a code or YouTube links, or import whichever is on the clipboard, skipping duplicates. */
export function TransferMenu({results,guidelines,importIds,busy,failed}:{results:Video[],guidelines:Guideline[],importIds:(ids:string[])=>Promise<boolean>,
  busy:boolean,failed:(message:string)=>void}){
  const [copied,setCopied]=useState("")
  const [open,setOpen]=useState(false)
  const [picking,setPicking]=useState(false)
  const [fields,setFields]=useState<JsonField[]>(savedFields)
  const [guidelineId,setGuidelineId]=useState(()=>{try{return localStorage.getItem(guidelineKey)??""}catch{return ""}})
  const guideline=guidelines.find(g=>g.id===guidelineId&&g.text.trim())
  const timer=useRef<number>(undefined)
  const box=useRef<HTMLDivElement>(null)
  useEffect(()=>()=>clearTimeout(timer.current),[])
  useEffect(()=>{
    if(!open) return setPicking(false)
    const outside=(e:MouseEvent)=>{ if(!box.current?.contains(e.target as Node)) setOpen(false) }
    const escape=(e:KeyboardEvent)=>{ if(e.key==="Escape") setOpen(false) }
    document.addEventListener("mousedown",outside)
    document.addEventListener("keydown",escape)
    return ()=>{document.removeEventListener("mousedown",outside);document.removeEventListener("keydown",escape)}
  },[open])
  const count=results.length+" video"+(results.length===1?"":"s")
  async function exportAs(kind:"links"|"code"|"json"){
    setOpen(false)
    if(!results.length) return failed("Your library is empty, so there is nothing to export.")
    const ids=results.map(v=>v.id)
    const text=kind==="code"?encodeIds(ids):kind==="json"?(guideline?guideline.text.trim()+"\n\n---\n\nOutliers (JSON):\n\n":"")+aiJson(results,fields):ids.map(id=>"https://www.youtube.com/watch?v="+id).join("\n")
    const label={code:"Code copied",links:"Links copied",json:"JSON copied"}[kind]
    setCopied(await copyText(text)?label+" ("+count+")":"Copy failed")
    clearTimeout(timer.current)
    timer.current=window.setTimeout(()=>setCopied(""),3000)
  }
  function chooseGuideline(id:string){
    setGuidelineId(id)
    try{localStorage.setItem(guidelineKey,id)}catch{/* Choice remains in memory. */}
  }
  function toggleField(field:JsonField){
    const next=fields.includes(field)?fields.filter(f=>f!==field):[...fields,field]
    setFields(next)
    try{localStorage.setItem(fieldsKey,JSON.stringify(next))}catch{/* Choice remains in memory. */}
  }
  async function importLinks(){
    setOpen(false)
    let text=""
    try{ text=await navigator.clipboard.readText() }
    catch{ return failed("Couldn't read the clipboard. Paste the code or links into the box at the top instead.") }
    const {ids,damaged}=readImport(text)
    if(damaged) return failed("That code is damaged or incomplete, so nothing was imported. Copy the whole code again.")
    if(!ids.length) return failed("No code or YouTube links on the clipboard. Copy them first, then click Import outliers.")
    await importIds(ids)
  }
  return <div className="dropdown transfer" ref={box}>
    <button aria-expanded={open} aria-haspopup="menu" className={open?"active":""} onClick={()=>setOpen(!open)}>
      <Upload/>{copied||"Export"}<ChevronDown/></button>
    {open&&<div className="menu" role="menu">
      <button role="menuitem" disabled={!results.length} onClick={()=>exportAs("code")}>
        <Hash/><span>Copy as code<small>Short, for sending · {count}</small></span></button>
      <button role="menuitem" disabled={!results.length} onClick={()=>exportAs("links")}>
        <Clipboard/><span>Copy as YouTube links<small>One per line · {count}</small></span></button>
      <button role="menuitem" aria-expanded={picking} disabled={!results.length} onClick={()=>setPicking(!picking)}>
        <Braces/><span>Copy as JSON for AI<small>Choose fields · {fields.length} selected · {count}</small></span>
        {picking?<ChevronDown className="end"/>:<ChevronRight className="end"/>}</button>
      {picking&&<div className="json-fields">
        <div className="group">Fields</div>
        {(Object.keys(jsonFields) as JsonField[]).map(f=><label key={f}>
          <input type="checkbox" checked={fields.includes(f)} onChange={()=>toggleField(f)}/>{jsonFields[f].label}</label>)}
        <div className="group">Guideline</div>
        <select aria-label="Guideline to include" value={guideline?.id??""} onChange={e=>chooseGuideline(e.target.value)}>
          <option value="">None</option>
          {guidelines.filter(g=>g.text.trim()).map(g=><option key={g.id} value={g.id}>{g.name.trim()||"Untitled guideline"}</option>)}
        </select>
        <button className="primary" disabled={!fields.length} onClick={()=>exportAs("json")}>
          Copy {guideline?"guideline + JSON":"JSON"} · {fields.length} field{fields.length===1?"":"s"}</button>
      </div>}
      <hr/>
      <button role="menuitem" disabled={busy} onClick={importLinks}>
        <Download/><span>Import from clipboard<small>A code or YouTube links · skips duplicates</small></span></button>
    </div>}
  </div>
}

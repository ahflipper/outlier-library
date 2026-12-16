import {useEffect, useRef, useState} from "react"
import {Braces, ChevronDown, Clipboard, Download, Hash, Upload} from "lucide-react"
import type {Video} from "./api"
import {decodeIds, encodeIds} from "./code"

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

async function copyText(text:string){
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

/** Title, outlier score (views ÷ channel median) and channel median views, highest score first, for pasting into an AI. */
export function aiJson(videos:Video[]){
  const outliers=videos.map(v=>({
    title:v.title,
    outlier_score:v.raw==null?null:Math.round(v.raw*100)/100,
    median_views:v.median==null?null:Math.round(v.median)
  })).sort((a,b)=>(b.outlier_score??-1)-(a.outlier_score??-1))
  return JSON.stringify({outliers},null,2)
}

/** Navbar menu: copy the library as a code or YouTube links, or import whichever is on the clipboard, skipping duplicates. */
export function TransferMenu({results,importIds,busy,failed}:{results:Video[],importIds:(ids:string[])=>Promise<boolean>,
  busy:boolean,failed:(message:string)=>void}){
  const [copied,setCopied]=useState("")
  const [open,setOpen]=useState(false)
  const timer=useRef<number>(undefined)
  const box=useRef<HTMLDivElement>(null)
  useEffect(()=>()=>clearTimeout(timer.current),[])
  useEffect(()=>{
    if(!open) return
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
    const text=kind==="code"?encodeIds(ids):kind==="json"?aiJson(results):ids.map(id=>"https://www.youtube.com/watch?v="+id).join("\n")
    const label={code:"Code copied",links:"Links copied",json:"JSON copied"}[kind]
    setCopied(await copyText(text)?label+" ("+count+")":"Copy failed")
    clearTimeout(timer.current)
    timer.current=window.setTimeout(()=>setCopied(""),3000)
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
      <button role="menuitem" disabled={!results.length} onClick={()=>exportAs("json")}>
        <Braces/><span>Copy as JSON for AI<small>Title, outlier score, median views · {count}</small></span></button>
      <hr/>
      <button role="menuitem" disabled={busy} onClick={importLinks}>
        <Download/><span>Import from clipboard<small>A code or YouTube links · skips duplicates</small></span></button>
    </div>}
  </div>
}

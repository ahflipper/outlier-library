import {useEffect, useState, useRef} from "react"

type Metric = number | null
export type Observation = { at:number, views:Metric, raw:Metric, smart:Metric }
export type Video = Omit<Observation,"at"> & {
  id:string, url:string, title:string|null, channel_id:string|null, channel:string|null,
  channel_url:string|null, thumbnail:string|null, published:Metric, duration:Metric, median:Metric,
  mean:Metric, sample:Metric, confidence:string|null, peak:Metric, added:number, refreshed:Metric,
  source:"manual"|"extension"|"discovery", status:"pending"|"ready"|"error",
  notes:string, error:string|null, used:boolean, archived:boolean, fresh:boolean, snapshots:Observation[],
  review?:boolean
}
export type Settings = Record<"multiplier"|"min_views"|"days"|"samples"|"minimum"|"rounds"|"candidates"|
  "extractions"|"interval"|"ttl"|"retries",number>
export type Queue = Record<"queued"|"running"|"completed"|"failed"|"skipped"|"eta", number> & {
  paused:boolean, reason:string
}
type Session = Record<"started"|"rounds"|"encountered"|"shortlisted"|"analysed"|"saved"|"skipped"|"failed",number> & {
  id:string, status:"active"|"paused"|"stopped"|"complete"
}
export type IdeaOutlier = {id:string, note:string}
export type Idea = {
  id:string, topic:string, description:string, notes:string, titles:string[], thumbnails:string[],
  outliers:IdeaOutlier[], shots:string[], created:number, updated:number
}
export type Guideline = {id:string, name:string, text:string, locked?:boolean, created:number, updated:number}
export type InboxFile = {name:string, size:number, modified:number, key:string}
export type State = {videos:Video[],queue:Queue,settings:Settings,sessions:Session[],ideas:Idea[],inbox:InboxFile[],guidelines?:Guideline[]}

let token = ""
async function fetchResult(path:string, data?:unknown):Promise<Response> {
  if (!token && path !== "token") token = (await request<{token:string}>("token")).token
  const result = await fetch("/api/"+path, {
    method:data ? "POST" : "GET",
    headers:{...(token && {Authorization:"Bearer "+token}), ...(!!data && {"Content-Type":"application/json"})},
    body:JSON.stringify(data),
    cache:"no-store", signal:AbortSignal.timeout(path==="shot"?60000:10000)
  })
  if (result.status===401 || result.status===403) token=""
  if (!result.ok) {
    const detail = (await result.json().catch(()=>({}))).detail
    throw Error(typeof detail==="string" ? detail : "Request failed ("+result.status+")")
  }
  return result
}

export async function request<T>(path:string,data?:unknown):Promise<T>{
  return (await fetchResult(path,data)).json()
}

export async function shutdown(){
  await request("shutdown",{})
}

export type Submit = (path:string, data:unknown, success?:string) => Promise<boolean>
export function useLibrary(){
  const prior=useRef("")
  const [refreshVersion,newBatch]=useState(0)
  const [state,setState]=useState<State>()
  const [offline,setOffline]=useState(false)
  const [busy,setBusy]=useState(false)
  const [notice,notify]=useState("")
  const [failure,setFailure]=useState("")
  useEffect(()=>{
    let active=true, timer:number
    async function poll(){
      try {
        const next=await (await fetchResult("state")).text()
        if (!active) return
        setOffline(false)
        if(prior.current!==next){
          setState(JSON.parse(next) as State)
          prior.current=next
        }
      } catch { if(active) setOffline(true) }
      if(active) timer=window.setTimeout(poll,document.hidden?5000:1750)
    }
    if(!busy) poll()
    return ()=>{active=false; clearTimeout(timer)}
  },[busy])
  useEffect(()=>{
    const timer=setTimeout(()=>notify(""),5000)
    return ()=>clearTimeout(timer)
  },[notice])
  const submit:Submit=async(path,data,success="")=>{
    if (busy) return false
    setBusy(true)
    setFailure("")
    notify("")
    try {
      if(path==="capture"){
        const {added,duplicates,invalid}=await request<{added:number,duplicates:number,invalid:string[]}>(path,data)
        notify(added+" added · "+duplicates+" duplicates")
        if (invalid.length) {
          setFailure("Check these video links: "+invalid.join(", "))
          return false
        }
      } else {
        await request(path,data)
        if(path==="refresh") newBatch(n=>n+1)
        notify(success)
      }
      return true
    } catch(e) {
      setFailure(e instanceof Error ? e.message : "Request failed. Try again.")
      return false
    } finally { setBusy(false) }
  }
  // Imports video IDs in batches the capture endpoint accepts; the server skips ones already saved.
  const importIds=async(ids:string[])=>{
    if (busy || !ids.length) return false
    setBusy(true)
    setFailure("")
    notify("")
    let added=0, duplicates=0
    try {
      for (let i=0; i<ids.length; i+=200) {
        const urls=ids.slice(i,i+200).map(id=>"https://www.youtube.com/watch?v="+id)
        const result=await request<{added:number,duplicates:number}>("capture",{urls,source:"manual"})
        added+=result.added
        duplicates+=result.duplicates
      }
      notify("Imported "+added+" · skipped "+duplicates+" duplicate"+(duplicates===1?"":"s"))
      return true
    } catch(e) {
      const done=added||duplicates?" ("+added+" added before the error)":""
      setFailure((e instanceof Error ? e.message : "Import failed. Try again.")+done)
      return false
    } finally { setBusy(false) }
  }
  return {state,offline,submit,importIds,busy,notice,failure,setFailure,token,refreshVersion}
}



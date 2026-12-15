import type {Video} from "./api"

type Metric = number | null | undefined
const compact = new Intl.NumberFormat("en",{notation:"compact",maximumFractionDigits:1})
const precise = new Intl.NumberFormat("en",{maximumFractionDigits:2})
export const short = (value:Metric)=>value==null?"—":compact.format(value)
export const full = (value:Metric)=>value==null?"—":precise.format(value)
export function score(value:Metric){
  if(value==null) return "—"
  if(value>0&&value<0.01) return "<0.01×"
  return (value>=10000?short(value):full(value))+"×"
}
export const date = (value:Metric)=>value==null?"—":new Date(value*1000).toLocaleDateString()
export const stamp = (value:Metric)=>value==null?"—":new Date(value*1000).toLocaleString()
export function age(published:Metric, now:number){
  if(published==null) return "Date unknown"
  const days=Math.floor((now-published)/86400)
  if(days<0) return "Upcoming"
  if(days===0) return "Today"
  if(days<30) return days+"d ago"
  if(days<365) return Math.floor(days/30)+"mo ago"
  return Math.floor(days/365)+"y ago"
}
export function duration(seconds:number){
  const pad=(x:number)=>String(x).padStart(2,"0")
  const hours=Math.floor(seconds/3600)
  return (hours?hours+":"+pad(Math.floor(seconds/60)%60):Math.floor(seconds/60))+":"+pad(Math.floor(seconds%60))
}

export const defaults = {
  query:"",source:"",used:"",newOnly:false,dateField:"published",since:"",until:"",
  minRaw:"",maxRaw:"",minViews:"",maxViews:""
}
export type Filter = typeof defaults
export const sorts = {
  added:"Added date",published:"Publish date",raw:"Multiplier",smart:"Smart score",
  views:"Views",rising:"Rising · views/day",refreshed:"Last refreshed"
}
export type Sort = keyof typeof sorts
export function rising(v:Video) {
  const known=v.snapshots.filter(o=>o.views!=null).sort((a,b)=>b.at-a.at)
  const [latest,prior]=known
  if(!prior || latest.at<=prior.at) return null
  return (latest.views!-prior.views!)*86400/(latest.at-prior.at)
}
function between(value:Metric,min:string,max:string){
  return (!min || value!=null && value>=Number(min)) && (!max || value!=null && value<=Number(max))
}
export function browse(videos:Video[], filter:Filter, sort:Sort, ascending:boolean){
  const query=filter.query.trim().toLowerCase()
  const since=filter.since?new Date(filter.since+"T00:00:00").getTime()/1000:null
  const end=filter.until?new Date(filter.until+"T23:59:59.999").getTime()/1000:null
  return videos.filter(v=>{
    const timestamp=v[filter.dateField as "added"|"published"|"refreshed"]
    return (!query||[v.title,v.channel,v.id].some(t=>t?.toLowerCase().includes(query))) &&
      (!filter.source||filter.source===v.source) &&
      (!filter.used||v.used===(filter.used==="used")) &&
      (!filter.newOnly||v.fresh) &&
      (since==null||timestamp!=null&&timestamp>=since) &&
      (end==null||timestamp!=null&&timestamp<=end) &&
      between(v.raw,filter.minRaw,filter.maxRaw) && between(v.views,filter.minViews,filter.maxViews)
  }).map(v=>({v,key:sort==="rising"?rising(v):v[sort]}))
    .sort((a,b)=>a.key==null?Number(b.key!=null):b.key==null?-1:(ascending?1:-1)*(a.key-b.key))
    .map(({v})=>v)
}

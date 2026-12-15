/**
 * .idea files: one idea with its screenshots, for sending to another computer.
 *
 * Layout: the text "OUTLIER-IDEA 1\n", a 4-byte header length, a 32-byte SHA-256 of
 * everything after it, the header (JSON: the idea's text, outliers and each screenshot's
 * type and size), then the screenshot images themselves, back to back. The checksum means a
 * file that was cut short or damaged in transit is rejected instead of imported half-broken.
 */
import type {Idea} from "./api"

const MAGIC=new TextEncoder().encode("OUTLIER-IDEA 1\n")
const TYPES=["png","jpg","webp"] as const
type Fields = Pick<Idea,"topic"|"description"|"notes"|"titles"|"thumbnails"|"outliers">
export type IdeaFile = Fields & {shots:Uint8Array[]}

async function sha256(bytes:Uint8Array){
  return new Uint8Array(await crypto.subtle.digest("SHA-256",bytes as BufferSource))
}

/** The checksum a .idea file carries in its header: the same for every copy of the same file. */
export function ideaKey(bytes:Uint8Array){
  return Array.from(bytes.subarray(MAGIC.length+4,MAGIC.length+36),b=>b.toString(16).padStart(2,"0")).join("")
}

export function toBase64(bytes:Uint8Array){
  let text=""
  for(let i=0;i<bytes.length;i+=0x8000) text+=String.fromCharCode(...bytes.subarray(i,i+0x8000))
  return btoa(text)
}

/** A name Windows accepts, from the idea's topic. */
export function fileName(topic:string){
  const name=topic.replace(/[\\/:*?"<>|\x00-\x1f]/g," ").replace(/\s+/g," ").trim().replace(/[. ]+$/,"").slice(0,80)
  return (name||"Idea")+".idea"
}

export async function writeIdeaFile(idea:Idea):Promise<Blob>{
  const shots=await Promise.all(idea.shots.map(async name=>{
    const response=await fetch("/shot/"+name,{cache:"no-store"})
    if(!response.ok) throw Error("A screenshot is missing, so the idea could not be saved.")
    return {type:name.split(".")[1],bytes:new Uint8Array(await response.arrayBuffer())}
  }))
  const {topic,description,notes,titles,thumbnails,outliers}=idea
  const header=new TextEncoder().encode(JSON.stringify({topic,description,notes,titles,thumbnails,outliers,
    shots:shots.map(s=>({type:s.type,size:s.bytes.length}))}))
  const body=new Uint8Array(header.length+shots.reduce((n,s)=>n+s.bytes.length,0))
  body.set(header)
  let at=header.length
  for(const s of shots){ body.set(s.bytes,at); at+=s.bytes.length }
  const length=new Uint8Array(4)
  new DataView(length.buffer).setUint32(0,header.length)
  return new Blob([MAGIC,length,await sha256(body),body] as BlobPart[],{type:"application/octet-stream"})
}

const text=(v:unknown,max:number)=>typeof v==="string"&&v.length<=max
const list=(v:unknown,max:number,ok:(x:unknown)=>boolean)=>Array.isArray(v)&&v.length<=max&&v.every(ok)

export async function readIdeaFile(file:Blob):Promise<IdeaFile>{
  const damaged=Error("This .idea file is damaged or incomplete. Ask for it to be sent again.")
  const bytes=new Uint8Array(await file.arrayBuffer())
  if(bytes.length<MAGIC.length+36||MAGIC.some((b,i)=>bytes[i]!==b)) throw Error("That isn't an Outlier .idea file.")
  const size=new DataView(bytes.buffer,MAGIC.length,4).getUint32(0)
  const hash=bytes.subarray(MAGIC.length+4,MAGIC.length+36)
  const body=bytes.subarray(MAGIC.length+36)
  const actual=await sha256(body)
  if(size>body.length||actual.some((b,i)=>b!==hash[i])) throw damaged
  let header:Record<string,unknown>
  try{ header=JSON.parse(new TextDecoder().decode(body.subarray(0,size))) }catch{ throw damaged }
  const {topic,description,notes,titles,thumbnails,outliers,shots}=header
  const valid=text(topic,300)&&text(description,5000)&&text(notes,100000)&&
    list(titles,200,x=>text(x,500))&&list(thumbnails,200,x=>text(x,500))&&
    list(outliers,1000,o=>!!o&&typeof o==="object"&&/^[A-Za-z0-9_-]{11}$/.test(String((o as {id:unknown}).id))&&text((o as {note:unknown}).note,2000))&&
    list(shots,300,s=>!!s&&typeof s==="object"&&TYPES.includes((s as {type:never}).type)&&Number.isInteger((s as {size:unknown}).size))
  if(!valid) throw damaged
  const images:Uint8Array[]=[]
  let at=size
  for(const s of shots as {size:number}[]){
    if(s.size<1||at+s.size>body.length) throw damaged
    images.push(body.subarray(at,at+s.size))
    at+=s.size
  }
  if(at!==body.length) throw damaged
  return {topic,description,notes,titles,thumbnails,
    outliers:(outliers as {id:string,note:string}[]).map(({id,note})=>({id,note})),shots:images} as IdeaFile
}

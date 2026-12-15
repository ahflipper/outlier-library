/**
 * Share codes: a list of YouTube IDs packed into letters and digits only, so chat apps
 * cannot reformat them (WhatsApp treats _ * ~ as formatting).
 *
 * Each ID is 11 characters of a 64-letter alphabet, 66 bits. All IDs, behind a leading 1 bit
 * that keeps leading zeros, form one number written in base 62, about 11.1 characters per video.
 * Three check characters follow, so a damaged or partly copied code is rejected rather than
 * importing the wrong videos (about one damaged code in 238,000 could slip through).
 */
const YT="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
const B62="0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
const ID=/^[A-Za-z0-9_-]{11}$/
const CHECK=3

function checksum(body:string){
  let hash=0x811c9dc5 // FNV-1a
  for(let i=0;i<body.length;i++) hash=Math.imul(hash^body.charCodeAt(i),0x01000193)>>>0
  let out=""
  for(let i=0;i<CHECK;i++){ out+=B62[hash%62]; hash=Math.floor(hash/62) }
  return out
}

export function encodeIds(ids:string[]){
  let n=1n
  for(const id of ids){
    if(!ID.test(id)) throw Error("Invalid video ID "+id)
    for(const c of id) n=(n<<6n)|BigInt(YT.indexOf(c))
  }
  let body=""
  while(n>0n){ body=B62[Number(n%62n)]+body; n/=62n }
  return body+checksum(body)
}

/** The IDs in a code, or null when the token is not an intact code. */
export function decodeIds(code:string):string[]|null{
  if(!/^[0-9A-Za-z]+$/.test(code)||code.length<=CHECK) return null
  const body=code.slice(0,-CHECK)
  if(checksum(body)!==code.slice(-CHECK)) return null
  let n=0n
  for(const c of body) n=n*62n+BigInt(B62.indexOf(c))
  const bits=n.toString(2).length-1
  if(bits<=0||bits%66) return null
  const ids:string[]=[]
  for(let i=bits/66-1;i>=0;i--){
    let id=""
    for(let j=10;j>=0;j--) id+=YT[Number((n>>BigInt(i*66+j*6))&63n)]
    ids.push(id)
  }
  return ids
}

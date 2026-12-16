import type {ReactNode} from "react"

/** A small Markdown renderer for guidelines: headings, bold, italic, code, nested lists, rules and paragraphs.
 * It builds React elements, never HTML strings, so pasted text cannot inject markup.
 * Each plain line is its own paragraph, so compact text without blank lines still reads well. */

// **bold**, `code`, or *italic* / _italic_ that is not inside a word (so "Bullsh*t" stays as written).
const INLINE=/(\*\*(?=\S)[\s\S]+?\*\*|`[^`]+`|(?<![\w*])\*(?=\S)[^*]+?(?<=\S)\*(?![\w*])|(?<![\w_])_(?=\S)[^_]+?(?<=\S)_(?![\w_]))/g

function inline(text:string):ReactNode[]{
  return text.split(INLINE).map((part,i)=>{
    if(i%2===0) return part
    if(part.startsWith("**")) return <strong key={i}>{inline(part.slice(2,-2))}</strong>
    if(part.startsWith("`")) return <code key={i}>{part.slice(1,-1)}</code>
    return <em key={i}>{inline(part.slice(1,-1))}</em>
  })
}

type Item={indent:number, ordered:boolean, start:number, text:string, children:Item[]}
const LIST=/^(\s*)([-*+]|\d+[.)])\s+(.*)$/

function list(items:Item[],key:string):ReactNode{
  const ordered=items[0].ordered
  const body=items.map((item,i)=><li key={i}>{inline(item.text)}
    {item.children.length>0&&list(item.children,key+"-"+i)}</li>)
  return ordered?<ol key={key} start={items[0].start}>{body}</ol>:<ul key={key}>{body}</ul>
}

export function Markdown({text}:{text:string}){
  const lines=text.replace(/\r\n?/g,"\n").split("\n")
  const out:ReactNode[]=[]
  let i=0
  while(i<lines.length){
    const line=lines[i]
    const heading=/^(#{1,6})\s+(.*)$/.exec(line)
    if(!line.trim()){ i++; continue }
    if(heading){
      const H=("h"+heading[1].length) as "h1"
      out.push(<H key={i}>{inline(heading[2].replace(/\s+#+\s*$/,""))}</H>)
      i++
    } else if(/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)){
      out.push(<hr key={i}/>)
      i++
    } else if(LIST.test(line)){
      // Collect the list, nesting items by indentation.
      const roots:Item[]=[], stack:Item[]=[]
      const start=i
      while(i<lines.length){
        const m=LIST.exec(lines[i])
        if(m){
          const item:Item={indent:m[1].length, ordered:/\d/.test(m[2]), start:parseInt(m[2])||1, text:m[3], children:[]}
          while(stack.length&&stack[stack.length-1].indent>=item.indent) stack.pop()
          const parent=stack[stack.length-1]
          ;(parent?parent.children:roots).push(item)
          stack.push(item)
        } else if(lines[i].trim()&&/^\s+/.test(lines[i])&&stack.length){
          stack[stack.length-1].text+=" "+lines[i].trim()  // a wrapped continuation line
        } else break
        i++
      }
      // A switch between bullets and numbers at the top level starts a new list.
      let group:Item[]=[]
      roots.forEach((item,n)=>{
        if(group.length&&group[0].ordered!==item.ordered){ out.push(list(group,start+"-"+n)); group=[] }
        group.push(item)
      })
      out.push(list(group,start+"-end"))
    } else {
      out.push(<p key={i}>{inline(line)}</p>)
      i++
    }
  }
  return <div className="markdown">{out}</div>
}

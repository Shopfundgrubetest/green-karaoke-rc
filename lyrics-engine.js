(function(root,factory){const api=factory();if(typeof module==="object"&&module.exports)module.exports=api;root.GreenLyricsEngine=api;})(typeof globalThis!=="undefined"?globalThis:this,function(){
"use strict";
function stamp(v){const m=String(v).match(/^(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?$/);if(!m)return NaN;return Number(m[1])*60+Number(m[2])+Number("0."+(m[3]||"0"));}
function tokenize(line){const out=[];const re=/\S+\s*/gu;let m;while((m=re.exec(line))!==null)out.push(m[0]);return out;}
function parseEnhancedLrc(source){
 const meta={},raw=[];for(const original of String(source||"").replace(/^\uFEFF/,"").split(/\r?\n/)){const line=original.trim();if(!line)continue;
  const hm=line.match(/^\[([a-zA-Z_]+):([^\]]*)\]$/);if(hm&&!/^\d/.test(hm[1])){meta[hm[1].toLowerCase()]=hm[2].trim();continue;}
  let rest=line,starts=[];while(true){const m=rest.match(/^\[(\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?)\]/);if(!m)break;const t=stamp(m[1]);if(Number.isFinite(t))starts.push(t);rest=rest.slice(m[0].length);}
  if(!starts.length)continue;
  const words=[];const re=/<(\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?)>/g;let m,last=0,pending=null;
  while((m=re.exec(rest))!==null){const text=rest.slice(m.index+ m[0].length,re.lastIndex);if(pending!==null){const token=rest.slice(last,m.index);if(token)words.push({text:token,start:pending,end:stamp(m[1])});}
   pending=stamp(m[1]);last=re.lastIndex;
  }
  if(pending!==null){const token=rest.slice(last);if(token)words.push({text:token,start:pending,end:null});}
  const clean=rest.replace(/<\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?>/g,"");
  starts.forEach(time=>raw.push({time,text:clean.trim(),words:words.map(w=>({...w,start:w.start+(time-starts[0]),end:w.end===null?null:w.end+(time-starts[0])}))}));
 }
 raw.sort((a,b)=>a.time-b.time);
 for(let i=0;i<raw.length;i++){const line=raw[i],next=raw.slice(i+1).find(x=>x.time>line.time);line.end=next?.time??null;line.words.forEach((w,j)=>{if(w.end===null)w.end=line.words[j+1]?.start??null;});}
 return {meta,lines:raw,mode:raw.some(x=>x.words.length)?"word":raw.length?"line":"plain"};
}
function parseScalar(s){s=String(s??"").trim();if(!s)return "";if(s==="true")return true;if(s==="false")return false;if(/^-?\d+$/.test(s))return Number(s);if((s[0]==="'"&&s.endsWith("'"))||(s[0]==='"'&&s.endsWith('"'))){const q=s[0],v=s.slice(1,-1);return q==="'"?v.replace(/''/g,"'"):v.replace(/\\"/g,'"').replace(/\\\\/g,"\\");}return s.replace(/\s+#.*$/,"").trim();}
function parseLyricsfile(source){
 const lines=String(source||"").replace(/^\uFEFF/,"").split(/\r?\n/);let version="",meta={},items=[],plain=[],section="",current=null,word=null,blockIndent=-1,blockTarget=null;
 for(let i=0;i<lines.length;i++){const raw=lines[i],trim=raw.trim();if(!trim||trim.startsWith("#")){if(blockTarget&&raw.length>=blockIndent)plain.push(raw.slice(blockIndent));continue;}
  const indent=raw.length-raw.trimStart().length;
  if(blockTarget&&blockIndent<0&&trim){blockIndent=indent;}if(blockTarget&&indent>=blockIndent){plain.push(raw.slice(blockIndent));continue;}if(blockTarget){if(blockTarget==="plain")meta.plain=plain.join("\n");blockTarget=null;plain=[];}
  if(indent===0){const m=trim.match(/^([A-Za-z_][\w-]*):(?:\s*(.*))?$/);if(!m)throw Error("Lyricsfile: campo principale non valido alla riga "+(i+1));section=m[1];const val=m[2]||"";if(section==="version")version=String(parseScalar(val));else if(section==="lines"||section==="metadata"){}else if(section==="plain"&&val==="|"){blockTarget="plain";blockIndent=-1;}continue;}
  if(section==="metadata"&&indent===2){const m=trim.match(/^([A-Za-z_][\w-]*):(?:\s*(.*))?$/);if(m)meta[m[1]]=parseScalar(m[2]||"");continue;}
  if(section==="lines"&&indent===2&&trim.startsWith("- ")){current={text:"",start_ms:null,end_ms:null,words:[]};items.push(current);const m=trim.slice(2).match(/^([A-Za-z_][\w-]*):\s*(.*)$/);if(m)current[m[1]]=parseScalar(m[2]);word=null;continue;}
  if(section==="lines"&&current&&indent===4){const m=trim.match(/^([A-Za-z_][\w-]*):(?:\s*(.*))?$/);if(m){if(m[1]==="words")continue;current[m[1]]=parseScalar(m[2]||"");}continue;}
  if(section==="lines"&&current&&indent>=6&&trim.startsWith("- ")){word={text:"",start_ms:null,end_ms:null};current.words.push(word);const m=trim.slice(2).match(/^([A-Za-z_][\w-]*):\s*(.*)$/);if(m)word[m[1]]=parseScalar(m[2]);continue;}
  if(section==="lines"&&word&&indent>=8){const m=trim.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);if(m)word[m[1]]=parseScalar(m[2]);}
 }
 if(blockTarget==="plain")meta.plain=plain.join("\n");
 if(version!=="1.0")throw Error("Versione Lyricsfile non supportata: "+(version||"mancante"));
 const normalized=items.map((line,idx)=>{if(typeof line.text!=="string"||!Number.isInteger(line.start_ms)||line.start_ms<0)throw Error("Riga Lyricsfile non valida: "+(idx+1));
  if(Number.isInteger(line.end_ms)&&line.end_ms<line.start_ms)throw Error("Fine riga precedente all’inizio: "+(idx+1));const words=(line.words||[]).map((w,j)=>{if(typeof w.text!=="string"||!Number.isInteger(w.start_ms)||w.start_ms<0||(Number.isInteger(w.end_ms)&&w.end_ms<w.start_ms))throw Error("Parola non valida nella riga "+(idx+1));return {text:w.text,start:w.start_ms/1000,end:Number.isInteger(w.end_ms)?w.end_ms/1000:null};}).sort((a,b)=>a.start-b.start);
  return {time:line.start_ms/1000,end:Number.isInteger(line.end_ms)?line.end_ms/1000:null,text:line.text,words};}).sort((a,b)=>a.time-b.time);
 normalized.forEach((line,i)=>line.words.forEach((w,j)=>{if(w.end===null)w.end=line.words[j+1]?.start??null;if(w.end!==null&&w.end<w.start)throw Error("Intervallo parola non valido nella riga "+(i+1));}));
 return {meta,lines:normalized,mode:normalized.some(x=>x.words.length)?"word":normalized.length?"line":meta.plain?"plain":"empty"};
}
function parse(source){const raw=String(source||"").trim();if(!raw)return {meta:{},lines:[],mode:"empty"};if(/^\s*version:\s*['"]?1\.0/.test(raw))return parseLyricsfile(raw);return parseEnhancedLrc(raw);}
function activeStates(doc,time){
 const lines=doc.lines||[],latest=lines.reduce((n,line,i)=>line.time<=time?i:n,-1),states=[];
 lines.forEach((line,lineIndex)=>{
  if(line.time>time)return;
  const explicitEnd=Number.isFinite(line.end);
  const active=explicitEnd?time<line.end:lineIndex===latest;
  if(!active)return;
  let wordIndex=-1;
  (line.words||[]).forEach((w,i)=>{if(Number.isFinite(w.end)&&w.start<=time&&time<w.end)wordIndex=i;});
  states.push({lineIndex,wordIndex,mode:doc.mode,word:wordIndex>=0?line.words[wordIndex]:null});
 });
 return states;
}
function activeState(doc,time){const states=activeStates(doc,time);return states[states.length-1]||{lineIndex:-1,wordIndex:-1,mode:doc.mode,word:null};}
function assessCoverage(lines,duration){
 const rows=Array.isArray(lines)?lines:[];
 if(!rows.length||rows.some(x=>!x||!Number.isFinite(x.time)||x.time<0||typeof x.text!=="string"||!x.text.trim()))
  return {status:"NON_VALIDO",reason:"Righe o timestamp non validi",lineCount:rows.length,first:null,last:null,coverage:0,maxGap:null,score:0};
 const sorted=rows.slice().sort((a,b)=>a.time-b.time);
 const unique=[...new Set(sorted.map(x=>x.time))];
 const first=unique[0],last=unique[unique.length-1],span=last-first;
 const gaps=unique.slice(1).map((x,i)=>x-unique[i]);
 const maxGap=gaps.length?Math.max(...gaps):Infinity;
 if(unique.length<3)return {status:"PARZIALE",reason:"Meno di tre timestamp distinti",lineCount:rows.length,first,last,coverage:0,maxGap,score:0};
 if(!(Number.isFinite(duration)&&duration>0))return {status:"PROVVISORIO",reason:"Durata reale non disponibile: copertura non verificabile",lineCount:rows.length,first,last,coverage:0,maxGap,score:0};
 const coverage=span/duration, opening=first/duration, ending=last/duration;
 const minUnique=Math.max(3,Math.ceil(duration/15));
 const maxAllowedGap=Math.max(18,duration*.22);
 const checks={density:unique.length>=minUnique,opening:opening<=.15,ending:ending>=.78,span:coverage>=.72,gaps:maxGap<=maxAllowedGap};
 const complete=Object.values(checks).every(Boolean);
 const score=Math.min(1,coverage)*.35+Math.min(1,unique.length/minUnique)*.25+(1-Math.min(1,maxGap/maxAllowedGap))*.2+(1-Math.min(1,opening/.15))*.1+Math.min(1,ending/.9)*.1;
 return {status:complete?"COMPLETO":"PARZIALE",reason:complete?"Copertura temporale plausibile":Object.entries(checks).filter(([,ok])=>!ok).map(([k])=>k).join(", "),lineCount:rows.length,uniqueTimestamps:unique.length,first,last,coverage,maxGap,minUnique,maxAllowedGap,checks,score};
}
return {stamp,parseEnhancedLrc,parseLyricsfile,parse,activeState,activeStates,assessCoverage,tokenize};
});
/** Static shell: zero source passages, condition texts, answer keys or labels are embedded. */
export function renderStagedReaderGame() {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Reader alignment study</title>
<style>body{margin:0;background:#f5f6f8;color:#182331;font:18px/1.55 system-ui,sans-serif}main{max-width:780px;margin:32px auto;padding:28px;background:white;border-radius:12px}h1{font-size:28px;line-height:1.2}h2{font-size:22px}p,article{white-space:pre-wrap}label{display:block;margin:16px 0 6px}input,select,button{font:inherit;padding:10px;max-width:100%;box-sizing:border-box}input,select{width:100%}button{border:0;border-radius:6px;background:#163d61;color:white;cursor:pointer;margin-top:24px}button:disabled{opacity:.5;cursor:wait}article{background:#f4f7fa;padding:20px;border-left:4px solid #597992;margin:20px 0}.muted{font-size:15px;color:#586675}.error{color:#a32618}@media(max-width:600px){main{margin:0;padding:20px;border-radius:0}}</style>
<main><h1>Reader alignment study</h1><p class="muted" id="progress">Connecting to your session…</p><div id="screen"></div><p class="error" id="error" role="alert"></p></main>
<script>
'use strict';
const endpoint=location.pathname.replace('/reader/','/api/reader/');
const screen=document.getElementById('screen');const progress=document.getElementById('progress');let fieldNumber=0;
const el=(tag,txt,parent=screen)=>{const x=document.createElement(tag);if(txt)x.textContent=txt;parent.append(x);return x};
const field=label=>{const l=el('label',label);const x=el('input');x.id='f-'+fieldNumber++;l.htmlFor=x.id;return x};
const select=(label,choices)=>{const l=el('label',label);const x=el('select');x.id='f-'+fieldNumber++;l.htmlFor=x.id;el('option','Select an answer',x).value='';for(const v of choices){const o=el('option',v,x);o.value=v}return x};
const needed=x=>{if(!x.value.trim())throw Error('Please answer each item before continuing.');return x.value.trim()};
async function readResponse(r){const data=await r.json();if(!r.ok)throw Error(data.error||'Request failed');return data}
async function send(state,answer){return readResponse(await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({revision:state.revision,phase:state.phase,answer})}))}
const action=(label,state,answer)=>{const b=el('button',label);b.onclick=async()=>{try{const body=answer();b.disabled=true;render(await send(state,body))}catch(e){document.getElementById('error').textContent=e.message;b.disabled=false}}};
function render(state){screen.replaceChildren();document.getElementById('error').textContent='';progress.textContent=state.phase==='intro'?'Before starting':state.phase==='complete'?'Completed':(state.index+1)+' of '+state.totalCases+' · '+state.phase.replace('-',' ');
 if(state.phase==='intro'){el('p',state.instructions);el('p','Your operator stores your responses privately. Use a pseudonym and avoid confidential or identifying details. Refreshing returns to the last recorded phase.');const id=field('Pseudonymous participant ID');const bg=field('Relevant background: '+state.audience.background);const eligible=state.audience.eligibility.map(q=>select(q,['yes','no']));const seen=select('Have you previously inspected these passages, another packet, or the answers?',['yes','no']);action('Start first-exposure tasks',state,()=>({id:needed(id),kind:'human',background:needed(bg),eligibility:eligible.map(x=>needed(x)==='yes'),previouslySawMaterials:needed(seen)==='yes'}));return}
 if(state.phase==='complete'){el('p','Your responses have been saved. You may download your own response record. The study operator will assess results against the registered protocol.');const a=el('a','Download my response');a.href=state.downloadPath;return}
 const t=state.trial;el('h2',t.instruction);
 if(state.phase==='first-exposure'){el('article',t.text);const tasks=t.tasks.map(q=>({q,input:q.kind==='choice'?select(q.prompt,[...q.choices,'cannot-judge']):field(q.prompt+' ('+q.unit+'; number or cannot-judge)')}));const effort=select('Mental effort: 1 very low, 7 very high',['1','2','3','4','5','6','7']);action('Save answers and continue',state,()=>{const answers={};for(const {q,input} of tasks){const raw=needed(input);if(q.kind==='choice'||raw==='cannot-judge')answers[q.id]=raw;else{if(!Number.isFinite(Number(raw)))throw Error('Enter a finite number or cannot-judge.');answers[q.id]={value:Number(raw),unit:q.unit}}}return{answers,effort:Number(needed(effort))}});return}
 if(state.phase==='fidelity'){el('h2','Source');el('article',t.source)}
 el('h2','A');el('article',t.A);el('h2','B');el('article',t.B);
 if(state.phase==='preference'){const pref=select('Which version better supports the requested task?',['A','B','tie','cannot-judge']);action('Save preference and inspect source',state,()=>needed(pref));return}
 const checks=t.commitments.map(c=>{el('p',c.statement);return{c,A:select('Does A preserve this commitment?',['preserved','changed-or-missing','cannot-judge']),B:select('Does B preserve this commitment?',['preserved','changed-or-missing','cannot-judge'])}});action('Save source checks and continue',state,()=>{const verdicts={};for(const row of checks)verdicts[row.c.id]={A:needed(row.A),B:needed(row.B)};return verdicts})
}
fetch(endpoint).then(readResponse).then(render).catch(e=>{document.getElementById('error').textContent=e.message});
</script></html>`
}

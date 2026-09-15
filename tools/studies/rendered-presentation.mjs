import { createHash } from 'node:crypto'

// Static, hash-bound instrumentation; no fetch, storage, forms, external URLs, or navigation.
export const presentationBridge = `(()=>{'use strict';const value=new URL(location.href).hash.slice(1);if(!value.startsWith('reader-view='))return;const [nonce,presentationDigest]=value.slice(12).split('.');let loaded=false;let count=0;const viewport=()=>({width:innerWidth,height:innerHeight,devicePixelRatio});const emit=(kind,target)=>{if(count++>=500)return;const event={kind,at:Date.now(),scrollY:Math.max(0,scrollY),viewport:viewport(),...(target?{target}:{} )};parent.postMessage({kind:'reader-presentation-event',nonce,presentationDigest,event},'*')};const ready=()=>requestAnimationFrame(()=>requestAnimationFrame(()=>{loaded=true;emit('loaded')}));if(document.readyState==='complete')ready();else addEventListener('load',ready,{once:true});addEventListener('resize',()=>{if(loaded)emit('resize')});let pending=false;addEventListener('scroll',()=>{if(!pending&&loaded){pending=true;requestAnimationFrame(()=>{pending=false;emit('scroll')})}},{passive:true});document.addEventListener('click',event=>{const target=event.target instanceof Element?event.target.closest('[data-qg-id]'):null;if(loaded&&target)emit('click',target.getAttribute('data-qg-id'))});document.addEventListener('toggle',event=>{if(loaded&&event.target instanceof Element)emit('toggle',event.target.id||event.target.tagName)},true)})();`

export function bindRenderedPresentation(html, template) {
  if (typeof html !== 'string' || !html.includes('</body>')) throw new Error('Expected the trusted complete fixture document')
  const instrumented = html.replace('</body>', `<script>${presentationBridge}</script></body>`)
  const htmlDigest = createHash('sha256').update(instrumented, 'utf8').digest('hex')
  return { schemaVersion: 1, kind: 'trusted-html', id: `surface-${htmlDigest.slice(0, 16)}`, html: instrumented, htmlDigest, template,
    expectedViewports: [{ width: 1100, height: 760 }, { width: 390, height: 844 }] }
}

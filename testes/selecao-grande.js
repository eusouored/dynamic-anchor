'use strict';
// 1.7.10: o editor selecionou 24 takes para mover e o painel travou o Premiere lendo os efeitos de
// cada clipe (e do áudio vinculado). Conta as consultas ao Premiere simulado em cada leitura.
const assert=require('assert/strict');
const C=require('../plugin/core.js'),{createEngine}=require('../plugin/engine.js'),{selectionStamp}=require('../plugin/selection-watch.js'),H=require('../plugin/preview-host.js');
let calls=0,componentReads=0;
const ask=v=>{calls++;return Promise.resolve(v);};
class VideoClipTrackItem{}class AudioClipTrackItem{}
function clip(Kind,i,video){
 const c=new Kind();
 const comp=(match,name)=>({getMatchName:()=>ask(match),getDisplayName:()=>ask(name),getParamCount:()=>ask(0),getParam:()=>ask(null)});
 const comps=video?[comp('AE.ADBE Opacity','Opacidade'),comp('AE.ADBE Motion','Movimento')]:[comp('AE.ADBE Volume','Volume')];
 Object.assign(c,{getName:()=>ask('Take '+i),getTrackIndex:()=>ask(video?0:1),getSpeed:()=>ask(1),isSpeedReversed:()=>ask(false),
  getStartTime:()=>ask({seconds:i*2,ticks:String(i*2)}),getEndTime:()=>ask({seconds:i*2+2,ticks:String(i*2+2)}),getInPoint:()=>ask({seconds:10,ticks:'10'}),getOutPoint:()=>ask({seconds:12,ticks:'12'}),
  getProjectItem:()=>ask({getId:()=>'media-'+i}),getComponentChain:()=>{componentReads++;return ask({getComponentCount:()=>ask(comps.length),getComponentAtIndex:k=>ask(comps[k])});}});
 return c;
}
function host(n,{classes=true}={}){
 const items=[];for(let i=0;i<n;i++){items.push(clip(VideoClipTrackItem,i,true));items.push(clip(AudioClipTrackItem,i,false));}
 const seq={guid:'seq',getSelection:()=>ask({getTrackItems:()=>ask(items)}),getFrameSize:()=>ask({width:1920,height:1080}),getSettings:()=>ask({getVideoPixelAspectRatio:()=>ask(1)}),getTimebase:()=>ask('8475667200')};
 const project={guid:'proj',path:'C:/teste.prproj',getActiveSequence:()=>ask(seq)};
 return {Project:{getActiveProject:()=>ask(project)},...(classes?{VideoClipTrackItem,AudioClipTrackItem}:{}),Constants:{},EventManager:{addGlobalEventListener(){},removeGlobalEventListener(){}}};
}
const count=async fn=>{calls=0;componentReads=0;const value=await fn();return {value,calls,componentReads};};
(async()=>{let passed=0;const t=async(name,fn)=>{await fn();passed++;console.log('ok '+name);};
 await t('24 takes selecionados: a troca de take só conta os clipes (sem ler efeitos)',async()=>{const ppro=host(24),engine=createEngine(ppro,C,async()=>{});
  const light=await count(()=>engine.selectionsLight());assert.equal(light.value.selections,null);assert.equal(light.value.count,24);assert.equal(light.componentReads,0);
  const full=await count(()=>engine.selectionsWithSummary());assert.equal(full.value.selections.length,24);
  assert(light.calls<=6,'leitura leve: '+light.calls+' consultas');
  console.log('   24 takes: leitura leve '+light.calls+' consultas; leitura completa (1.7.9) '+full.calls+' consultas, '+full.componentReads+' listas de efeitos');});
 await t('3 takes: identidade de cada um, sem ler efeitos',async()=>{const engine=createEngine(host(3),C,async()=>{});const r=await count(()=>engine.selectionsLight());
  assert.equal(r.value.selections.length,3);assert.equal(r.componentReads,0);const full=await engine.selectionsWithSummary();assert.equal(require('../plugin/integrity.js').canonical(r.value.selections),require('../plugin/integrity.js').canonical(full.selections),'mesma identidade da leitura completa');});
 await t('1 take: leitura completa de sempre, sem perguntar a seleção duas vezes',async()=>{const engine=createEngine(host(1),C,async()=>{});const light=await count(()=>engine.selectionsLight()),full=await count(()=>engine.selectionsWithSummary());
  assert.deepEqual(light.value,full.value);assert.equal(light.calls,full.calls,'mesmo número de consultas: '+light.calls+' e '+full.calls);});
 await t('host sem a classe de clipe de vídeo: leitura completa de antes',async()=>{const engine=createEngine(host(24,{classes:false}),C,async()=>{});const r=await engine.selectionsLight();assert.equal(r.selections.length,24);});
 await t('conferência periódica com 24 takes: só a quantidade',async()=>{const r=await count(()=>selectionStamp(host(24)));assert(r.calls<=5,r.calls+' consultas');assert.equal(r.componentReads,0);
  const other=await selectionStamp(host(25));assert.notEqual(other,r.value,'outra quantidade muda a conferência');});
 await t('prévia com vários takes: sai sem ler efeitos',async()=>{const r=await count(()=>H.read(host(24)));assert.equal(r.value.key,null);assert.equal(r.componentReads,0);assert(r.calls<=10,r.calls+' consultas');});
 await t('prévia com um take continua lendo o take',async()=>{const r=await H.read(host(1));assert.ok(r.key);});
 console.log(passed+' selecao-grande tests passed');
})().catch(e=>{console.error(e);process.exitCode=1;});

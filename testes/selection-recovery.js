'use strict';
const assert=require('assert/strict');
const {watchSelection,selectionStamp}=require('../plugin/selection-watch');
let passed=0;
function setup(extra={}){
 let stamp='A',enabled=true,reads=0,probes=0,pulse,stopped=false;
 const jobs=new Map(),events=new Map(),dom=new Map();let id=0;
 const target={addEventListener(n,f){dom.set(n,f);},removeEventListener(n){dom.delete(n);}};
 const ppro={Constants:{SequenceEvent:{SELECTION_CHANGED:'selection',ACTIVATED:'sequence'},ProjectEvent:{ACTIVATED:'project',CLOSED:'closed',DIRTY:'dirty'}},EventManager:{addGlobalEventListener(n,f){events.set(n,f);},removeGlobalEventListener(n){events.delete(n);}}};
 const watcher=watchSelection(ppro,{onChange:async current=>{assert(current());reads++;},onDirty:()=>{},onError:e=>{throw e;},
  schedule:fn=>{jobs.set(++id,fn);return id;},unschedule:n=>jobs.delete(n),repeat:fn=>{pulse=fn;return 1;},stopRepeat:()=>{stopped=true;},
  target,doc:target,canRefresh:()=>enabled,probe:async()=>{probes++;return stamp;},...extra});
 async function drain(){while(jobs.size){const [key,fn]=jobs.entries().next().value;jobs.delete(key);await fn();}}
 const step=()=>{const [key,fn]=jobs.entries().next().value;jobs.delete(key);return fn();};
 // Roda o que está agendado sem esperar leituras que nunca voltam.
 async function kick(){while(jobs.size)step();await new Promise(r=>setImmediate(r));}
 return {watcher,events,dom,drain,step,kick,set stamp(s){stamp=s;},set enabled(v){enabled=v;},get reads(){return reads;},get probes(){return probes;},get stopped(){return stopped;},get jobs(){return jobs.size;},pulse:()=>pulse()};
}
async function test(name,fn){await fn();passed++;console.log('ok '+name);}
(async()=>{
 await test('recovers a selection whose host event was lost',async()=>{const t=setup();await t.drain();await t.watcher.recover();await t.drain();const n=t.reads;t.stamp='B';await t.watcher.recover();await t.drain();assert.equal(t.reads,n+1);t.watcher.dispose();});
 await test('unchanged fingerprint does not reread effects or export frames',async()=>{const t=setup();await t.drain();await t.watcher.recover();await t.drain();const n=t.reads;for(let i=0;i<10;i++)await t.watcher.recover();await t.drain();assert.equal(t.reads,n);t.watcher.dispose();});
 await test('no native probe or refresh while hidden or busy',async()=>{const t=setup();await t.drain();t.enabled=false;const r=t.reads,p=t.probes;t.events.get('selection')();await t.drain();await t.watcher.recover(true);assert.equal(t.reads,r);assert.equal(t.probes,p);t.enabled=true;await t.watcher.recover();await t.drain();assert.equal(t.reads,r+1);t.watcher.dispose();});
 await test('focus recovers a stale panel even with the same selection',async()=>{const t=setup();await t.drain();await t.watcher.recover();await t.drain();const n=t.reads;t.dom.get('focus')();await new Promise(r=>setImmediate(r));await t.drain();assert.equal(t.reads,n+1);t.watcher.dispose();});
 await test('an incomplete UI selection can retry the same native fingerprint',async()=>{let missing=true;const t=setup({needsRefresh:()=>missing});await t.drain();await t.watcher.recover();await t.drain();const n=t.reads;await t.watcher.recover();await t.drain();assert.equal(t.reads,n+1);missing=false;await t.watcher.recover();await t.drain();assert.equal(t.reads,n+1);t.watcher.dispose();});
 await test('registration failure does not suppress later subscriptions or initial read',async()=>{const t=setup({onError:()=>{}});t.watcher.dispose();let calls=0,initial=0;const jobs=[];const w=watchSelection({Constants:{SequenceEvent:{SELECTION_CHANGED:'bad',ACTIVATED:'good'}},EventManager:{addGlobalEventListener(n){calls++;if(n==='bad')throw Error('unsupported');},removeGlobalEventListener(){}}},{onChange:async()=>{initial++;},onDirty:()=>{},onError:()=>{},schedule:f=>(jobs.push(f),1),unschedule:()=>{},recoveryMs:0,target:null,doc:null});await jobs.shift()();assert.equal(calls,2);assert.equal(initial,1);w.dispose();});
 await test('initial read works without any event support',async()=>{let n=0,fn;const w=watchSelection({}, {onChange:async()=>{n++;},onDirty:()=>{},schedule:f=>(fn=f,1),unschedule:()=>{},recoveryMs:0,target:null,doc:null});await fn();assert.equal(n,1);assert.equal(w.supported,false);w.dispose();});
 await test('dispose removes timer/listeners and ignores a late native result',async()=>{let resolve;const t=setup({probe:()=>new Promise(r=>{resolve=r;})});await t.drain();const n=t.reads;const task=t.watcher.recover();t.watcher.dispose();resolve('B');await task;await t.drain();assert.equal(t.reads,n);assert(t.stopped);assert.equal(t.dom.size,0);assert.equal(t.events.size,0);});
 await test('events during a pending read invalidate it and schedule the latest state',async()=>{let release,current,first=true;const t=setup({onChange:async c=>{current=c;if(first){first=false;await new Promise(r=>{release=r;});}}});const task=t.drain();await Promise.resolve();t.events.get('selection')();assert.equal(current(),false);release();await task;assert.equal(current(),true);t.watcher.dispose();});
 await test('fingerprint distinguishes clip/media/cut and performs no effect reads',async()=>{let media='one',start=1;const item={getName:async()=>'clip',getTrackIndex:async()=>0,getStartTime:async()=>({ticks:String(start)}),getEndTime:async()=>({ticks:'99'}),getInPoint:async()=>({ticks:'0'}),getOutPoint:async()=>({ticks:'98'}),getProjectItem:async()=>({getId:()=>media}),getComponentChain(){throw Error('expensive read');}};const p={Project:{getActiveProject:async()=>({guid:'p',getActiveSequence:async()=>({guid:'s',getSelection:async()=>({getTrackItems:async()=>[{...item}]})})})}};const a=await selectionStamp(p);assert.equal(await selectionStamp(p),a);media='two';assert.notEqual(await selectionStamp(p),a);const b=await selectionStamp(p);start=2;assert.notEqual(await selectionStamp(p),b);});
 await test('a host read that never returns releases the watcher at the hard limit',async()=>{let calls=0;const errors=[];const t=setup({onChange:async()=>{calls++;if(calls===1)await new Promise(()=>{});},onError:e=>errors.push(e),hostLimitMs:30,hardLimitMs:60});
  const stuck=t.step();t.events.get('selection')();await t.drain();assert.equal(calls,1);// leitura recente: o evento espera
  await stuck;await t.drain();assert.equal(calls,2);assert.equal(errors.length,1);assert.equal(errors[0].code,'host-timeout');t.watcher.dispose();});
 // 1.7.9: o registro do editor mostrou uma leitura presa por 304 s com o Premiere respondendo a leituras novas.
 await test('a click replaces a read that has not answered in 2 s (no timer needed)',async()=>{let clock=0,calls=0;const replaced=[];const t=setup({now:()=>clock,hostLimitMs:0,onReplace:r=>replaced.push(r.ms),onChange:async()=>{calls++;if(calls===1)await new Promise(()=>{});}});
  t.step();t.events.get('selection')();await t.drain();assert.equal(calls,1,'cliques em rajada se juntam');
  clock+=1500;t.events.get('selection')();await t.drain();assert.equal(calls,1,'leitura normal (1,5 s): o clique espera por ela');
  clock+=1000;t.events.get('selection')();await t.drain();assert.equal(calls,2,'sem resposta em 2 s: o clique pede outra leitura');assert.deepEqual(replaced,[2500]);t.watcher.dispose();});
 await test('only one abandoned read at a time: a busy Premiere is not flooded',async()=>{let clock=0,calls=0;const t=setup({now:()=>clock,hostLimitMs:0,onChange:async()=>{calls++;await new Promise(()=>{});}});
  t.step();clock+=2500;t.events.get('selection')();await t.kick();assert.equal(calls,2);
  clock+=2500;t.events.get('selection')();await t.kick();assert.equal(calls,2,'a segunda leitura presa espera a primeira voltar');
  assert.equal(await t.watcher.recover(true),true);await t.kick();assert.equal(calls,2);assert.equal(t.probes,0);t.watcher.dispose();});
 await test('the read that was replaced and times out later raises no notice',async()=>{let clock=0,calls=0;const stalls=[],errors=[];const t=setup({now:()=>clock,hostLimitMs:30,hardLimitMs:60,onStall:v=>stalls.push(v),onError:e=>errors.push(e),onChange:async()=>{calls++;if(calls===1)await new Promise(()=>{});}});
  t.step();clock+=2500;t.events.get('selection')();await t.drain();assert.equal(calls,2);
  await new Promise(r=>setTimeout(r,150));assert.deepEqual(stalls,[]);assert.equal(errors.length,0);t.watcher.dispose();});
 await test('a late answer from a replaced read is ignored',async()=>{let clock=0,calls=0,release;const seen=[];const t=setup({now:()=>clock,hostLimitMs:0,onChange:async c=>{calls++;if(calls===1){await new Promise(r=>{release=r;});seen.push(['old',c()]);}else seen.push(['new',c()]);}});
  t.step();clock+=2500;t.events.get('selection')();await t.drain();release();await new Promise(r=>setImmediate(r));assert.deepEqual(seen,[['new',true],['old',false]]);t.watcher.dispose();});
 await test('an automatic check never cancels a read that is only slow',async()=>{let clock=0,calls=0,release,ok=null;const t=setup({now:()=>clock,hostLimitMs:0,onChange:async c=>{calls++;if(calls===1){await new Promise(r=>{release=r;});ok=c();}}});
  t.step();clock+=5000;assert.equal(await t.watcher.recover(),true);t.dom.get('focus')();await new Promise(r=>setImmediate(r));await t.kick();assert.equal(calls,1,'leitura lenta (5 s) continua valendo');release();await new Promise(r=>setImmediate(r));assert.equal(ok,true);t.watcher.dispose();});
 await test('a click right after a read started replaces it if that read does not answer in time',async()=>{let calls=0;const t=setup({hostLimitMs:0,replaceMs:300,onChange:async()=>{calls++;if(calls===1)await new Promise(()=>{});}});
  t.step();t.events.get('selection')();await t.kick();assert.equal(calls,1);await new Promise(r=>setTimeout(r,400));await t.kick();assert.equal(calls,2);t.watcher.dispose();});
 await test('focus on the panel replaces a stuck read',async()=>{let clock=0,calls=0;const t=setup({now:()=>clock,hostLimitMs:0,onChange:async()=>{calls++;if(calls===1)await new Promise(()=>{});}});
  t.step();clock+=16000;t.dom.get('focus')();await new Promise(r=>setImmediate(r));await t.drain();assert.equal(calls,2);t.watcher.dispose();});
 await test('a check that never returns asks for a read on the next pulse',async()=>{let clock=0;const t=setup({now:()=>clock,hostLimitMs:0});await t.drain();t.watcher.recover();const n=t.reads;
  // conferência presa (probe nunca volta)
  t.watcher.dispose();const u=setup({now:()=>clock,hostLimitMs:0,probe:()=>new Promise(()=>{})});await u.drain();const m=u.reads;u.watcher.recover();clock+=16000;assert.equal(await u.watcher.recover(),true);await u.drain();assert.equal(u.reads,m+1);assert.equal(n>=1,true);u.watcher.dispose();});
 await test('without a custom scheduler the read starts in the same turn as the event',async()=>{let reads=0,fire;const p={Constants:{SequenceEvent:{SELECTION_CHANGED:'s'}},EventManager:{addGlobalEventListener(n,f){fire=f;},removeGlobalEventListener(){}}};
  // Só microtarefas: nenhum timer precisa disparar para a leitura sair.
  const ticks=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
  const w=watchSelection(p,{onChange:async()=>{reads++;},onDirty:()=>{},recoveryMs:0,target:null,doc:null,setTimeout:undefined});await ticks();assert.equal(reads,1);fire();await ticks();assert.equal(reads,2);w.dispose();});
 await test('repeated host timeouts are reported once until a read answers',async()=>{let hang=true;const errors=[];const t=setup({onChange:async()=>{if(hang)await new Promise(()=>{});},onError:e=>errors.push(e),hostLimitMs:30,hardLimitMs:60});
  for(let i=0;i<3;i++){const stuck=t.step();t.events.get('selection')();await stuck;}
  assert.equal(errors.length,1);hang=false;await t.drain();hang=true;t.events.get('selection')();await t.step();assert.equal(errors.length,2);t.watcher.dispose();});
 await test('a probe that never returns does not stop recovery polling',async()=>{let hang=true;const t=setup({probe:()=>hang?new Promise(()=>{}):Promise.resolve('B'),onError:()=>{},hostLimitMs:30,hardLimitMs:60});await t.drain();const n=t.reads;
  await t.watcher.recover();hang=false;await t.watcher.recover();await t.drain();assert.equal(t.reads,n+1);t.watcher.dispose();});
 await test('a timed-out read that is still recent keeps the slot; its answer clears the notice',async()=>{let calls=0,release;const stalls=[];const t=setup({replaceMs:10000,stuckMs:10000,onChange:async()=>{calls++;if(calls===1)await new Promise(r=>{release=r;});},onError:()=>{},onStall:v=>stalls.push(v),hostLimitMs:30,hardLimitMs:10000});
  const first=t.step();await new Promise(r=>setTimeout(r,80));// passou do limite de espera
  assert.deepEqual(stalls,[true]);t.events.get('selection')();assert.equal(await t.watcher.recover(),true);assert.equal(t.probes,0);
  await t.drain();assert.equal(calls,1,'nenhuma leitura nova enquanto a pendente é recente');
  release();await first;assert.deepEqual(stalls,[true,false]);await t.drain();assert.equal(calls,2);t.watcher.dispose();});
 await test('slow checks are spaced out; focus still checks at once',async()=>{let clock=0,probes=0;const t=setup({now:()=>clock,probe:async()=>{probes++;clock+=2000;return 'A';}});await t.drain();
  await t.watcher.recover();assert.equal(probes,1);clock+=1000;await t.watcher.recover();assert.equal(probes,1,'conferência espaçada (5× o tempo gasto)');
  await t.watcher.recover(true);assert.equal(probes,2,'foco confere na hora');clock+=10001;await t.watcher.recover();assert.equal(probes,3);t.watcher.dispose();});
 await test('slow reads are reported with their duration',async()=>{let clock=0;const slow=[];const t=setup({now:()=>clock,onChange:async()=>{clock+=4200;},onSlow:s=>slow.push(s)});await t.drain();
  assert.equal(slow.length,1);assert.equal(slow[0].what,'leitura da seleção');assert.equal(slow[0].ms,4200);assert.equal(slow[0].timedOut,false);t.watcher.dispose();});
 await test('bounded passes values through and clears its timer',async()=>{const {bounded}=require('../plugin/selection-watch');let cleared=0;const v=await bounded(Promise.resolve(7),50,'x',f=>1,()=>{cleared++;});assert.equal(v,7);assert.equal(cleared,1);
  await assert.rejects(bounded(Promise.reject(Error('host')),50,'x',f=>1,()=>{}),/host/);});
 console.log(passed+' selection-recovery tests passed');
})().catch(e=>{console.error(e);process.exitCode=1;});

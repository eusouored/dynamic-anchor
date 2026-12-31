'use strict';
const assert=require('assert/strict'),{createStartupGate}=require('../plugin/startup'),S=require('../plugin/face-service');
function fixture(){const map=new Map(),doc={addEventListener:(e,f)=>map.set(e,f),removeEventListener:e=>map.delete(e)};const gate=createStartupGate(doc);let calls=0;gate.onActive(()=>calls++);return {gate,map,get calls(){return calls;},fire(name){map.get(name)?.({type:name});}};}
(async()=>{let passed=0;
async function test(name,fn){await fn();passed++;console.log('ok '+name);}
await test('restoring a workspace, hover and focus do not permit native reads',async()=>{const t=fixture();for(const name of ['mouseover','mousemove','mouseenter','focus','visibilitychange','load'])t.fire(name);await Promise.resolve();assert.equal(t.gate.active,false);assert.equal(t.calls,0);t.gate.dispose();});
await test('an explicit click activates once',async()=>{const t=fixture();t.fire('mousedown');await Promise.resolve();assert.equal(t.gate.active,true);assert.equal(t.calls,1);t.fire('mousedown');await Promise.resolve();assert.equal(t.calls,1);assert.equal(t.map.size,0);t.gate.dispose();});
await test('keyboard interaction activates once',async()=>{const t=fixture();t.fire('keydown');await Promise.resolve();assert.equal(t.calls,1);t.gate.dispose();});
await test('closing before an activation callback prevents native work',async()=>{const t=fixture();t.fire('mousedown');t.gate.dispose();await Promise.resolve();assert.equal(t.calls,0);assert.equal(t.gate.active,false);assert.equal(t.map.size,0);});
await test('a later callback does not bypass a disposed gate',async()=>{const t=fixture();t.gate.dispose();t.gate.onActive(()=>{throw Error('late native read');});await Promise.resolve();assert.equal(t.calls,0);});
// 1.7.9: clicar num clipe da timeline ativa o painel; abrir projeto ou sequência (restauração) não.
function hostFixture(){const doc={addEventListener(){},removeEventListener(){}},host=new Map();const ppro={Constants:{SequenceEvent:{SELECTION_CHANGED:'selection',ACTIVATED:'sequence'},ProjectEvent:{ACTIVATED:'project',OPENED:'opened'}},EventManager:{addGlobalEventListener:(e,f)=>host.set(e,f),removeGlobalEventListener:e=>host.delete(e)}};const gate=createStartupGate(doc,()=>ppro);let calls=0;gate.onActive(()=>calls++);return {gate,host,get calls(){return calls;}};}
await test('clicking a clip in the timeline activates the panel once',async()=>{const t=hostFixture();assert.equal(t.gate.listensToHost,true);assert.deepEqual([...t.host.keys()],['selection']);t.host.get('selection')();await Promise.resolve();assert.equal(t.gate.active,true);assert.equal(t.calls,1);assert.equal(t.host.size,0,'o aviso do Premiere deixa de ser ouvido pela ativação');t.gate.dispose();});
await test('opening a project or sequence during restore does not activate',async()=>{const t=hostFixture();for(const name of ['sequence','project','opened'])t.host.get(name)?.();await Promise.resolve();assert.equal(t.gate.active,false);assert.equal(t.calls,0);t.gate.dispose();assert.equal(t.host.size,0);});
await test('a host without selection events keeps the click/key activation',async()=>{const t=fixture();assert.equal(t.gate.listensToHost,false);const g=createStartupGate({addEventListener(){},removeEventListener(){}},()=>{throw Error('premierepro indisponível');});assert.equal(g.listensToHost,false);g.dispose();t.gate.dispose();});
const base={service:'anchor-rosto',api:1,version:S.MIN_VERSION,engine:'face-yunet-v1'};
await test('same-version legacy engine without lifetime protection requires replacement',async()=>{assert.throws(()=>S.checkStatus(base),e=>e.code==='outdated');});
await test('protected same-version engine remains compatible',async()=>{assert.equal(S.checkStatus({...base,features:['premiere-process-lifetime-v1']}).version,S.MIN_VERSION);});
await test('an older protected engine requires replacement',async()=>{assert.throws(()=>S.checkStatus({...base,version:'0.5.2',features:['premiere-process-lifetime-v1']}),e=>e.code==='outdated');});
console.log(passed+' startup/lifecycle tests passed');
})().catch(e=>{console.error(e);process.exitCode=1;});

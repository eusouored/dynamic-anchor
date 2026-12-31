'use strict';
// 1.7.9: clicar num trecho da timeline já mostra o take, sem clicar antes no painel e sem esperar
// as conferências demoradas (trajeto salvo, keyframes). Uma leitura que não volta não segura o
// clique seguinte. O aviso de seleção do Premiere é simulado por t.fireHost('selection-changed').
const assert=require('assert/strict'),fs=require('fs'),path=require('path');
const {launch,open}=require('./harness');
const nome=()=>document.getElementById('takeName').textContent;
(async()=>{const browser=await launch();const report=[];try{
 const {page,errors}=await open(browser,{selection:'single',status:'ready',activate:false});
 await page.evaluate(()=>{const t=__test;t.selectionCalls=0;t.hung=new Set();const read=t.engine.selections.bind(t.engine);
  t.engine.selections=async()=>{t.selectionCalls++;if(t.hangOnce===t.take.name&&!t.hung.has(t.take.name)){t.hung.add(t.take.name);await new Promise(()=>{});}return read();};});
 await new Promise(r=>setTimeout(r,800));
 assert.equal(await page.evaluate(()=>__test.selectionCalls),0,'sem clique, o painel recém-aberto não consulta o Premiere');
 assert.match(await page.evaluate(nome),/Nenhum take/);
 report.push('painel recém-aberto (área de trabalho restaurada) não consulta o Premiere');

 // Clique num trecho da timeline, sem clicar no painel. O take tem trajeto salvo e a conferência
 // dos keyframes demora 4 s: o nome tem de aparecer antes dela terminar.
 await page.evaluate(()=>{const t=__test;t.trajectory=true;t.savedState={status:'verified',managedReceipt:{version:2},lastRun:{keyframes:{after:10}}};t.take.name='Take A';t.take.projectItemId='item-a';
  const check=t.engine.appliedCheck.bind(t.engine);t.engine.appliedCheck=async(...a)=>{t.checkStarted=Date.now();await new Promise(r=>setTimeout(r,4000));t.checkDone=Date.now();return check(...a);};
  t.clickAt=Date.now();t.fireHost('selection-changed');});
 await page.waitForFunction(()=>document.getElementById('takeName').textContent.includes('Take A'),{},{timeout:3000});
 const a=await page.evaluate(()=>({ms:Date.now()-__test.clickAt,checkDone:!!__test.checkDone,checkStarted:!!__test.checkStarted}));
 assert(a.ms<1000,'take A em menos de 1 s; levou '+a.ms+' ms');assert.equal(a.checkDone,false,'o nome aparece antes da conferência terminar');
 report.push('clique no trecho, sem clicar no painel: take A aparece em '+a.ms+' ms, antes da conferência dos keyframes (4 s)');
 await page.waitForFunction(()=>!!__test.checkDone,{},{timeout:8000});
 await page.waitForFunction(()=>document.getElementById('takeChip').textContent!=='Lendo o take…',{},{timeout:3000});
 assert.match(await page.evaluate(nome),/Take A/);
 report.push('depois da conferência o cartão continua no take A ('+await page.evaluate(()=>document.getElementById('takeChip').textContent)+')');

 // A leitura do take B não volta (promessa perdida). O editor clica no take C logo depois.
 await page.evaluate(()=>{const t=__test;t.engine.appliedCheck=async()=>({present:true,keys:10});t.savedState=null;t.trajectory=false;t.hangOnce='Take B';t.take.name='Take B';t.take.projectItemId='item-b';t.fireHost('selection-changed');});
 await page.waitForFunction(()=>__test.hung.has('Take B'),{},{timeout:3000});
 await new Promise(r=>setTimeout(r,2200));
 await page.evaluate(()=>{const t=__test;t.take.name='Take C';t.take.projectItemId='item-c';t.clickAt=Date.now();t.fireHost('selection-changed');});
 await page.waitForFunction(()=>document.getElementById('takeName').textContent.includes('Take C'),{},{timeout:3000});
 const c=await page.evaluate(()=>Date.now()-__test.clickAt);
 assert(c<1000,'take C em menos de 1 s; levou '+c+' ms');
 report.push('leitura do take B presa: o clique no take C mostra o take em '+c+' ms');

 // Cliques normais seguidos: cada um mostra o seu take, sem acumular leituras.
 const before=await page.evaluate(()=>__test.selectionCalls);
 for(const name of ['Take D','Take E','Take F']){
  await page.evaluate(n=>{const t=__test;t.take.name=n;t.take.projectItemId='item-'+n;t.clickAt=Date.now();t.fireHost('selection-changed');},name);
  await page.waitForFunction(n=>document.getElementById('takeName').textContent.includes(n),name,{timeout:3000});
 }
 const reads=await page.evaluate(()=>__test.selectionCalls)-before;
 assert(reads<=6,'três cliques, no máximo seis leituras: '+reads);
 report.push('três cliques seguidos: '+reads+' leituras do Premiere');
 // 1.7.10: 24 takes selecionados para mover: o cartão mostra a quantidade sem ler cada take; um clique
 // num take só volta ao take. Leitura lenta depois de um clique: o cartão diz que está lendo.
 await page.evaluate(()=>{const t=__test;t.lightCalls=0;t.engine.selectionsLight=async()=>{t.lightCalls++;if(t.selection==='many')return {selections:null,count:24,summary:null};if(t.slowRead)await new Promise(r=>setTimeout(r,t.slowRead));return {selections:await t.engine.selections(),summary:null};};
  t.selection='many';t.fireHost('selection-changed');});
 await page.waitForFunction(()=>document.getElementById('takeName').textContent==='24 takes selecionados',{},{timeout:3000});
 report.push('24 takes selecionados para mover: cartão "'+await page.evaluate(()=>document.getElementById('takeChip').textContent)+'", sem ler cada take');
 await page.evaluate(()=>{const t=__test;t.selection='single';t.take.name='Take G';t.take.projectItemId='item-g';t.slowRead=1500;t.fireHost('selection-changed');});
 await page.waitForFunction(()=>document.getElementById('takeName').textContent==='Lendo a seleção…',{},{timeout:1500});
 report.push('clique num take com o Premiere lento: o cartão diz "Lendo a seleção…" em vez de manter os 24 takes');
 await page.waitForFunction(()=>document.getElementById('takeName').textContent.includes('Take G'),{},{timeout:4000});
 report.push('quando o Premiere responde, o cartão mostra o take G');
 await page.evaluate(()=>{__test.slowRead=0;});
 assert.deepEqual(errors,[]);report.push('sem erro JavaScript');
 console.log(JSON.stringify({checks:report,passed:report.length}));
 if(process.argv[2])fs.writeFileSync(path.resolve(process.argv[2]),JSON.stringify({checks:report,errors},null,2));
 await page.close();
}catch(e){console.log(JSON.stringify({checks:report,failedAfter:report.length}));throw e;}finally{await browser.close();}})().catch(e=>{console.error(e.message||e);process.exitCode=1;});

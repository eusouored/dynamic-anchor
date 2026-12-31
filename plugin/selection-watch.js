'use strict';
// 1.7.6: uma chamada do Premiere que nunca responde (exportar o quadro da prévia enquanto
// o clipe é arrastado, por exemplo) não pode prender o painel. A espera tem limite; o que
// chegar depois é descartado pelas conferências de seleção atual de quem chamou.
const HOST_LIMIT_MS=15000,STAMP_ITEMS=6;
function bounded(promise,ms,message,schedule=setTimeout,unschedule=clearTimeout){
  let timer=null;
  const limit=new Promise((_,reject)=>{timer=schedule(()=>{timer=null;const error=new Error(message);error.code='host-timeout';reject(error);},ms);});
  return Promise.race([Promise.resolve(promise),limit]).finally(()=>{if(timer!==null)unschedule(timer);});
}
// A small selection fingerprint: no effects, keyframes, media reads or frame exports.
async function selectionStamp(ppro){
  const project=await ppro.Project.getActiveProject();if(!project)return 'no-project';
  const seq=await project.getActiveSequence();if(!seq)return 'no-sequence:'+String(project.guid||project.path||'');
  const items=await(await seq.getSelection()).getTrackItems();
  // 1.7.10: seleção grande (24 clipes eram ~380 consultas a cada 2,5 s): a conferência periódica só
  // compara a quantidade. Trocas dentro dela chegam pelo aviso de seleção do Premiere.
  if((items||[]).length>STAMP_ITEMS)return JSON.stringify([String(project.guid||project.path||''),String(seq.guid),'muitos',items.length]);
  // Todos os clipes selecionados ao mesmo tempo (vídeo e áudio vinculado), não um depois do outro.
  const clips=await Promise.all((items||[]).map(async item=>{
    const [name,track,start,end,input,output,media]=await Promise.all([
      item.getName(),item.getTrackIndex(),item.getStartTime(),item.getEndTime(),item.getInPoint(),item.getOutPoint(),item.getProjectItem()
    ]);
    return [String(await media.getId()),name,track,String(start.ticks??start.seconds),String(end.ticks??end.seconds),String(input.ticks??input.seconds),String(output.ticks??output.seconds)];
  }));
  return JSON.stringify([String(project.guid||project.path||''),String(seq.guid),clips.map(c=>JSON.stringify(c)).sort()]);
}
// 1.7.7: com o Premiere ocupado (salvando um projeto grande, por exemplo), cada consulta demora.
// Esgotada a espera, a consulta continua na fila dele; perguntar de novo só aumentava a fila,
// que deixava de esvaziar. Agora há uma leitura por vez: a próxima só sai quando a pendente
// termina, ou depois do limite duro (uma chamada que nunca volta não prende o painel para sempre).
// 1.7.9: no registro do editor, uma leitura ficou 304 s sem voltar, enquanto uma leitura nova (a do
// Analisar) respondeu na hora. Uma leitura que some não está na fila do Premiere: segurar a vaga
// para ela só prendia o painel em "Nenhum take selecionado". Agora:
// - um clique na timeline (aviso de seleção do Premiere) substitui a leitura em andamento, que já é
//   de outra seleção, se ela tiver começado há mais de REPLACE_MS (cliques em rajada se juntam);
// - a conferência automática (periódica, foco, ponteiro) só substitui uma leitura presa, sem resposta
//   há mais de HOST_LIMIT_MS; uma leitura só lenta continua valendo;
// - fica no máximo uma leitura abandonada em aberto, para não encher a fila quando o Premiere
//   inteiro está lento (salvando o projeto, por exemplo).
// As idades são medidas no relógio na hora do evento, não por timer (os timers do painel atrasaram minutos).
// 1.7.10: no Premiere do editor uma leitura normal leva de 0,4 a 1,5 s. Com 300 ms, quase todo clique
// abria uma segunda leitura em paralelo e dobrava a carga; agora só depois de 2 s sem resposta.
const HARD_LIMIT_MS=60000,SLOW_MS=3000,REPLACE_MS=2000,MAX_ABANDONED=1;
// Sem atraso: a leitura sai no mesmo ciclo do aviso de seleção do Premiere, sem esperar um timer.
const soon=fn=>{let live=true;Promise.resolve().then(()=>{if(live)fn();});return {cancel(){live=false;}};};
function watchSelection(ppro,{onChange,onDirty,onError=()=>{},onStall=()=>{},onSlow=()=>{},onReplace=()=>{},onEvent=()=>{},delay=0,schedule=(fn,ms)=>ms>0?setTimeout(fn,ms):soon(fn),unschedule=t=>t&&typeof t.cancel==='function'?t.cancel():clearTimeout(t),
  canRefresh=()=>true,needsRefresh=()=>false,probe=()=>selectionStamp(ppro),recoveryMs=2500,hostLimitMs=HOST_LIMIT_MS,hardLimitMs=HARD_LIMIT_MS,slowMs=SLOW_MS,replaceMs=REPLACE_MS,stuckMs=hostLimitMs>0?hostLimitMs:HOST_LIMIT_MS,now=()=>Date.now(),
  repeat=setInterval,stopRepeat=clearInterval,later=setTimeout,cancelLater=clearTimeout,target=typeof window==='undefined'?null:window,doc=typeof document==='undefined'?null:document}={}){
  const manager=ppro.EventManager,c=ppro.Constants;let timer=null,disposed=false,revision=0,pending=false,stalled=false,quietUntil=0;
  // active: a leitura que vale agora; abandoned: leituras substituídas que ainda não voltaram;
  // replace: a próxima leitura vem de um clique e pode substituir a que está em andamento.
  let active=null,abandoned=0,replace=false,retry=null;
  const listeners=[];
  const queue=()=>{if(timer!==null)unschedule(timer);timer=schedule(flush,delay);};
  const age=job=>job?now()-job.began:0;
  // O limite usa o relógio real; schedule/unschedule ficam só para o agrupamento dos eventos.
  const wait=(promise,what)=>hostLimitMs>0?bounded(promise,hostLimitMs,'O Premiere não respondeu à '+what+' em '+Math.round(hostLimitMs/1000)+' s. O painel segue acompanhando a seleção.'):promise;
  const setStalled=value=>{if(disposed||stalled===value)return;stalled=value;try{onStall(value);}catch(_){}};
  // Avisa uma vez por sequência de esperas esgotadas; a próxima leitura que responder zera o aviso.
  const failed=e=>{if(disposed)return;if(e&&e.code==='host-timeout'&&stalled)return;onError(e);};
  async function host(what,start,job={began:now(),abandoned:false}){
    const began=job.began;let call,timedOut=false;
    try{call=Promise.resolve(start());}catch(error){call=Promise.reject(error);}
    try{return await wait(call,what);}
    catch(e){
      if(!(e&&e.code==='host-timeout'))throw e;
      // Uma leitura já substituída não avisa nem marca o Premiere como lento: a nova é que vale.
      timedOut=true;if(!job.abandoned){failed(e);setStalled(true);}
      try{return await bounded(call,Math.max(0,hardLimitMs-hostLimitMs),e.message);}catch(late){throw late&&late.code==='host-timeout'?e:late;}
    }
    finally{const spent=now()-began;if(!disposed&&spent>=slowMs)try{onSlow({what,ms:spent,timedOut,abandoned:!!job.abandoned});}catch(_){}}
  }
  const replaceable=()=>!!active&&abandoned<MAX_ABANDONED&&age(active)>=(replace?replaceMs:stuckMs);
  async function flush(){
    timer=null;if(disposed)return;
    if(!canRefresh()){pending=true;return;}
    if(active){
      // Leitura em andamento que não pode ser substituída: a próxima sai quando ela terminar.
      if(!replaceable()){
        pending=true;
        // Clique logo depois de outro: se a leitura em andamento não voltar em REPLACE_MS, ela é trocada.
        if(replace&&retry===null&&abandoned<MAX_ABANDONED)retry=later(()=>{retry=null;if(!disposed&&replaceable())queue();},Math.max(1,replaceMs-age(active)+1));
        return;
      }
      active.abandoned=true;abandoned++;try{onReplace({ms:age(active),byClick:replace});}catch(_){}
    }
    replace=false;
    const job={began:now(),abandoned:false};active=job;pending=false;const current=revision;
    // Se a leitura responder depois do aviso e nada tiver mudado, ela ainda vale;
    // se a seleção mudou, a revisão nova a invalida.
    try{await host('leitura da seleção',()=>onChange(()=>!disposed&&!job.abandoned&&revision===current),job);if(!job.abandoned)setStalled(false);}
    catch(e){if(!job.abandoned&&!(e&&e.code==='host-timeout'))failed(e);}
    finally{
      if(job.abandoned)abandoned--;else if(active===job)active=null;
      if(pending&&!disposed&&(!active||replaceable()))queue();
    }
  }
  const changed=()=>{if(disposed)return;revision++;pending=true;queue();};
  // Aviso do Premiere (clique na timeline, troca de sequência ou de projeto).
  const selected=()=>{if(disposed)return;replace=true;try{onEvent();}catch(_){}changed();};
  const dirty=()=>{if(!disposed)Promise.resolve(onDirty()).catch(onError);};
  function add(event,fn){if(event===undefined||!manager?.addGlobalEventListener)return;try{manager.addGlobalEventListener(event,fn,false);listeners.push([event,fn]);}catch(e){onError(e);}}
  add(c?.SequenceEvent?.SELECTION_CHANGED,selected);add(c?.SequenceEvent?.ACTIVATED,selected);add(c?.ProjectEvent?.ACTIVATED,selected);add(c?.ProjectEvent?.CLOSED,selected);add(c?.ProjectEvent?.DIRTY,dirty);
  let probing=null,lastStamp,probeError=null;
  // true: a seleção mudou, já há uma leitura em andamento ou não deu para conferir (quem chama não lê de novo).
  async function recover(force=false){
    if(disposed||!canRefresh())return true;
    // Leitura ou conferência presa (sem resposta além do limite): pede uma leitura nova.
    // Uma leitura só lenta continua valendo; nunca mais de uma abandonada em aberto.
    if(active){if(replaceable())changed();return true;}
    if(probing){
      if(!probing.abandoned&&age(probing)>=stuckMs&&abandoned<MAX_ABANDONED){probing.abandoned=true;abandoned++;probing=null;changed();}
      return true;
    }
    // Premiere lento: as conferências periódicas se espaçam (o foco no painel ainda confere na hora).
    if(!force&&now()<quietUntil)return true;
    const current=revision,job={began:now(),abandoned:false};probing=job;
    try{
      const next=await host('conferência da seleção',probe,job);if(!job.abandoned)setStalled(false);
      if(disposed||job.abandoned||current!==revision||!canRefresh())return true;
      probeError=null;
      if(force||pending||needsRefresh()||next!==lastStamp){lastStamp=next;changed();return true;}
      return false;
    }catch(e){if(!disposed&&!job.abandoned&&!(e&&e.code==='host-timeout')&&String(e.message)!==probeError){probeError=String(e.message);failed(e);}return true;}
    finally{if(job.abandoned)abandoned--;if(probing===job)probing=null;const spent=now()-job.began;quietUntil=spent>500?now()+Math.min(30000,5*spent):0;}
  }
  const resume=()=>{recover(true);};
  if(target?.addEventListener)target.addEventListener('focus',resume);
  if(doc?.addEventListener)doc.addEventListener('visibilitychange',resume);
  const recoveryTimer=recoveryMs>0?repeat(()=>{recover();},recoveryMs):null;
  // Initial selection also works when this host cannot register selection events.
  changed();
  return {supported:listeners.length>0,refresh:changed,recover,get stalled(){return stalled;},get reading(){return !!active||!!probing;},dispose(){if(disposed)return;disposed=true;revision++;if(timer!==null)unschedule(timer);if(retry!==null){cancelLater(retry);retry=null;}if(recoveryTimer!==null)stopRepeat(recoveryTimer);if(target?.removeEventListener)target.removeEventListener('focus',resume);if(doc?.removeEventListener)doc.removeEventListener('visibilitychange',resume);for(const [event,fn]of listeners)try{manager.removeGlobalEventListener(event,fn,false);}catch(e){onError(e);}listeners.length=0;}};
}
module.exports={watchSelection,selectionStamp,bounded,HOST_LIMIT_MS,HARD_LIMIT_MS,REPLACE_MS};

'use strict';
// Restoring a workspace must not start native reads or frame exports.
// 1.7.9: clicar num clipe da timeline também ativa o painel. O editor pediu que o take fosse lido
// assim que ele clica no trecho, sem precisar clicar antes dentro do painel. Só a troca de seleção
// ativa: abrir o projeto ou a sequência (o que acontece na restauração) não ativa.
function createStartupGate(doc,host=null){
  let active=false,disposed=false,hostListener=null;
  const waiting=new Set();
  // Hover can be generated while a saved workspace is being restored.
  // Only a deliberate click or key inside the panel permits native reads.
  const events=['mousedown','keydown'];
  function detach(){
    for(const event of events)doc.removeEventListener(event,activate,true);
    if(hostListener){const [manager,event]=hostListener;hostListener=null;try{manager.removeGlobalEventListener(event,activate,false);}catch(_){}}
  }
  function activate(){
    if(active||disposed)return;
    active=true;detach();
    // Let the input handler finish before starting background work.
    for(const callback of waiting)Promise.resolve().then(()=>{if(!disposed)return callback();}).catch(error=>console.warn('[Dynamic Anchor] ativação',error));
    waiting.clear();
  }
  for(const event of events)doc.addEventListener(event,activate,true);
  try{
    const ppro=typeof host==='function'?host():host,manager=ppro&&ppro.EventManager,event=ppro&&ppro.Constants&&ppro.Constants.SequenceEvent&&ppro.Constants.SequenceEvent.SELECTION_CHANGED;
    if(event!==undefined&&manager&&typeof manager.addGlobalEventListener==='function'){manager.addGlobalEventListener(event,activate,false);hostListener=[manager,event];}
  }catch(_){hostListener=null;}
  return {
    get active(){return active&&!disposed;},
    get listensToHost(){return !!hostListener;},
    onActive(callback){
      if(disposed)return;
      if(active)Promise.resolve().then(()=>{if(!disposed)return callback();}).catch(error=>console.warn('[Dynamic Anchor] ativação',error));
      else waiting.add(callback);
    },
    dispose(){disposed=true;detach();waiting.clear();}
  };
}
const gate=typeof document==='undefined'?null:createStartupGate(document,()=>typeof require==='function'?require('premierepro'):null);
if(gate&&typeof window!=='undefined')window.addEventListener('unload',()=>gate.dispose());
module.exports={createStartupGate,gate};

import {MHI_DEFAULT,MhiLink} from './mhi.js?v=1.6.0';

const modeNames=['自動','除濕','冷氣','送風','暖氣'];
const fanNames={0:'低速',1:'中速',2:'高速',6:'強力',7:'自動風速'};
const phases={idle:'尚未連接 C3',connecting:'正在驗證 C3',ready:'C3 已驗證',running:'C3 模擬中',demo:'離線示範'};
const switches=['power','vertical','horizontal'];
const fields=[...switches,'target','room','mode','fan','length'];
const physical=phase=>['connecting','ready','running'].includes(phase);
const setText=(el,text)=>{if(el.textContent!==text)el.textContent=text;};

export function bindMhiUI({
  document:doc=globalThis.document,Link=MhiLink,
  uartBusy=()=>false,lockTabs=()=>{},
  supported=!!(globalThis.isSecureContext&&globalThis.navigator?.serial&&globalThis.location?.protocol!=='file:'),
}={}){
  const $=id=>doc.getElementById('mhi-'+id);
  let busy='',message='',reserved=false,snapshot;
  const dirty=new Set();
  function record({kind,message}){
    const row=doc.createElement('li'),time=doc.createElement('time'),detail=doc.createElement('span');
    time.textContent=new Date().toTimeString().slice(0,8);
    row.dataset.kind=kind;
    detail.textContent=message;
    row.append(time,detail);
    $('empty').hidden=true;
    const list=$('log');
    list.prepend(row);
    while(list.childElementCount>100)list.lastElementChild.remove();
  }
  function update(next){
    snapshot=next;
    const {phase,state,tx,rx,handshake,firmware,bytes,total,valid,error}=next;
    const live=phase==='running',demo=phase==='demo',linked=phase==='ready'||live;
    const active=physical(phase)||['connect','disconnect'].includes(busy);
    if(active!==reserved){reserved=active;lockTabs(active);}
    const pending=!!busy||phase==='connecting';
    setText($('connection'),phases[phase]);
    setText($('firmware'),demo?'未使用實體串口':(firmware&&linked?'韌體 '+firmware+' · ':'')+'USB · 115200 8N1');
    $('dot').classList.toggle('connected',linked);
    $('connect').hidden=phase!=='idle';
    $('connect').disabled=!supported||pending||uartBusy();
    $('start').hidden=live||demo;
    $('start').disabled=phase!=='ready'||pending;
    $('stop').hidden=!live;
    $('stop').disabled=pending;
    $('disconnect').hidden=!linked&&!demo;
    $('disconnect').disabled=pending;
    setText($('disconnect'),demo?'結束示範':'中斷連線');
    $('demo').hidden=phase!=='idle';
    $('demo').disabled=pending;
    $('reset').disabled=pending;
    const warning=error||message||(!supported&&!demo?'連接 C3 需使用桌面版 Chrome 或 Edge，從 HTTPS 網站或 localhost 開啟。仍可執行離線示範。':'');
    setText($('notice'),warning);
    $('notice').hidden=!warning;
    for(const key of fields){
      const el=$(key);
      el.disabled=pending||(key==='horizontal'&&state.length==='20');
      if(switches.includes(key))el.checked=state[key];
      else if(!dirty.has(key)&&el.value!==String(state[key]))el.value=String(state[key]);
    }
    setText($('power-state'),state.power?'開機':'關機');
    $('power-state').classList.toggle('off',!state.power);
    setText($('mode-name'),modeNames[state.mode]);
    setText($('degrees'),String(state.target));
    setText($('readback'),'回風 '+state.room+' °C · '+fanNames[state.fan]);
    setText($('length-hint'),state.length==='20'?'短封包無左右擺風，已停用此選項。':
      state.length==='auto'?'從 20 bytes 開始協商，切換到 33 bytes 後可傳送左右擺風。':'長封包可傳送上下及左右擺風。');
    setText($('state-hint'),live?'變更設定後會同步至 C3。收到有效控制命令時，這裡會跟著更新。':
      demo?'目前為本機示範，修改只影響離線資料。':'可先調整空調狀態，開始模擬後由 C3 送給控制器。');
    const confirmed=live&&handshake;
    setText($('badge'),demo?'離線資料':confirmed?'C6 握手成功':live?'等待 C6 回覆':'等待啟動');
    $('badge').classList.toggle('confirmed',confirmed);
    setText($('evidence'),demo?'以下為示範封包，未連接實體控制器。':
      confirmed?'已連續收到有效的 C6 回覆。可從控制器改變模式或風速，觀察室內機狀態與紀錄。':
      live?'C3 正在送出模擬狀態。首次辨識時 C6 可能自動重啟，連續收到 3 組有效回覆後會顯示握手成功。':
      'C3 驗證和 C6 握手會分開顯示。首次辨識時 C6 可能自動重啟。');
    setText($('bytes'),(live||demo)&&bytes?bytes+' B':'—');
    setText($('total'),String(live||demo?total:0));
    setText($('valid'),String(live||demo?valid:0));
    setText($('tx'),(live||demo)&&tx?tx:'等待狀態封包');
    setText($('rx'),(live||demo)&&rx?rx:'等待控制器回覆');
  }
  const link=new Link({onUpdate:update,onLog:record});
  async function operate(action,method=action,options){
    if(busy)return;
    if(action==='connect'&&(!supported||uartBusy()||snapshot.phase!=='idle'))return;
    if(action==='connect'||action==='demo'){
      // Never mix old offline or disconnected command history with live evidence.
      $('log').replaceChildren();
      $('empty').hidden=false;
    }
    busy=action;
    message='';
    update(link.snapshot);
    try{
      await link[method](options);
    }catch(e){
      message=e.name==='NotFoundError'?'已取消選擇 C3，未連接串口。':e.message||'操作未完成，請重新連線。';
      record({kind:'error',message});
    }finally{
      busy='';
      update(link.snapshot);
    }
  }
  for(const id of ['connect','start','stop','disconnect','demo']){
    $(id).addEventListener('click',()=>{
      if(!$(id).disabled&&!$(id).hidden)return operate(id);
    });
  }
  $('clear').addEventListener('click',()=>{$('log').replaceChildren();$('empty').hidden=false;});
  $('reset').addEventListener('click',()=>{dirty.clear();return operate('reset','set',{...MHI_DEFAULT});});
  for(const key of fields){
    const el=$(key);
    if(key==='target'||key==='room'){
      el.addEventListener('input',()=>dirty.add(key));
      el.addEventListener('blur',()=>{dirty.delete(key);update(link.snapshot);});
    }
    el.addEventListener('change',()=>{
      dirty.delete(key);
      if(el.disabled){update(link.snapshot);return;}
      if((key==='target'||key==='room')&&!el.checkValidity()){
        message=key==='target'?'設定溫度請填 16 至 30 °C，每格 0.5 °C。':'回風溫度請填 −15 至 48 °C，每格 0.25 °C。';
        update(link.snapshot);
        return;
      }
      const value=switches.includes(key)?el.checked:key==='length'?el.value:Number(el.value);
      const patch={[key]:value};
      if(key==='length'&&value==='20')patch.horizontal=false;
      return operate('set','set',patch);
    });
  }
  update(link.snapshot);
  return {
    get active(){return reserved;},
    refresh:()=>update(link.snapshot),
    close:()=>{if(physical(snapshot.phase))return link.disconnect().catch(()=>{});},
  };
}

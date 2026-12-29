import {Direct24,encode24,Burst24} from './ch34024.js?v=1.6.0';
const link24=new Direct24();
let savedManual=null;
let direct=false, reachedCap=false, openingDirect=false;
const burstReader=new Burst24((raw,invalid)=>{
  if(!direct||!transport.connected)return;
  if(!$('auto-reply').checked)link24.reset();
  const request=invalid||!$('auto-reply').checked?null:link24.match(raw);
  add({direction:'RX',kind:'chunk',source:'串口',protocol:'fujitsu',bytes:raw,description:'CH340 實際取樣 · 24000 8N1'});
  if(!request){
    add({direction:'RX',source:'串口',kind:'error',protocol:'fujitsu',error:true,bytes:raw,description:$('auto-reply').checked?'無法唯一辨識取樣或順序不符，未回覆。':'自動回覆已停用，請啟用後重新握手。'});
    return;
  }
  const {name,bytes}=request;
  if(name==='Init1'||name==='Init2')reachedCap=false;
  if(name==='CAP'||name==='init1')reachedCap=true;
  expireDiscovery();detectSource='串口';
  processEvent({type:'frame',protocol:'fujitsu',bytes},'串口');
  renderDiscovery();
},raw=>link24.complete(raw));
import {count,newProbe,describe} from './uart-probe.js?v=1.6.0';
let probe=newProbe(),queued=false;
function paintProbe(){
  if(queued)return;
  queued=true;
  requestAnimationFrame(()=>{
    queued=false;
    const hint=document.getElementById('fujitsu-port-hint');
    if(!hint || hint.hidden)return;
    let panel=document.getElementById('wire-counts');
    if(!panel){
      panel=document.createElement('span');panel.id='wire-counts';
      panel.style.cssText='display:block;white-space:pre-wrap;overflow-wrap:anywhere;margin-top:8px;line-height:1.6;font-variant-numeric:tabular-nums';
      hint.append(panel);
    }
    panel.textContent=describe(probe);
  });
}

import {PROFILES} from './catalog.js?v=1.6.0';
import {getBuzzerStatus} from './buzzer.js?v=1.6.0';
import {DeviceEngine,frame,parseHex,hex,hexWord,xor,checkFrame,decode,displayValue as taiDisplayValue,validateProfile,validateValue as taiValidateValue,signed} from './protocol.js?v=1.6.0';
import {SerialTransport} from './serial.js?v=1.6.0';
import {Capture,PacketWindow} from './capture.js?v=1.6.0';
import {bindMhiUI} from './mhi-ui.js?v=1.6.0';
import {initTranslator} from './translator-ui.js?v=1.6.0';
import {S21Engine,S21_PROFILE,S21_COMMANDS,frameS21,checkS21,checksumS21,decodeS21,validateS21Profile,validateS21Value,displayS21Value} from './s21.js?v=1.6.0';
import {DiscoveryParser,DiscoverySession,SERIAL_PRESETS,SERIAL_GAP_MS,isTaiRequest,isS21Request,isCN105DiscoveryRequest,isX50ADiscoveryRequest} from './discovery.js?v=1.6.0';
import {CN105Engine,CN105_PROFILE,validateCN105Profile,validateCN105Value,displayCN105Value,connectCN105,queryCN105,sampleSetCN105,decodeCN105,inspectCN105} from './cn105.js?v=1.6.0';
import {X50AEngine,X50A_PROFILE,validateX50AProfile,validateX50AValue,displayX50AValue,connectX50A,queryX50A,sampleSetX50A,sampleFanX50A,decodeX50A,inspectX50A} from './x50a.js?v=1.6.0';
import {FujitsuEngine,FUJITSU_PROFILE,FUJITSU_GROUPS,validateFujitsuProfile,validateFujitsuValue,displayFujitsuValue,initFujitsu,readFujitsu,writeFujitsu,decodeFujitsu,inspectFujitsu,isFujitsuRequest} from './fujitsu.js?v=1.6.0';
import {GreeEngine,GREE_PROFILE,validateGreeProfile,validateGreeValue,displayGreeValue,inspectGree,isGreeRequest,greeQuick,greeDemo} from './gree.js?v=1.6.0';
import {MideaEngine,MIDEA_PROFILE,validateMideaProfile,validateMideaValue,displayMideaValue,inspectMidea,isMideaRequest,mideaQuick,mideaDemo} from './midea.js?v=1.6.0';
const air=new Map([
  ['gree',{name:'格力 Gree',uart:'4800 8E1',Engine:GreeEngine,base:GREE_PROFILE,validate:validateGreeProfile,value:validateGreeValue,display:displayGreeValue,request:isGreeRequest,inspect:inspectGree,quick:greeQuick,demo:greeDemo}],
  ['midea',{name:'美的 Midea',uart:'9600 8N1',Engine:MideaEngine,base:MIDEA_PROFILE,validate:validateMideaProfile,value:validateMideaValue,display:displayMideaValue,request:isMideaRequest,inspect:inspectMidea,quick:mideaQuick,demo:mideaDemo}]
]);
const activeAir=()=>air.get(currentProtocol());
const displayValue=(s,v)=>activeAir()?activeAir().display(s,v):isFujitsu()?displayFujitsuValue(s,v):isX50A()?displayX50AValue(s,v):isCN105()?displayCN105Value(s,v):isS21()?displayS21Value(s,v):taiDisplayValue(s,v);
const validateValue=(s,v,o)=>activeAir()?activeAir().value(s,v):isFujitsu()?validateFujitsuValue(s,v):isX50A()?validateX50AValue(s,v):isCN105()?validateCN105Value(s,v):isS21()?validateS21Value(s,v):taiValidateValue(s,v,o);
const $=id=>document.getElementById(id);
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const engines=new Map(PROFILES.map(p=>[p.saId,new DeviceEngine(p)]));engines.set('s21',new S21Engine());engines.set('cn105',new CN105Engine());engines.set('x50a',new X50AEngine());
engines.set('fujitsu',new FujitsuEngine());
for(const [key,driver] of air)engines.set(key,new driver.Engine());
const isFujitsu=()=>engine.profile.protocol==='fujitsu';
const isS21=()=>engine.profile.protocol==='s21';
const isCN105=()=>engine.profile.protocol==='cn105';
const isX50A=()=>engine.profile.protocol==='x50a';
const isTai=()=>!engine.profile.protocol||engine.profile.protocol==='taiseia';
const currentProtocol=()=>engine.profile.protocol||'taiseia';
const supportsUnknown=s=>isFujitsu()&&s.unavailable||isTai()||isS21()&&s.unavailableWire===0x80;
const isUnknown=s=>supportsUnknown(s)&&s.raw===65535;
let lastTaiId=1,preCandidateId=null,detectSource='未連線',scan={active:false,slots:[],index:0,deadline:0,next:0,busy:false,generation:0};
let engine=engines.get(1),paused=false,filter='all',selectedId=null,renderPending=false,revision=0,serialOptions=null,mode='idle';
let serialFlush;
// Device selection can pin the Fujitsu parser. Remember whether the user
// previously left discovery on auto, but never pin on a received frame.
let autoBeforeFujitsu=false;
const parser=new DiscoveryParser(),discovery=new DiscoverySession({parser}),capture=new Capture(),snapshots=new Map();
function snapshot(){revision++;snapshots.set(revision,structuredClone(engine.profile));}
snapshot();
function notify(message,success=false){$('notice').textContent=message;$('notice').classList.toggle('success',success);$('notice').hidden=false;}
function add(record){if(record.source==="串口"){count(probe,record);paintProbe();}const entry=capture.add({profileRevision:revision,protocol:discovery.protocol||currentProtocol(),...record});scheduleRender();return entry;}
function scheduleRender(){if(renderPending)return;renderPending=true;requestAnimationFrame(()=>{renderPending=false;renderStats();if(!paused)renderLog();});}
function serialFailure(error){add({direction:'SYS',kind:'event',source:'串口',error:true,description:error.message});notify(error.message);}
const transport=new SerialTransport({onData:bytes=>direct?burstReader.accept(bytes):receive(bytes,'串口'),onError:serialFailure,onState:(connected,info,meta)=>{burstReader.reset();
  if(!connected && savedManual){
    for(const [id,value] of Object.entries(savedManual))$(id).value=value;
    savedManual=null;
  }
  direct=!!(connected&&openingDirect);
  link24.reset();
  if(direct && $('serial-mode').value==='manual'){
    savedManual=Object.fromEntries(['baud','data-bits','parity','stop-bits'].map(id=>[id,$(id).value]));
  }
  reachedCap=false;
  if(connected){probe=newProbe(info);paintProbe();}
  mode=connected?'serial':'idle';if(!meta?.reconfigured)parser.clear();if(connected&&!meta?.reconfigured){resetDiscovery();detectSource='串口';}
  if(meta?.options){serialOptions=meta.options;$('baud').value=serialOptions.baudRate;$('data-bits').value=serialOptions.dataBits;$('parity').value=serialOptions.parity;$('stop-bits').value=serialOptions.stopBits;}
  $('connection-status').textContent=connected?'串口已連線':'未連線';
  $('connection-detail').textContent=connected?serialLabel(serialOptions)+' · 設備端':'設備端 · 等待控制器';
  $('connection-dot').classList.toggle('connected',connected);$('connect').hidden=connected;$('disconnect').hidden=!connected;
  lockPortControls(connected);
  $('send-status').disabled=!connected||!isTai();
  if(!connected){stopScan();resetDiscovery(true);if(activeAir())renderQuick();add({direction:'SYS',source:'串口',kind:'event',description:'連線已結束，待回覆排程與握手證據已清除'});syncSerialInputs();}
  renderDiscovery();
}});
let discoveryGeneration=0,candidateQueue=null;
function lockPortControls(locked){
  for(const button of document.querySelectorAll('[data-tab="mhi"], #open-mhi')){
    button.disabled=locked;
    button.title=locked?'請先中斷工作台的串口連線':'使用 ESP32-C3 模擬三菱重工空調';
  }
  $('rw-connect').disabled=locked;for(const id of ['protocol-mode','serial-mode','baud','data-bits','parity','stop-bits','device-type','auto-device','demo','inject','test-command','import-profile','rescan'])$(id).disabled=locked;document.querySelectorAll('#quick-commands button').forEach(b=>b.disabled=locked);}
const serialLabel=o=>`${o.baudRate} · ${o.dataBits}${o.parity[0].toUpperCase()}${o.stopBits}`;
const presetOptions=key=>({...SERIAL_PRESETS[key],flowControl:'none',bufferSize:4096});
const manualOptions=()=>({baudRate:Number($('baud').value),dataBits:Number($('data-bits').value),parity:$('parity').value,stopBits:Number($('stop-bits').value),flowControl:'none',bufferSize:4096});
function scanCandidates(){const setting=$('protocol-mode').value;if(setting!=='auto')return [setting];const first=isFujitsu()||currentProtocol()==='midea'?'taiseia':currentProtocol();return [first,...['taiseia','s21','cn105','x50a','x50a-e2','gree'].filter(p=>p!==first)];}
function showDevice(id){
  if(engine.profile.saId===id)return;
  engine=engines.get(id);
  if(isTai())lastTaiId=id;
  snapshot();renderDevice();
}
function cancelCandidateReplies(){
  candidateQueue?.abort();
  candidateQueue=null;
}
function restoreCandidate(){
  cancelCandidateReplies();
  const original=preCandidateId;
  preCandidateId=null;
  if(original!==null)showDevice(original);
}
function expireDiscovery(){
  if(!discovery.expire())return;
  if(!discovery.protocol){
    restoreCandidate();
    // A provisional lock can outlast a scan slot. A new partial header
    // already on this UART still gets one bounded chance to complete.
    if(scan.active&&parser.buffer.length)scan.next=Math.max(scan.next,parser.last);
  }
  renderDiscovery();
}
function resetDiscovery(restore=false){
  clearTimeout(serialFlush);
  ++discoveryGeneration;
  if(restore)restoreCandidate();else{cancelCandidateReplies();preCandidateId=null;}
  parser.reset($('protocol-mode').value);
  discovery.reset({protocol:$('protocol-mode').value,deviceId:engine.profile.saId,taiDeviceId:lastTaiId,autoDevice:$('auto-device').checked});
  detectSource=transport?.connected?'串口':'未連線';renderDiscovery();
}
function stopScan(){scan.active=false;scan.generation++;}
function startScan(slots){
  // A temporary Gree/Midea preview may change the displayed profile.
  // Never reorder an in-progress scan based on that preview.
  if(discovery.protocol&&!discovery.candidate)return;
  scan.slots=slots;scan.index=0;scan.active=true;
  scan.deadline=performance.now()+60000;scan.next=performance.now()+4000;
  scan.generation++;renderDiscovery();
}
async function tickScan(){
  const now=performance.now();
  if(!scan.active||scan.busy||uartAlignment)return;
  if(discovery.protocol&&!discovery.candidate){stopScan();return;}
  if(now>=scan.deadline){stopScan();notify('60 秒內未鎖定協議。可重新偵測，或固定協議並重啟控制器，讓它再次查詢。');renderDiscovery();return;}
  if(discovery.candidate||now<scan.next)return;
  // Let a split USB read finish before reopening the port. Cap this by the
  // slot boundary so repeated noise cannot indefinitely delay rotation.
  if(parser.buffer.length&&now-scan.next<parser.staleMs&&now-parser.last<parser.staleMs)return;
  scan.busy=true;const generation=scan.generation;
  try{
    scan.index=(scan.index+1)%scan.slots.length;
    serialOptions=presetOptions(scan.slots[scan.index]);parser.reset($('protocol-mode').value);
    if(await transport.reconfigure(serialOptions)&&generation===scan.generation){
      scan.next=performance.now()+4000;
      add({direction:'SYS',source:'串口',kind:'event',description:'自動偵測切換 '+serialLabel(serialOptions),serialOptions});
    }
  }
  catch(e){stopScan();notify('自動切換串口參數失敗：'+e.message);}
  finally{scan.busy=false;renderDiscovery();}
}
function syncSerialInputs(){
  const automatic=$('serial-mode').value==='auto';
  if(automatic&&!transport.connected){const preset=SERIAL_PRESETS[scanCandidates()[0]];$('baud').value=preset.baudRate;$('data-bits').value=preset.dataBits;$('parity').value=preset.parity;$('stop-bits').value=preset.stopBits;}
  for(const id of ['baud','data-bits','parity','stop-bits'])$(id).disabled=transport.connected||automatic;
}
function setLabel(id,value){const el=$(id);if(el.textContent!==value)el.textContent=value;}
function renderDiscovery(){
  const fixedFujitsu=$('protocol-mode').value==='fujitsu';
  $('rw-connect').hidden=transport.connected;
  $('fujitsu-port-hint').hidden=!fixedFujitsu; if(fixedFujitsu)paintProbe();
  $('protocol-selection-hint').hidden=fixedFujitsu;
  const protocol=discovery.protocol,offline=detectSource==='離線',prefix=offline?'離線示範 · ':'';
  setLabel('detected-protocol',prefix+(air.has(protocol)?air.get(protocol).name:protocol==='fujitsu'?'富士通 TFSXW1':protocol==='x50a'?'Daikin X50A':protocol==='cn105'?'三菱電機 CN105':protocol==='s21'?'Daikin S21':protocol==='taiseia'?'TaiSEIA':'尚未偵測'));
  setLabel('protocol-evidence',discovery.candidate?'候選協議 · 等待兩組有效問答':protocol?'依完整控制器命令與校驗確認；本輪已鎖定':'單一 ACK、雜訊或開啟串口不算辨識成功');
  const identified=['target-sa','s21-family','cn105-family','x50a-family','fujitsu-family','gree-family','midea-family'].includes(discovery.deviceBasis);
  setLabel('detected-device',identified?engine.profile.name:protocol==='taiseia'?'已宣告／預設 '+engine.profile.name:'待控制器定址');
  setLabel('device-evidence',air.has(protocol)?'依通訊格式辨識空調系列，實際機型未知':discovery.deviceBasis==='fujitsu-family'?'依 TFSXW1 封包辨識，實際室內機型號未知':discovery.deviceBasis==='x50a-family'?'依 X50A 格式辨識空調族；型號回覆為模擬宣告內容':discovery.deviceBasis==='cn105-family'?'依 01 30 標頭辨識 CN105 空調族；不含實際型號':discovery.deviceBasis==='target-sa'?'依控制器目標 SA 確認':discovery.deviceBasis==='s21-family'?'S21 空調族；不能由查詢識別實際型號':'SA=00 共通查詢不含設備類型，使用所選模擬設備');
  const labels={waiting:'等待命令',detected:discovery.candidate?'等待有效狀態問答':'協議已辨識',responding:'已回覆，待確認','identity-sent':protocol==='fujitsu'?'已回覆初始化 1，等待初始化 2':protocol==='x50a'?'已回覆 X50A 初始化':protocol==='cn105'?'已回覆 CN105 連線':'已回覆設備識別',established:air.has(protocol)?'握手完成（兩組有效問答）':protocol==='fujitsu'?'兩階段握手流程完成':['cn105','x50a'].includes(protocol)?'握手流程完成（後續命令）':'握手流程完成（定址）','waiting-ack':'等待控制器 ACK',confirmed:'握手已確認（ACK）','no-ack':'後續查詢，未收到 ACK','ack-timeout':'控制器 ACK 逾時',rejected:'控制器拒絕回覆'};
  const stale=transport.connected&&discovery.lastRx!==null&&performance.now()-discovery.lastRx>15000;
  setLabel('handshake-state',prefix+(stale?'最近 15 秒未收到有效命令':labels[discovery.stage]));
  $('handshake-state').className=!stale&&['confirmed','established'].includes(discovery.stage)?'confirmed':['ack-timeout','rejected'].includes(discovery.stage)?'warning':'';
  setLabel('handshake-evidence',discovery.evidence+(offline?'；僅離線測試，非實體控制器':''));
  const fixed=air.get($('protocol-mode').value);
  setLabel('scan-status',transport.connected&&discovery.candidate?serialLabel(serialOptions)+' · 候選確認中，10 秒內等待兩組問答':scan.active?`偵測中 · ${serialLabel(serialOptions)} · 每組 4 秒 · 剩餘 ${Math.max(0,Math.ceil((scan.deadline-performance.now())/1000))} 秒`:transport.connected?`${serialLabel(serialOptions)} · ${protocol?'協議已鎖定':'等待控制器；可按重新偵測'}`:$('serial-mode').value==='auto'?($('protocol-mode').value==='auto'?'自動：TaiSEIA／富士通／美的 9600 8N1 → S21 2400 8E2 → CN105 2400 8E1 → X50A 9600 8E1／8E2 → 格力 4800 8E1':'固定 '+(fixed?fixed.name+' · '+fixed.uart:$('protocol-mode').value==='fujitsu'?'富士通 · 9600 8N1 · 回覆延遲建議 0 ms':$('protocol-mode').value==='x50a'?'X50A · 9600 8E1':$('protocol-mode').value==='cn105'?'CN105 · 2400 8E1':$('protocol-mode').value==='s21'?'S21 · 2400 8E2':'TaiSEIA · 9600 8N1')+'；選取 COM 後開始'):'使用手動串口參數；依有效封包辨識協議');
  $('rescan').disabled=direct||scan.busy||!!uartAlignment||transport.opening;
  if(direct){
    setLabel('scan-status','CH340 讀寫實驗 · 24000 8N1 → 反相 9600 · 建議與 HA 並排顯示');
    setLabel('protocol-evidence',link24.family?link24.family+' 查詢格式 · 依取樣重建，無法核實原始校驗碼':'等待完整的初始化與能力查詢');
    setLabel('handshake-evidence','本次辨識寫入 '+link24.writes+' 筆，收到回讀 '+link24.verifies+' 筆。請在控制器核對實際狀態。');
    if(!stale&&discovery.stage==='established'){
      setLabel('handshake-state',link24.ready?'已收到狀態輪詢 · 可測試控制':reachedCap?'已收到能力查詢':'已送出 ACK2，待能力查詢');
      $('handshake-state').className=link24.ready?'confirmed':'';
    }
  }
}
$('rescan').addEventListener('click',async()=>{
  if(transport.opening||uartAlignment||scan.busy)return;stopScan();resetDiscovery(true);
  if(!transport.connected){notify('辨識狀態已重設，可以注入另一種協議或開始串口連線。',true);return;}
  scan.busy=true;
  try{const slots=scanCandidates();serialOptions=$('serial-mode').value==='auto'?presetOptions(slots[0]):serialOptions;if(await transport.reconfigure(serialOptions)){if($('serial-mode').value==='auto'&&$('protocol-mode').value==='auto')startScan(slots);notify('已重新開始偵測，請讓控制器再次送出查詢。',true);}}
  catch(e){notify(e.message);}
  finally{scan.busy=false;renderDiscovery();}
});
$('protocol-mode').addEventListener('change',()=>{
  autoBeforeFujitsu=false;
  const protocol=$('protocol-mode').value;
  if(['s21','cn105','x50a','fujitsu','gree','midea'].includes(protocol))engine=engines.get(protocol);else if(protocol==='taiseia'&&!isTai())engine=engines.get(lastTaiId);
  snapshot();resetDiscovery();renderDevice();syncSerialInputs();
});
$('serial-mode').addEventListener('change',()=>{syncSerialInputs();renderDiscovery();});
$('auto-device').addEventListener('change',()=>resetDiscovery(true));
$('s21-apply').addEventListener('click',()=>{
  try{const p=structuredClone(engine.profile);p.model=$('s21-model').value;p.replyDelay=Number($('s21-delay').value);p.rawReplies={};
    for(const line of $('s21-raw').value.split(/\r?\n/).filter(s=>s.trim())){const match=line.match(/^\s*([FR][A-Za-z0-9])\s*:\s*(.+)$/);if(!match||Object.hasOwn(p.rawReplies,match[1]))throw Error('每行請填入不重複的「命令: HEX payload」');p.rawReplies[match[1]]=Array.from(parseHex(match[2]));}
    engine.profile=validateS21Profile(p);snapshot();settingsFromProfile();notify('S21 設定已套用。',true);
  }catch(e){notify(e.message);}
});
function renderS21Detail(r){
  const control=r.bytes.length===1,valid=control||checkS21(r.bytes);
  $('packet-detail').innerHTML=`<div class="byte-grid">${r.bytes.map((b,i)=>`<div class="byte"><strong>${hex([b])}</strong><small>${control?'ACK/NAK':i===0?'STX':i===r.bytes.length-1?'ETX':i===r.bytes.length-2?'SUM':i<3?'CMD':`DATA ${i-3}`}</small></div>`).join('')}</div><div class="detail-description">${escape(r.description)}<br>${control?'單一控制字元；不以此單獨辨識協議':`SUM：${hex([checksumS21(r.bytes.slice(1,-2))])} · ${valid?'驗證通過':'不符'} · 特殊值 02/03/06/15 加 2`}${r.requestId?` · 回覆 #${r.requestId} · ${r.latencyMs} ms`:''}${r.changes?'<br>'+r.changes.map(c=>`欄位 ${c.id}：${hexWord(c.before)} → ${hexWord(c.after)}`).join(' / '):''}<br>設定檔版本 ${r.profileRevision} · ${escape(r.timestamp)}</div>`;
}

let uartAlignment=null;
const uartBusy=()=>transport.connected||transport.opening||openingDirect||scan.busy||!!uartAlignment;
const mhi=bindMhiUI({uartBusy,lockTabs:locked=>{
  // Stay on the bridge panel until its USB connection is released. The
  // handler guards below also cover queued clicks and scripted events.
  for(const button of document.querySelectorAll('[data-tab]')){
    if(button.dataset.tab==='mhi')continue;
    button.disabled=locked;
    button.title=locked?'請先中斷 C3 連線':'';
  }
}});
function showTab(tab){
  const bridge=tab==='mhi';
  if(bridge&&uartBusy())return notify('請先中斷工作台的串口連線，再使用 C3 橋接器。');
  if(!bridge&&mhi.active)return;
  $('uart-top').hidden=bridge;
  document.querySelectorAll('.tab-panel').forEach(panel=>panel.hidden=panel.id!==tab);
  document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab));
  if(bridge)mhi.refresh();
}
document.querySelectorAll('[data-tab]').forEach(button=>button.addEventListener('click',()=>showTab(button.dataset.tab)));
$('open-mhi').addEventListener('click',()=>showTab('mhi'));
if(globalThis.location?.hash==='#mhi')showTab('mhi');
window.addEventListener('pagehide',()=>{void mhi.close();});
function renderSummary(){
  const power=engine.service(isFujitsu()?0x1000:0),preferred=isFujitsu()?0x1002:!isTai()?3:{1:3,3:2,4:3,8:1,14:21,15:2}[engine.profile.saId],s=engine.service(preferred),buzzer=getBuzzerStatus(engine.profile);
  $('state-summary').innerHTML=`<div><small>電源</small><strong>${power?.enabled?(power.raw===65535?'未知':power.raw===0?'關機':'開機'):'未提供'}</strong></div><div><small>${escape(s?.name||'功能')}</small><strong style="font-size:${s?.enum?'1rem':'1.5rem'}">${s?.enabled?escape(displayValue(s,s.raw)):'未提供'}</strong></div>${buzzer?`<div class="buzzer-summary"><small>蜂鳴器</small><strong id="buzzer-state" data-state="${buzzer.state}" aria-live="polite">${escape(buzzer.text)}</strong></div>`:''}`;
}
function renderFields(){const search=$('service-search').value.trim().toLowerCase();const rows=engine.services.filter(s=>!isFujitsu()&&!activeAir()||s.enabled).filter(s=>`${s.name} ${s.id.toString(16).padStart(2,'0')} ${s.command??''}`.toLowerCase().includes(search));$('device-fields').innerHTML=rows.map(s=>{const id=`value-${s.id}`,value=(s.signed?signed(s.raw):s.raw)-(s.offset||0);return `<div class="service-field"><label for="${id}" title="${escape(s.rangeBasis)}">${escape(s.name)}<small>${escape(isTai()?'0x'+hex([s.id]):s.command)} · ${s.writable?'R/W':'R'}${s.unit?' · '+escape(s.unit):''}</small></label><div class="unit-value">${s.enum?`<select id="${id}" data-value="${s.id}" ${isUnknown(s)?'disabled':''}>${Object.entries(s.enum).map(([k,v])=>`<option value="${k}" ${Number(k)===s.raw?'selected':''}>${k} · ${escape(v)}</option>`).join('')}</select>`:`<input id="${id}" data-value="${s.id}" type="number" min="${Number(((s.min-(s.offset||0))*s.scale).toFixed(4))}" max="${Number(((s.max-(s.offset||0))*s.scale).toFixed(4))}" step="${s.step??s.scale}" value="${isUnknown(s)?'':Number((value*s.scale).toFixed(4))}" ${isUnknown(s)?'disabled':''}>`}</div><label class="service-unknown" ${supportsUnknown(s)?'':'hidden'}><input type="checkbox" data-unknown="${s.id}" ${isUnknown(s)?'checked':''}>${isS21()?'未指定／不適用 (80)':'無資料 FFFF'}${s.confidence?.includes('待')?' · '+escape(s.confidence):''}</label></div>`;}).join('')||'<p class="no-fields">沒有符合條件的功能，可至協定設定啟用。</p>';
  $('device-fields').querySelectorAll('[data-value]').forEach(input=>input.addEventListener('change',()=>{const s=engine.service(Number(input.dataset.value));const value=Number(input.value)/(s.enum?1:s.scale)+(s.offset||0);if(!Number.isFinite(value)||Math.abs(value-Math.round(value))>0.00001||input.value===''){notify('請輸入符合步進的數值');renderFields();return;}const raw=activeAir()?Math.round(value):Math.round(value)&65535;const error=validateValue(s,raw,{local:true})||(isCN105()&&s.id===3&&engine.profile.temperatureEncoding==='legacy'&&raw%2?'傳統編碼僅支援整數設定溫度':null);if(error||Math.round(value)<s.min||Math.round(value)>s.max){notify(error||'數值超出範圍');renderFields();return;}const before=s.raw;s.raw=raw;add({direction:'LOCAL',kind:'event',source:'手動',description:`${s.name} · ${displayValue(s,before)} → ${displayValue(s,raw)}`,change:{id:s.id,before,after:raw}});renderSummary();if(currentProtocol()==='gree')renderQuick();}));
  $('device-fields').querySelectorAll('[data-unknown]').forEach(input=>input.addEventListener('change',()=>{const s=engine.service(Number(input.dataset.unknown)),before=s.raw;const original=(isFujitsu()?FUJITSU_PROFILE:isS21()?S21_PROFILE:PROFILES.find(p=>p.saId===engine.profile.saId))?.services.find(f=>f.id===s.id);s.raw=input.checked?65535:(original?.raw??s.min)&65535;if(validateValue(s,s.raw,{local:true}))s.raw=(s.enum?Number(Object.keys(s.enum)[0]):s.min)&65535;add({direction:'LOCAL',kind:'event',source:'手動',description:`${s.name} · ${displayValue(s,s.raw)}`,change:{id:s.id,before,after:s.raw}});renderFields();renderSummary();}));
}
function updateInputs(){renderSummary();for(const s of engine.services){const input=$(`value-${s.id}`),unknown=document.querySelector(`[data-unknown="${s.id}"]`);if(input&&document.activeElement!==input){input.disabled=isUnknown(s);input.value=isUnknown(s)?'':s.enum?s.raw:Number((((s.signed?signed(s.raw):s.raw)-(s.offset||0))*s.scale).toFixed(4));}if(unknown)unknown.checked=isUnknown(s);}}
function settingsFromProfile(){const p=engine.profile;$('tai-settings').hidden=!isTai();$('s21-settings').hidden=!isS21();$('cn105-settings').hidden=!isCN105();$('x50a-settings').hidden=!isX50A();$('fujitsu-settings').hidden=!isFujitsu();
  for(const key of air.keys())$(key+'-settings').hidden=p.protocol!==key;
  if(activeAir()){
    $(p.protocol+'-delay').value=p.replyDelay;
    if(p.protocol==='gree'){
      $('gree-variant').value=p.variant;
      $('gree-codec').value=p.tempCodec;
    }else{
      $('midea-sync').value=p.syncMode;
      $('midea-capabilities').checked=p.capabilities;
      $('midea-energy').value=p.energyMode;
    }
    return;
  }
  if(isFujitsu()){
    $('fujitsu-delay').value=p.replyDelay;
    $('fujitsu-features').innerHTML=p.services.filter(s=>s.cap).map(s=>
      `<label><input type="checkbox" data-fujitsu="${s.id}" ${s.enabled?'checked':''}> ${escape(s.name)} <small>0x${hexWord(s.cap)}</small></label>`).join('');
    return;
  }
  if(isX50A()){$('x50a-model').value=p.model;$('x50a-delay').value=p.replyDelay;$('x50a-outdoor').value=p.outdoorReply;return;}if(isCN105()){$('cn105-delay').value=p.replyDelay;$('cn105-temperature').value=p.temperatureEncoding;return;}if(isS21()){$('s21-model').value=p.model;$('s21-delay').value=p.replyDelay;$('s21-raw').value=Object.entries(p.rawReplies).map(([k,v])=>k+': '+hex(v)).join('\n');$('s21-command-list').textContent=Object.entries(S21_COMMANDS).map(([k,v])=>k+' '+v).join('　/　');return;}$('brand').value=p.brand;$('model').value=p.model;$('protocol-version').value=p.version.join('.');$('device-kind').value=p.registerByte5;$('class-id').value=p.classId;$('reply-delay').value=p.replyDelay;$('invalid-policy').value=p.invalidPolicy;$('services-format').value=p.servicesFormat;}
function renderCapabilities(){if(!isTai())return;$('capability-table').innerHTML=engine.profile.services.map(s=>`<tr><td><input type="checkbox" data-enable="${s.id}" aria-label="支援 ${escape(s.name)}" ${s.enabled?'checked':''}></td><td><code>0x${hex([s.id])}</code></td><td>${escape(s.name)}<br><small title="${escape(s.rangeBasis)}">${s.min}–${s.max}${s.writeValues?' · 寫入僅重設0':''}</small></td><td><input type="checkbox" data-writable="${s.id}" aria-label="允許寫入 ${escape(s.name)}" ${s.writable?'checked':''}></td><td><input type="text" maxlength="4" data-cap="${s.id}" aria-label="${escape(s.name)} 能力值" value="${hexWord(s.capability)}" title="${escape(s.capabilityBasis)}"></td><td><span class="source-note" title="${escape(s.source)}">${escape(s.confidence)}</span><br><span class="source-note">${escape(s.capabilityBasis)}</span></td></tr>`).join('');
  $('capability-table').querySelectorAll('input').forEach(input=>input.addEventListener('change',()=>{const p=structuredClone(engine.profile),id=Number(input.dataset.enable??input.dataset.writable??input.dataset.cap),s=p.services.find(s=>s.id===id);if(input.dataset.enable!==undefined)s.enabled=input.checked;else if(input.dataset.writable!==undefined){s.writable=input.checked;s.confidence='使用者調整讀寫權限';}else{if(!/^[0-9a-f]{4}$/i.test(input.value)){notify('能力值須為 4 碼 HEX');renderCapabilities();return;}s.capability=parseInt(input.value,16);s.capabilityBasis='使用者設定原始值';}try{validateProfile(p);engine.profile=p;snapshot();add({direction:'LOCAL',source:'設定',kind:'event',description:`已修改 ${s.name} 支援／存取／能力值`});renderFields();renderSummary();renderCapabilities();}catch(e){notify(e.message);renderCapabilities();}}));
}
let lastShortcut='',lastDefault='06 00 08 FF FF 0E';
function renderDevice(){const p=engine.profile;
  const cmd=$('test-command'),defaultTest='06 00 08 FF FF 0E';
  const nextDefault=activeAir()?hex(activeAir().demo(p)[0]):isFujitsu()?hex(initFujitsu()):defaultTest;
  if(!cmd.value||cmd.value===lastDefault||cmd.value===defaultTest||lastShortcut===cmd.value)cmd.value=nextDefault;
  lastDefault=nextDefault;
  $('device-name').textContent=p.name;$('sa-chip').textContent=activeAir()?p.protocol.toUpperCase():isFujitsu()?'FUJITSU TFSXW1':isX50A()?'DAIKIN X50A':isCN105()?'MITSUBISHI CN105':isS21()?'DAIKIN S21':`SA 0x${hex([p.saId])}`;$('capability-device').textContent=p.name;$('profile-confidence').textContent=p.confidence;$('device-type').value=p.saId;$('send-status').hidden=!isTai();$('send-status').disabled=!transport.connected||!isTai();renderSummary();renderFields();settingsFromProfile();renderCapabilities();renderQuick();syncSerialInputs();}
function fujitsuSet(){return writeFujitsu([[0x1000,1],[0x1001,1],[0x1002,245],[0x1003,8]]);}
function fujitsuQuick(){
  const items=[['初始化 1',initFujitsu(1)],['初始化 2',initFujitsu(2)],
    ['查詢電源與溫度',readFujitsu([0x1000,0x1002,0x1033,0x2020])],
    ['開機／冷房 24.5 °C／中風',fujitsuSet()],['自動風速',writeFujitsu([[0x1003,0]])]];
  for(const id of [0x1011,0x1023])if(engine.service(id).enabled)
    items.push(['開啟'+engine.service(id).name,writeFujitsu([[id,1]])]);
  items.push(['關機',writeFujitsu([[0x1000,0]])]);
  return items;
}
function renderQuick(){const commands=activeAir()?activeAir().quick(engine.profile):isFujitsu()?fujitsuQuick():isX50A()?[['AA 初始化',connectX50A()],['型號 BA',queryX50A(0xba)],['溫度 BD',queryX50A(0xbd)],['風向 BE',queryX50A(0xbe)],['室外 B7',queryX50A(0xb7)],['開機／24.5°C',sampleSetX50A()],['風速 3／擺風',sampleFanX50A()],['讀設定 CA',queryX50A(0xca)]]:isCN105()?[['CONNECT 握手',connectCN105()],['讀設定 02',queryCN105(2)],['室內外溫度 03',queryCN105(3)],['運轉狀態 06',queryCN105(6)],['開機／24.5°C／擺風',sampleSetCN105()]]:isS21()?[['讀狀態 F1',frameS21('F1')],['版本 F8',frameS21('F8')],['室溫 RH',frameS21('RH')],['開機 D1',frameS21('D1',[49,51,80,65])],['控制器 ACK',Uint8Array.of(6)]]:[['註冊',frame(0,0,65535)],['完整狀態',frame(0,8,65535)],['功能清單',frame(0,7,65535)],['讀電源',frame(engine.profile.saId,0,65535)],['開機',frame(engine.profile.saId,128,1)],['關機',frame(engine.profile.saId,128,0)]];$('quick-commands').innerHTML=commands.map(([label,bytes])=>`<button data-hex="${hex(bytes)}" ${transport.connected?'disabled':''}>${escape(label)}<code title="${hex(bytes)}"> ${activeAir()?hex(bytes.slice(0,5))+' … '+bytes.length+' B':hex(bytes)}</code></button>`).join('');$('quick-commands').querySelectorAll('button').forEach(button=>button.addEventListener('click',()=>{$('test-command').value=lastShortcut=button.dataset.hex;inject();}));}
function receive(bytes,source){
  expireDiscovery();
  detectSource=source;
  add({direction:'RX',kind:'chunk',source,protocol:discovery.protocol||'unknown',bytes,description:'原始接收區塊 · '+bytes.length+' bytes'});
  clearTimeout(serialFlush);
  const events=source==='串口'?parser.pushSerial(bytes):parser.push(bytes);
  for(const event of events)processEvent(event,source);
  if(parser.burstStart!==null)serialFlush=setTimeout(()=>{
    if(!transport.connected)return;
    for(const event of parser.flushSerial())processEvent(event,'串口');
    renderDiscovery();
  },SERIAL_GAP_MS);
  // A partial USB chunk has no new handshake evidence to display. During
  // established Fujitsu polling the writer's completion updates the status.
  const polling=source==='串口'&&discovery.protocol==='fujitsu'&&
    discovery.stage==='established'&&$('auto-reply').checked;
  if(!polling)renderDiscovery();
}
const alignmentChecks={
  s21:isS21Request,
  taiseia:b=>isTaiRequest(b)&&(!b[1]||$('auto-device').checked||b[1]===lastTaiId),
  cn105:isCN105DiscoveryRequest,x50a:isX50ADiscoveryRequest,fujitsu:isFujitsuRequest,
  gree:isGreeRequest,midea:isMideaRequest
};
function needsAlignment({protocol,bytes,type}){
  if(direct)return false;
  // Another event in the same USB chunk can establish the session before
  // this pre-parsed event runs. Do not reopen a committed UART for it.
  if(discovery.protocol&&!discovery.candidate&&protocol!==discovery.protocol)return false;
  if(type!=='frame'||$('serial-mode').value!=='auto'||!alignmentChecks[protocol]?.(bytes))return false;
  return Object.entries(SERIAL_PRESETS[protocol]).some(([key,value])=>
    !(protocol==='x50a'&&key==='stopBits'&&[1,2].includes(serialOptions?.stopBits))&&serialOptions?.[key]!==value);
}
function alignUART(event,source){
  const protocol=event.protocol;
  const label=air.get(protocol)?.name??({fujitsu:'富士通',x50a:'X50A',cn105:'CN105',taiseia:'TaiSEIA',s21:'S21'})[protocol];
  const job={generation:discoveryGeneration,events:[[event,source]]};uartAlignment=job;
  void (async()=>{
    try{
      // Correct RX can occasionally arrive with a mismatched UART preset.
      // Align TX first, preserving already parsed events and a partial tail.
      while(transport.opening&&job.generation===discoveryGeneration)await new Promise(resolve=>setTimeout(resolve,10));
      if(job.generation!==discoveryGeneration||!transport.connected)return;
      if(!await transport.reconfigure(presetOptions(protocol))||job.generation!==discoveryGeneration)return;
      if(scan.active){
        const slot=['fujitsu','midea'].includes(protocol)?'taiseia':protocol;
        scan.index=scan.slots.indexOf(slot);scan.next=performance.now()+4000;
      }
      uartAlignment=null;add({direction:'SYS',source,protocol,kind:'event',description:'依有效 '+label+' 命令校正串口為 '+serialLabel(serialOptions)+'，開始回覆'});
      for(const [pending,origin] of job.events)processEvent(pending,origin);
    }catch(e){notify(label+' 串口參數校正失敗：'+e.message);}
    finally{if(uartAlignment===job)uartAlignment=null;renderDiscovery();}
  })();
}
function processEvent(event,source){
  if(source==='串口'&&uartAlignment){uartAlignment.events.push([event,source]);return;}
  if(source==='串口'&&needsAlignment(event)){alignUART(event,source);return;}
  if(event.type==='error'){add({direction:'RX',source,protocol:event.protocol,kind:'error',error:true,bytes:event.bytes,description:event.reason});return;}
  const bytes=event.bytes,protocol=event.protocol;
  if(event.type==='control'){const ack=discovery.control(bytes[0]);add({direction:'RX',source,protocol,kind:'frame',bytes,description:decodeS21(bytes)+' · '+ack.reason,error:bytes[0]===21});renderDiscovery();return;}
  const previousProtocol=discovery.protocol;
  const observed=discovery.observe(protocol,bytes);
  if(observed.accepted){
    if(scan.active&&!discovery.candidate){stopScan();add({direction:'SYS',kind:'event',source,protocol,description:'已鎖定 '+protocol+' · '+(serialOptions?serialLabel(serialOptions):'離線')});}
    if(previousProtocol!==protocol)cancelCandidateReplies();
    if(discovery.candidate){
      preCandidateId??=engine.profile.saId;
      candidateQueue??=new AbortController();
    }else preCandidateId=null;
    showDevice(observed.deviceId);
  }
  const entry=add({direction:'RX',source,protocol,kind:'frame',bytes,reconstructed:direct,checksumValid:direct?null:true,description:air.has(protocol)?air.get(protocol).inspect(bytes,engine.profile.protocol===protocol?engine.profile:undefined).summary:protocol==='fujitsu'?decodeFujitsu(bytes):protocol==='x50a'?decodeX50A(bytes):protocol==='cn105'?decodeCN105(bytes):protocol==='s21'?decodeS21(bytes):decode(bytes,engine.profile,'RX')});
  if(observed.echo){entry.description+=' · '+observed.reason;entry.echo=true;return;}
  if(!observed.accepted){entry.description+=' · '+observed.reason;entry.error=true;capture.counts.error++;return;}
  if(!$('auto-reply').checked){entry.description+=' · 自動回覆已停用';return;}
  const result=engine.handle(bytes);entry.description=(direct?'依取樣重建 · ':'')+result.reason;entry.accepted=result.accepted;entry.change=result.change;entry.changes=result.changes;
  if(!result.accepted){
    entry.error=true;capture.counts.error++;
    if(direct&&bytes[0]===2){link24.writes--;link24.pending=[];}
  }
  // Normal TFSXW1 initialization and A/B/C polling never change a control.
  // Leave in-progress edits and the form alone on this frequent reply path.
  if(protocol!=='fujitsu'||result.changes?.length)updateInputs();
  if(protocol==='gree'&&result.changes?.length&&source==='離線')renderQuick();
  const responses=protocol!=='taiseia'?result.responses:result.response?[result.response]:[];
  if(!responses?.length)return;
  if(protocol==='taiseia'&&bytes[1]===0&&[0,4].includes(bytes[2]))discovery.declared=true;
  const rev=revision,session=discoveryGeneration;
  // TFSXW1 replies are already encoded. Only the configured delay and the
  // immutable profile metadata for this revision are needed after the write.
  const profile=protocol==='fujitsu'?snapshots.get(rev):structuredClone(engine.profile);
  const signal=candidateQueue?.signal;
  const sent=()=>{if(!snapshots.has(rev))snapshots.set(rev,profile);for(const response of responses){add({direction:'TX',source,protocol,kind:'frame',bytes:response,profileRevision:rev,requestId:entry.id,latencyMs:Number((performance.now()-entry.monotonicMs).toFixed(3)),checksumValid:true,description:air.has(protocol)?air.get(protocol).inspect(response,profile).summary:protocol==='fujitsu'?decodeFujitsu(response):protocol==='x50a'?decodeX50A(response):protocol==='cn105'?decodeCN105(response):protocol==='s21'?decodeS21(response):decode(response,profile,'TX',bytes),format:protocol==='taiseia'&&bytes[1]===0&&bytes[2]===0?'registration':profile.servicesFormat==='bare'&&bytes[1]===0&&bytes[2]===7?'bare-services':'standard',error:!result.accepted});if(session===discoveryGeneration&&result.accepted&&!signal?.aborted&&discovery.protocol===protocol){
      discovery.sent(protocol,bytes,response);
      if(!discovery.protocol)restoreCandidate();
      else if(!discovery.candidate){preCandidateId=null;candidateQueue=null;}
      if(scan.active&&air.has(protocol)&&discovery.stage==='established'){
        stopScan();add({direction:'SYS',kind:'event',source,protocol,description:'兩組問答完成，已鎖定 '+air.get(protocol).name});
      }
    }}renderDiscovery();};
  if(source==='串口'){
    const wire=direct?encode24(responses[0],link24.family!=='Benas09'):Uint8Array.from(responses.flatMap(b=>Array.from(b)));
    transport.send(wire,direct?0:profile.replyDelay,sent,signal).catch(()=>{});
  }else sent();
}
setInterval(()=>{
  expireDiscovery();
  for(const event of parser.expire())processEvent(event,mode==='serial'?'串口':'離線');
  if(discovery.lastRx!==null)renderDiscovery();
  void tickScan();
},100);
function renderStats(){$('rx-count').textContent=capture.counts.RX;$('tx-count').textContent=capture.counts.TX;$('error-count').textContent=capture.counts.error;$('log-count').textContent=capture.records.length;$('dropped-count').textContent=capture.dropped?`已移除最早 ${capture.dropped} 筆 · 請定期匯出`:'所有記錄僅保留在此瀏覽器工作階段';}
const logWindow=new PacketWindow();
const logTime=new Intl.DateTimeFormat('zh-TW',{hour:'numeric',minute:'2-digit',second:'2-digit',hour12:false});
function packetRow(r){
  const date=new Date(r.timestamp),time=logTime.format(date)+'.'+String(date.getMilliseconds()).padStart(3,'0');
  return `<button class="packet-row ${r.error?'error':''} ${r.id===selectedId?'selected':''}" data-record="${r.id}"><span><time>${time}</time><span class="direction ${r.direction==='TX'?'tx':''}">${escape(r.direction)}</span><span class="source">${escape(r.source)} · ${escape(air.has(r.protocol)?air.get(r.protocol).name:r.protocol==='fujitsu'?'富士通':r.protocol==='x50a'?'X50A':r.protocol==='cn105'?'CN105':r.protocol==='s21'?'S21':r.protocol==='taiseia'?'TaiSEIA':'待辨識')} / #${r.id}</span></span><span class="hex">${r.bytes.length?hex(r.bytes):'—'}${r.kind==='chunk'?'<small> RAW</small>':''}</span><span class="description">${escape(r.description)}</span></button>`;
}
$('packet-log').addEventListener('click',event=>{
  const row=event.target.closest('[data-record]');
  if(!row)return;
  selectedId=Number(row.dataset.record);
  renderDetail();
  $('packet-log').querySelector('.selected')?.classList.remove('selected');
  row.classList.add('selected');
});
function renderLog(){
  const search=$('log-search').value.trim().toLowerCase(),chunks=$('show-chunks').checked;
  const {rows,reset,overflow}=logWindow.update(capture.records,JSON.stringify([filter,chunks,search]),r=>
    (chunks||r.kind!=='chunk')&&(filter==='all'||filter==='error'&&r.error||r.direction===filter)&&
    (!search||`${hex(r.bytes)} ${r.description} ${r.source} ${r.protocol}`.toLowerCase().includes(search))
  );
  const el=$('packet-log');
  if(!rows.length){
    const empty=capture.records.length?'沒有符合的紀錄':'等待第一個封包';
    if(el.firstElementChild?.querySelector('h3')?.textContent!==empty)
      el.innerHTML=`<div class="empty-state"><span class="empty-icon">⌁</span><h3>${empty}</h3><p>連接串口，或先執行離線測試。</p></div>`;
  }else{
    const last=Number(el.lastElementChild?.dataset.record);
    if(reset||last!==rows.at(-1).id||Number(el.firstElementChild?.dataset.record)!==rows[0].id){
      const atBottom=el.scrollTop+el.clientHeight>=el.scrollHeight-55;
      if(reset||!last||last<rows[0].id){
        el.innerHTML=rows.map(packetRow).join('');
      }else{
        // Preserve retained rows, focus, and scroll position while streaming.
        while(Number(el.firstElementChild.dataset.record)<rows[0].id)el.firstElementChild.remove();
        const added=rows.filter(r=>r.id>last);
        if(added.length)el.insertAdjacentHTML('beforeend',added.map(packetRow).join(''));
      }
      if(atBottom)el.scrollTop=el.scrollHeight;
    }
  }
  $('capture-state').textContent=paused?'畫面已暫停 · 擷取與回覆持續':`即時顯示 · ${overflow?'畫面顯示最新600筆，匯出保留全部':'重複封包逐筆保留'}`;
}
function renderDetail(){const r=capture.records.find(r=>r.id===selectedId);$('translate-selected').disabled=!r||!r.bytes.length;if(!r){$('selected-id').textContent='選取一筆紀錄查看';$('packet-detail').textContent='選取封包後可查看各欄位、原始值與校驗結果。';return;}$('selected-id').textContent=`#${r.id} · ${r.source} · ${r.bytes.length} bytes`;if(['cn105','x50a','fujitsu','gree','midea'].includes(r.protocol)){const detail=air.has(r.protocol)?air.get(r.protocol).inspect(r.bytes,snapshots.get(r.profileRevision)):r.protocol==='fujitsu'?inspectFujitsu(r.bytes):r.protocol==='x50a'?inspectX50A(r.bytes):inspectCN105(r.bytes);$('packet-detail').innerHTML=`<p>${escape(detail.summary)}</p><div class="table-scroll"><table><thead><tr><th>位置</th><th>欄位</th><th>HEX</th><th>解讀</th></tr></thead><tbody>${detail.fields.map(f=>`<tr><td>${f.offset}</td><td>${escape(f.label)}</td><td>${f.raw}</td><td>${escape(f.value)}</td></tr>`).join('')}</tbody></table></div><p>${escape(detail.warnings.join('；'))}</p>`;return;}if(r.protocol==='s21'){renderS21Detail(r);return;}const frameKind=r.kind==='frame';$('packet-detail').innerHTML=`<div class="byte-grid">${r.bytes.map((b,i)=>`<div class="byte"><strong>${hex([b])}</strong><small>${(!frameKind||r.format==='bare-services'&&i>0&&i<r.bytes.length-1)?`[${i}]`:i===0?'LEN':i===1?'SA':i===2?'SERVICE':i===r.bytes.length-1?'XOR':r.bytes.length===6?(i===3?'DATA HI':'DATA LO'):`[${i}]`}</small></div>`).join('')}</div><div class="detail-description">${escape(r.description)}${frameKind?`<br>XOR：${hex([xor(r.bytes.slice(0,-1))])} · ${checkFrame(r.bytes)?'驗證通過':'不符'}`:''}${r.requestId?` · 回覆 #${r.requestId} · ${r.latencyMs} ms`:''}${r.change?`<br>狀態變更 0x${hex([r.change.id])}：${hexWord(r.change.before)} → ${hexWord(r.change.after)}`:''}<br>設定檔版本 ${r.profileRevision} · ${escape(r.timestamp)}</div>${tupleDetail(r)}`;}
function inject(){if(transport.connected||transport.opening)return notify('實體連線期間停用離線命令，避免混淆擷取來源');try{mode='offline';receive(parseHex($('test-command').value),'離線');notify('離線命令已送入同一個設備引擎；未使用實體串口。',true);}catch(e){notify(e.message);}}
$('inject').addEventListener('click',inject);
$('demo').addEventListener('click',()=>{if(transport.connected||transport.opening)return;resetDiscovery();$('auto-reply').checked=true;mode='offline';
  if(activeAir()){
    const driver=activeAir();
    for(const frame of driver.demo(engine.profile))receive(frame,'離線');
    const ok=discovery.stage==='established';
    notify(driver.name+(ok?' 離線問答、寫入與讀回完成。':' 未完成兩組有效問答，請查看封包紀錄。'),ok);
    return;
  }
  if(isFujitsu()){
    const first=initFujitsu(1);
    receive(first.slice(0,3),'離線');receive(first.slice(3),'離線');
    receive(initFujitsu(2),'離線');
    for(const key of ['init1','init2','init3','A'])receive(readFujitsu(FUJITSU_GROUPS[key]),'離線');
    receive(fujitsuSet(),'離線');
    receive(readFujitsu([0x1000,0x1001,0x1002,0x1003]),'離線');
    for(const key of ['B','C'])receive(readFujitsu(FUJITSU_GROUPS[key]),'離線');
    notify('富士通離線測試已執行，請查看雙階段握手、能力查詢、設定冷房 24.5 °C 及 A／B／C 讀回紀錄。未使用實體串口。',true);
    return;
  }
  if(isX50A()){const c=connectX50A();receive(c.slice(0,2),'離線');receive(c.slice(2),'離線');for(const b of [queryX50A(0xba),queryX50A(0xbb),sampleSetX50A(),sampleFanX50A(),queryX50A(0xca),queryX50A(0xbd),queryX50A(0xbe),queryX50A(0xb7)])receive(b,'離線');notify('X50A 離線示範完成：AA 初始化、型號、開機／24.5°C、風速 3／擺風與狀態讀回；不是實體握手。',true);return;}if(isCN105()){const c=connectCN105();receive(c.slice(0,4),'離線');receive(c.slice(4),'離線');receive(queryCN105(2),'離線');receive(sampleSetCN105(),'離線');for(const code of [2,3,4,6,9,0x42])receive(queryCN105(code),'離線');notify('CN105 離線示範完成：CONNECT、7A、後續查詢、SET／61 ACK、狀態讀回；不是實體握手。',true);return;}if(isS21()){
  const f1=frameS21('F1');receive(f1.slice(0,2),'離線');receive(f1.slice(2),'離線');receive(Uint8Array.of(6),'離線');receive(frameS21('D1',[49,51,76,53]),'離線');receive(frameS21('F1'),'離線');receive(Uint8Array.of(6),'離線');receive(frameS21('RH'),'離線');receive(Uint8Array.of(6),'離線');notify('S21 離線示範已完成：查詢、ACK、控制與讀回。此確認來自示範資料，尚未使用實體串口。',true);return;}
  const p=engine.profile,sample={1:[3,26],3:[2,2],4:[3,55],8:[1,3],14:[21,1],15:[2,3]}[p.saId],requests=[frame(0,0,65535),frame(0,7,65535),frame(p.saId,128,1),frame(p.saId,128|sample[0],sample[1]),frame(p.saId,sample[0],65535),frame(0,8,65535)];receive(requests[0].slice(0,2),'離線');receive(Uint8Array.from([...requests[0].slice(2),...requests.slice(1).flatMap(b=>Array.from(b))]),'離線');notify(p.name+' 離線註冊、讀寫與狀態查詢完成；所有握手證據標記為離線。',true);
});
$('rw-connect').addEventListener('click',async()=>{
  if(mhi.active)return;
  if(!isSecureContext||!navigator.serial)return notify('需要 Chrome 或 Edge，請透過本機伺服器開啟。');
  if(transport.connected||transport.opening)return;
  $('protocol-mode').value='fujitsu';
  $('protocol-mode').dispatchEvent(new Event('change'));
  $('auto-reply').checked=true;
  resetDiscovery();detectSource='串口';
  lockPortControls(true);$('connect').disabled=true;openingDirect=true;
  try{
    serialOptions={...presetOptions('fujitsu'),baudRate:24000};
    if(!await transport.connect(serialOptions,navigator.serial,{filters:[{usbVendorId:0x1a86,usbProductId:0x7523}]}))return;
    snapshot();
    notify('CH340 讀寫實驗 · 僅供模擬器，請勿連接真實家電。未辨識的命令不回覆。請避免讓瀏覽器休眠。',true);
  }catch(e){notify(e.name==='NotFoundError'?'已取消串口選擇':e.message);}
  finally{openingDirect=false;$('connect').disabled=false;lockPortControls(transport.connected);syncSerialInputs();renderDiscovery();}
});
$('connect').addEventListener('click',async()=>{
  if(mhi.active)return;
  if(!isSecureContext)return notify('Web Serial 需要 HTTPS 或 localhost');
  resetDiscovery(true);detectSource='串口';const slots=scanCandidates();
  serialOptions=$('serial-mode').value==='auto'?presetOptions(slots[0]):manualOptions();
  $('connect').disabled=true;lockPortControls(true);
  try{if(!await transport.connect(serialOptions))return;snapshot();add({direction:'SYS',source:'串口',kind:'event',description:'已連接 · '+serialLabel(serialOptions),serialOptions});if($('serial-mode').value==='auto'&&$('protocol-mode').value==='auto')startScan(slots);notify('串口已連接，正在等待控制器查詢；有效封包會自動辨識並回覆。',true);}
  catch(e){notify(e.name==='NotFoundError'?'已取消串口選擇':e.message);}
  finally{$('connect').disabled=false;lockPortControls(transport.connected);syncSerialInputs();renderDiscovery();}
});
$('disconnect').addEventListener('click',async()=>{$('disconnect').disabled=true;await transport.disconnect();$('disconnect').disabled=false;});
$('send-status').addEventListener('click',()=>{const bytes=engine.status();transport.send(bytes,0,()=>add({direction:'TX',kind:'frame',source:'串口',bytes,checksumValid:true,description:'手動送出完整狀態'})).catch(()=>{});});
$('device-type').addEventListener('change',()=>{
  const selected=$('device-type').value,protocol=$('protocol-mode');
  engine=engines.get(engines.has(selected)?selected:Number(selected));
  if(isTai())lastTaiId=engine.profile.saId;
  if(isFujitsu()){
    // A universal controller usually probes TaiSEIA before TFSXW1.
    // Do not answer that earlier probe when the user chose Fujitsu.
    if(protocol.value==='auto')autoBeforeFujitsu=true;
    protocol.value='fujitsu';
  }else{
    if(autoBeforeFujitsu)protocol.value='auto';
    else if(protocol.value!=='auto')protocol.value=currentProtocol();
    autoBeforeFujitsu=false;
  }
  $('service-search').value='';
  snapshot();resetDiscovery();renderDevice();syncSerialInputs();
  add({direction:'LOCAL',kind:'event',source:'設定',description:'選定模擬設備：'+engine.profile.name});
});
$('reset-state').addEventListener('click',()=>{
  if(activeAir()){
    const driver=activeAir();
    engine=new driver.Engine({...engine.profile,services:driver.base.services});
    engines.set(currentProtocol(),engine);snapshot();renderDevice();
    add({direction:'LOCAL',kind:'event',source:'手動',description:'設備狀態已重設為模擬初值'});
    return;
  }
  const base=isFujitsu()?FUJITSU_PROFILE:isX50A()?X50A_PROFILE:isCN105()?CN105_PROFILE:isS21()?S21_PROFILE:PROFILES.find(p=>p.saId===engine.profile.saId);for(const s of engine.profile.services){const original=base.services.find(f=>f.id===s.id);s.raw=original?.raw??((s.enum?Number(Object.keys(s.enum)[0]):s.min)&65535);if(validateValue(s,s.raw,{local:true}))s.raw=65535;}snapshot();renderFields();renderSummary();add({direction:'LOCAL',kind:'event',source:'手動',description:'設備狀態已重設為模擬初值'});});
$('service-search').addEventListener('input',renderFields);
$('log-search').addEventListener('input',()=>{if(!paused)renderLog();});$('show-chunks').addEventListener('change',()=>{if(!paused)renderLog();});
document.querySelectorAll('[data-direction]').forEach(button=>button.addEventListener('click',()=>{filter=button.dataset.direction;document.querySelectorAll('[data-direction]').forEach(b=>b.classList.toggle('active',b===button));if(!paused)renderLog();}));
$('pause').addEventListener('click',()=>{paused=!paused;$('pause').textContent=paused?'恢復畫面':'暫停畫面';$('capture-state').textContent=paused?'畫面已暫停 · 擷取與回覆持續':'即時顯示 · 重複封包逐筆保留';if(!paused)renderLog();});
$('clear-log').addEventListener('click',()=>{capture.clear();selectedId=null;const current=structuredClone(engine.profile);snapshots.clear();revision++;snapshots.set(revision,current);renderStats();renderLog();renderDetail();});
$('auto-reply').addEventListener('change',()=>add({direction:'LOCAL',kind:'event',source:'設定',description:`自動回覆${$('auto-reply').checked?'啟用':'停用'}（已排入的回覆仍會完成）`}));
for(const id of ['brand','model','protocol-version','device-kind','class-id','reply-delay','invalid-policy','services-format'])$(id).addEventListener('change',()=>{const p=structuredClone(engine.profile);p.brand=$('brand').value;p.model=$('model').value;p.version=$('protocol-version').value.split('.').map(Number);p.registerByte5=Number($('device-kind').value);p.classId=Number($('class-id').value);p.replyDelay=Number($('reply-delay').value);p.invalidPolicy=$('invalid-policy').value;p.servicesFormat=$('services-format').value;try{validateProfile(p);engine.profile=p;snapshot();add({direction:'LOCAL',kind:'event',source:'設定',description:'設備識別／回覆設定已更新'});notify('設定已套用，後續查詢會使用新設定。',true);}catch(e){notify(e.message);settingsFromProfile();}});
function download(name,data,type){const url=URL.createObjectURL(new Blob([data],{type})),link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
const stamp=()=>new Date().toISOString().replace(/[:.]/g,'-');
function tupleDetail(record){
  const b=record.bytes,p=snapshots.get(record.profileRevision);if(record.protocol!=='taiseia'||record.direction!=='TX'||record.kind!=='frame'||!p)return '';
  let start,capabilities=false;
  if(record.format==='bare-services'){start=1;capabilities=true;}
  else if(record.format!=='registration'&&b[1]===0&&[7,8].includes(b[2])){start=3;capabilities=b[2]===7;}
  else if(b[1]===0&&b[2]===p.classId&&b.length>=11){const brandEnd=b.indexOf(0,8),modelEnd=b.indexOf(0,brandEnd+1);if(brandEnd<8||modelEnd<brandEnd)return '';start=modelEnd+1;capabilities=true;}
  else return '';
  const rows=[];for(let i=start;i+2<b.length-1;i+=3){const id=capabilities?b[i]&127:b[i],s=p.services.find(s=>s.id===id),raw=(b[i+1]<<8)|b[i+2];rows.push(`<tr><td><code>0x${hex([id])}</code></td><td>${escape(s?.name||'未知功能')}</td><td><code>${hexWord(raw)}</code></td><td>${escape(capabilities?`${b[i]&128?'R/W':'R'} · ${s?.capabilityBasis||'原始能力值'}`:s?taiDisplayValue(s,raw):String(raw))}</td></tr>`);}
  return `<div class="table-scroll tuple-table"><table><thead><tr><th>ID</th><th>功能</th><th>原始值</th><th>${capabilities?'讀寫／能力依據':'解碼數值'}</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}
$('export-json').addEventListener('click',()=>download(`taiseia-capture-${stamp()}.json`,JSON.stringify({schema:'device-lab-capture-v2',discovery:{...discovery,candidate:discovery.candidate,source:detectSource},exportedAt:new Date().toISOString(),timeMeaning:'monotonicMs is browser performance.now; TX is writer.write completed. S21 ACK is a separate RX record. Offline source is simulated.',dropped:capture.dropped,serialOptions,profiles:Object.fromEntries(snapshots),records:capture.records},null,2),'application/json'));
$('export-csv').addEventListener('click',()=>download(`taiseia-capture-${stamp()}.csv`,capture.csv(),'text/csv;charset=utf-8'));
$('export-profile').addEventListener('click',()=>download(`taiseia-profile-${engine.profile.saId}.json`,JSON.stringify(engine.profile,null,2),'application/json'));
$('import-profile').addEventListener('change',async event=>{const file=event.target.files[0];if(!file)return;try{if(transport.connected)throw Error('請先中斷串口再匯入設定');if(file.size>512000)throw Error('設定檔大小超過 500KB');const raw=JSON.parse(await file.text()),p=air.has(raw.protocol)?air.get(raw.protocol).validate(raw):raw.protocol==='fujitsu'?validateFujitsuProfile(raw):raw.protocol==='x50a'?validateX50AProfile(raw):raw.protocol==='cn105'?validateCN105Profile(raw):raw.protocol==='s21'?validateS21Profile(raw):validateProfile(raw);const base=air.has(p.protocol)?air.get(p.protocol).base:p.protocol==='fujitsu'?FUJITSU_PROFILE:p.protocol==='x50a'?X50A_PROFILE:p.protocol==='cn105'?CN105_PROFILE:p.protocol==='s21'?S21_PROFILE:PROFILES.find(x=>x.saId===p.saId);p.name=base.name;p.confidence='使用者匯入設定 · 請依目標機型校對';engine=air.has(p.protocol)?new (air.get(p.protocol).Engine)(p):p.protocol==='fujitsu'?new FujitsuEngine(p):p.protocol==='x50a'?new X50AEngine(p):p.protocol==='cn105'?new CN105Engine(p):p.protocol==='s21'?new S21Engine(p):new DeviceEngine(p);engines.set(p.saId,engine);if(isTai())lastTaiId=p.saId;snapshot();autoBeforeFujitsu=false;$('protocol-mode').value='auto';resetDiscovery();renderDevice();syncSerialInputs();add({direction:'LOCAL',kind:'event',source:'設定',description:`已匯入 ${p.name} 設定`});notify('設備設定已匯入。',true);}catch(e){notify(e.message);}event.target.value='';});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&transport.connected)add({direction:'SYS',kind:'event',source:'串口',description:'頁面進入背景；瀏覽器可能延遲回覆計時'});});
window.addEventListener('beforeunload',event=>{if(transport.connected||mhi.active){event.preventDefault();event.returnValue='';}});
const translator=initTranslator({getCapture:()=>({schema:'device-lab-capture-v2',records:capture.records,profiles:Object.fromEntries(snapshots)}),openTab:()=>showTab('translator')});
$('translate-selected').addEventListener('click',()=>{const r=capture.records.find(r=>r.id===selectedId);if(!r||!r.bytes.length)return;if(r.kind!=='frame'){translator.loadBytes(r.bytes,{direction:r.direction,protocol:r.protocol,deviceId:snapshots.get(r.profileRevision)?.saId});return;}const request=capture.records.find(p=>p.id===r.requestId);translator.loadCapture({records:request?[request,r]:[r],profiles:Object.fromEntries(snapshots)});});
renderDevice();renderStats();syncSerialInputs();renderDiscovery();
if(!('serial' in navigator))notify('這個瀏覽器不支援 Web Serial。可執行離線測試；實體連線請使用桌面版 Chrome 或 Edge。');
// Browser tools intentionally cannot select, connect, write to, or alter a live port.
if(navigator.modelContext?.registerTool){try{navigator.modelContext.registerTool({name:'inspect_taiseia_lab',description:'Read current device configuration and recent packet records; no serial I/O.',inputSchema:{type:'object',properties:{}},annotations:{readOnlyHint:true},execute:async()=>({content:[{type:'text',text:JSON.stringify({device:engine.profile,connected:transport.connected,discovery:{...discovery,candidate:discovery.candidate,source:detectSource},serialOptions,counts:capture.counts,records:capture.records.slice(-20)})}]})});}catch{}}

$('cn105-apply').addEventListener('click',()=>{try{const p=structuredClone(engine.profile);p.replyDelay=Number($('cn105-delay').value);p.temperatureEncoding=$('cn105-temperature').value;engine.profile=validateCN105Profile(p);snapshot();notify('CN105 設定已套用。',true);}catch(e){notify(e.message);settingsFromProfile();}});

$('x50a-apply').addEventListener('click',()=>{try{const p=structuredClone(engine.profile);p.model=$('x50a-model').value;p.replyDelay=Number($('x50a-delay').value);p.outdoorReply=$('x50a-outdoor').value;engine.profile=validateX50AProfile(p);snapshot();settingsFromProfile();notify('X50A 設定已套用。',true);}catch(e){notify(e.message);settingsFromProfile();}});

for(const [key,driver] of air)$(key+'-apply').addEventListener('click',()=>{
  if(currentProtocol()!==key)return;
  try{
    const p=structuredClone(engine.profile),delay=$(key+'-delay').value.trim();
    if(!delay)throw Error('請輸入回覆延遲，預設為 0 ms。');
    p.replyDelay=Number(delay);
    if(key==='gree'){
      p.variant=$('gree-variant').value;
      p.tempCodec=$('gree-codec').value;
    }else{
      p.syncMode=$('midea-sync').value;
      p.capabilities=$('midea-capabilities').checked;
      p.energyMode=$('midea-energy').value;
    }
    engine=new driver.Engine(p);engines.set(key,engine);
    snapshot();renderDevice();
    add({direction:'LOCAL',kind:'event',source:'設定',description:driver.name+' 模擬設定已更新'});
    notify(driver.name+' 設定已套用。',true);
  }catch(e){notify(e.message);settingsFromProfile();}
});
$('fujitsu-apply').addEventListener('click',()=>{
  if(!isFujitsu())return;
  try{
    if(!$('fujitsu-delay').value.trim())throw Error('請輸入回覆延遲，預設為 0 ms。');
    const profile=structuredClone(engine.profile);
    profile.replyDelay=Number($('fujitsu-delay').value);
    for(const input of $('fujitsu-features').querySelectorAll('[data-fujitsu]')){
      profile.services.find(s=>String(s.id)===input.dataset.fujitsu).enabled=input.checked;
    }
    engine.profile=validateFujitsuProfile(profile);
    snapshot();renderDevice();
    notify('已套用富士通功能設定。若控制器已快取能力，請重新握手。',true);
  }catch(e){notify(e.message);settingsFromProfile();}
});

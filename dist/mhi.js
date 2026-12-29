import {SerialTransport} from './serial.js?v=1.6.0';

export const MHI_DEFAULT=Object.freeze({power:true,mode:2,fan:7,target:24,room:26,vertical:false,horizontal:false,length:'auto'});
const keys=['power','mode','fan','target','room','vertical','horizontal','length'];
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0').toUpperCase()).join('');
const spaced=b=>hex(b).match(/../g)?.join(' ')||'';
function bytes(s){
  if(!/^(?:[A-F0-9]{2})+$/.test(s))throw Error('C3 封包必須是完整的十六進位資料');
  return Uint8Array.from(s.match(/../g),x=>parseInt(x,16));
}
const sum=(b,n)=>b.slice(0,n).reduce((v,x)=>v+x,0);
function check(s){
  if(!['auto','20','33'].includes(s.length)||![0,1,2,3,4].includes(s.mode)||
     ![0,1,2,6,7].includes(s.fan)||s.length==='20'&&s.horizontal||
     ![s.power,s.vertical,s.horizontal].every(x=>typeof x==='boolean')||
     ![s.target,s.room].every(Number.isFinite)||
     !Number.isInteger(s.target*2)||s.target<16||s.target>30||
     !Number.isInteger(s.room*4)||s.room< -15||s.room>48)
    throw Error('MHI 模式、風速、溫度或擺風設定超出範圍');
  return s;
}
export function encodeMhiState(s){
  check(s);
  return hex([+s.power,s.mode,s.fan,s.target*2,s.room*4+61,+s.vertical,+s.horizontal,s.length==='auto'?0:Number(s.length)]);
}
export function decodeMhiState(raw){
  const b=bytes(raw);
  if(b.length!==8||b[0]>1||b[5]>1||b[6]>1)throw Error('C3 回報的狀態格式錯誤');
  return check({power:!!b[0],mode:b[1],fan:b[2],target:b[3]/2,room:(b[4]-61)/4,
    vertical:!!b[5],horizontal:!!b[6],length:b[7]?String(b[7]):'auto'});
}
function seal(b){
  const v=sum(b,18);
  b[18]=v>>8;b[19]=v&255;
  if(b.length===33)b[32]=sum(b,32)&255;
  return b;
}
export function mhiStatus(s,n){
  check(s);
  if(![20,33].includes(n))throw Error('MHI 封包僅支援 20 或 33 bytes');
  const b=new Uint8Array(n);
  b.set([108,128,4,+s.power|(s.mode<<2)|(s.vertical?192:128),
    (s.vertical?0:128)|s.fan,s.target*2,s.room*4+61]);
  if(n===33){b[21]=2;b[22]=+s.horizontal;}
  return seal(b);
}
function checksumOk(b){
  return [20,33].includes(b.length)&&sum(b,18)===256*b[18]+b[19]&&
    (b.length===20||(sum(b,32)&255)===b[32]);
}
export function mhiCommand(b){
  if(!checksumOk(b)||![169,170].includes(b[0])||b[1]!==0||b[2]!==7||
    b.length===33&&b[0]!==170)return null;
  const patch={};
  if(b[3]&2)patch.power=!!(b[3]&1);
  if(b[3]&32)patch.mode=(b[3]>>2)&7;
  if(b[4]&8)patch.fan=b[4]&7;
  if(b[5]&128)patch.target=(b[5]&127)/2;
  if(b[3]&128)patch.vertical=!!(b[3]&64);
  if(b.length===33&&(b[22]&2))patch.horizontal=!!(b[22]&1);
  try{check({...MHI_DEFAULT,...patch});}catch{return null;}
  return patch;
}
function describe(patch){
  const parts=[];
  if('power' in patch)parts.push(patch.power?'開機':'關機');
  if('mode' in patch)parts.push(['自動','除濕','冷氣','送風','暖氣'][patch.mode]);
  if('target' in patch)parts.push(patch.target+' °C');
  if('fan' in patch)parts.push(['低速','中速','高速',null,null,null,'強力','自動風速'][patch.fan]);
  if('vertical' in patch)parts.push('上下擺風'+(patch.vertical?'開':'關'));
  if('horizontal' in patch)parts.push('左右擺風'+(patch.horizontal?'開':'關'));
  return parts.join('、');
}
// The bridge reports the state AFTER applying the MISO command. Verify it
// against the actual MOSI status instead of assuming every USB line is live.
export function parseMhiFrame(line){
  const match=/^MHI1 F ([1-9]\d{0,9}) ([A-F0-9]{16}) ([A-F0-9]{40}|[A-F0-9]{66}) ([A-F0-9]{40}|[A-F0-9]{66})$/.exec(line);
  if(!match)throw Error('無法解析 C3 資料');
  const [,seq,raw,sent,got]=match,state=decodeMhiState(raw),tx=bytes(sent),rx=bytes(got);
  if(tx.length!==rx.length||state.length!=='auto'&&Number(state.length)!==tx.length||
    !checksumOk(tx)||tx[0]!==108||tx[1]!==128||tx[2]!==4)throw Error('MHI 室內機狀態或校驗碼不符');
  const prior={...state,power:!!(tx[3]&1),mode:(tx[3]>>2)&7,fan:tx[4]&7,target:tx[5]/2,
    room:(tx[6]-61)/4,vertical:!!(tx[3]&64),horizontal:tx.length===33?!!(tx[22]&1):state.horizontal};
  const patch=mhiCommand(rx);
  if(hex(mhiStatus(prior,tx.length))!==sent||encodeMhiState({...prior,...patch})!==raw)
    throw Error('C3 狀態與 SPI 資料不一致');
  return {seq:Number(seq),state,tx,rx,patch};
}

const blank=()=>({bytes:0,tx:'',rx:'',valid:0,total:0,handshake:false});
export class MhiLink {
  constructor({onUpdate=()=>{},onLog=()=>{},transportFactory=opts=>new SerialTransport(opts),
    timeout=2200,now=()=>performance.now()}={}){
    this.info={phase:'idle',state:{...MHI_DEFAULT},firmware:'',error:'',...blank()};
    Object.assign(this,{onUpdate,onLog,timeout,now,transportFactory});
    this.serial=null;this.pending=null;this.timer=null;
  }
  get snapshot(){return {...this.info,state:{...this.info.state}};}
  update(patch){Object.assign(this.info,patch);this.onUpdate(this.snapshot);}
  log(message,kind='info'){this.onLog({message,kind});}
  require(...phases){
    if(!phases.includes(this.info.phase)||this.pending)throw Error('請等待前一個動作完成');
  }
  finish(error,data){
    const p=this.pending;
    if(!p)return;
    this.pending=null;clearTimeout(p.timer);
    if(error)p.reject(error);else p.resolve(data);
  }
  request(command,ack,action=()=>{}){
    if(!this.serial?.connected||this.pending)return Promise.reject(Error('橋接器尚未就緒'));
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>this.finish(Error('等待 C3 回覆逾時，請確認選到已燒錄橋接韌體的 USB 埠')),this.timeout);
      const p=this.pending={resolve,reject,ack,action,timer};
      this.serial.send(new TextEncoder().encode(command+'\n')).then(ok=>{
        if(!ok&&this.pending===p)this.finish(Error('USB 寫入中斷'));
      }).catch(e=>{if(this.pending===p)this.finish(e);});
    });
  }
  async fault(error){
    if(!this.serial)return;
    const message=error?.message||'橋接器已離線';
    this.log(message,'error');
    await this.close(message);
  }
  async close(error=''){
    clearInterval(this.timer);this.timer=null;
    const old=this.serial;this.serial=null;
    this.finish(Error('已中斷連線'));
    try{await old?.disconnect();}catch(e){error||=e.message;}
    if(!this.serial)this.update({phase:'idle',firmware:'',error,...blank()});
  }
  async connect(){
    this.require('idle');
    this.buf='';this.discard=false;
    const port=this.transportFactory({
      onData:b=>{if(this.serial===port)this.ingest(b);},
      onError:e=>{if(this.serial===port)void this.fault(e);},
      onState:up=>{if(!up&&this.serial===port)void this.fault(Error('C3 USB 已中斷'));}
    });
    this.serial=port;
    this.update({phase:'connecting',error:'',...blank()});
    try{
      if(!await port.connect({baudRate:115200,dataBits:8,parity:'none',stopBits:1,flowControl:'none',bufferSize:4096})||
        this.serial!==port)throw Error('已取消 C3 連線');
      await this.request('MHI1 HELLO',/^MHI1 ID C3 (1\.\d+\.\d+)$/,match=>{
        this.lastPong=this.now();
        this.update({phase:'ready',firmware:'v'+match[1]});
        this.log('C3 橋接韌體 v'+match[1]+' 已驗證，等待開始模擬。');
      });
      if(this.serial===port)this.timer=setInterval(()=>this.heartbeat(),650);
    }catch(e){
      if(this.serial===port)await this.close(e.name==='NotFoundError'?'':e.message);
      throw e;
    }
  }
  heartbeat(){
    const port=this.serial;
    if(!port||!['ready','running'].includes(this.info.phase))return;
    const now=this.now();
    if(this.info.phase==='running'&&now-this.lastFrame>600&&this.info.valid)
      this.update({valid:0,handshake:false});
    if(now-this.lastPong>2600||this.info.phase==='running'&&now-this.lastFrame>1800){
      void this.fault(Error('C3 資料逾時，請重新連線後再啟動。'));return;
    }
    if(!this.pinging){
      this.pinging=true;
      port.send(new TextEncoder().encode('MHI1 PING\n')).catch(e=>{if(this.serial===port)void this.fault(e);})
        .finally(()=>{this.pinging=false;});
    }
  }
  ingest(data){
    for(const c of data){
      if(!this.serial)return;
      if(c===10){
        const line=this.buf,drop=this.discard;
        this.buf='';this.discard=false;
        if(!drop&&line.startsWith('MHI1 '))this.line(line);
      }else if(c!==13){
        if(c<32||c>126||this.buf.length>=200)this.discard=true;
        else if(!this.discard)this.buf+=String.fromCharCode(c);
      }
    }
  }
  line(line){
    const p=this.pending;
    const match=p?.ack.exec(line);
    if(match){
      try{p.action(match);this.finish(null,match);}catch(e){this.finish(e);}
      return;
    }
    if(this.info.phase==='connecting')return;
    if(line==='MHI1 PONG RUN'||line==='MHI1 PONG IDLE'){
      this.lastPong=this.now();
      if(!p&&(line.endsWith('RUN')!==(this.info.phase==='running')))
        void this.fault(Error('C3 運作狀態已改變，請重新連線。'));
    }else if(line.startsWith('MHI1 ERR ')){
      void this.fault(Error(line.endsWith('TIMEOUT')?'C3 等待網頁逾時，已停止 SPI。':'橋接器回報錯誤 · '+line.slice(9)));
    }else if(line.startsWith('MHI1 F ')&&this.info.phase==='running'){
      try{this.frame(parseMhiFrame(line));}catch(e){
        this.update({valid:0,handshake:false,error:e.message});
      }
    }
  }
  frame({seq,state,tx,rx,patch}){
    const {total,valid,handshake,bytes:n}=this.info;
    if(seq<=total)return;
    const now=this.now();
    const continuous=seq===total+1&&n===tx.length&&now-this.lastFrame<600;
    this.lastFrame=now;
    const negotiating=tx.length===20&&rx[0]===170;
    const streak=patch&&!negotiating?(continuous?valid:0)+1:0;
    const confirmed=streak>=3;
    if(negotiating&&patch&&!this.negotiating)this.log('控制器要求 33 bytes 長封包。');
    this.negotiating=negotiating&&!!patch;
    if(n!==tx.length)this.log('SPI 狀態封包 · '+tx.length+' bytes');
    if(confirmed!==handshake)this.log(confirmed?'已連續收到 3 組符合長度及校驗的 C6 回覆。':'回覆中斷，重新確認 C6 握手。',confirmed?'info':'error');
    const desc=patch&&describe(patch);
    if(desc&&(!continuous||desc!==this.lastCommand))this.log('收到控制器命令 · '+desc,'command');
    this.lastCommand=desc;
    this.update({state,total:seq,bytes:tx.length,valid:streak,handshake:confirmed,
      tx:spaced(tx),rx:spaced(rx),error:''});
  }
  async checked(command,ack,action){
    try{await this.request(command,ack,action);}
    catch(e){if(this.serial)await this.fault(e);throw e;}
  }
  async start(){
    this.require('ready');
    await this.checked('MHI1 GO '+encodeMhiState(this.info.state),/^MHI1 OK GO$/,()=>{
      this.lastFrame=this.now();this.negotiating=false;this.lastCommand=null;
      this.update({phase:'running',error:'',...blank()});
      this.log('已啟動模擬，等待控制器回覆。');
    });
  }
  async stop(){
    this.require('running');
    await this.checked('MHI1 STOP',/^MHI1 OK STOP$/,()=>{
      this.update({phase:'ready',error:'',...blank()});
      this.log('已停止 SPI 輸出。');
    });
  }
  async disconnect(){
    try{if(this.info.phase==='running'&&!this.pending)await this.stop();}
    finally{await this.close();}
  }
  async set(patch){
    this.require('idle','demo','ready','running');
    if(!patch||Object.keys(patch).some(k=>!keys.includes(k)))throw Error('無效的 MHI 設定欄位');
    if(patch.length==='20')patch={...patch,horizontal:false};
    const state=check({...this.info.state,...patch});
    if(this.info.phase==='demo'){this.demoFrame(state);return;}
    if(this.info.phase!=='running'){this.update({state,error:''});return;}
    const mask=keys.reduce((bits,k,i)=>Object.hasOwn(patch,k)?bits|(1<<i):bits,0);
    if(!mask)return;
    await this.checked('MHI1 SET '+hex([mask])+encodeMhiState(state),/^MHI1 OK SET$/,()=>{
      const delta=state.length===this.info.state.length?{}: {valid:0,handshake:false,bytes:0,tx:'',rx:''};
      this.update({state:{...this.info.state,...patch},error:'',...delta});
      this.log('已更新模擬室內機設定。');
    });
  }
  demoFrame(state){
    const n=state.length==='20'?20:33;
    const reply=new Uint8Array(n);
    reply.set([n===33?170:169,0,7,0,0,0,255,0,0,128,0,0,255,255,255,255,15,4]);
    if(n===33)reply.fill(255,28,32);
    this.update({phase:'demo',state,bytes:n,total:this.info.total+1,valid:0,handshake:false,
      tx:spaced(mhiStatus(state,n)),rx:spaced(seal(reply)),error:''});
  }
  demo(){
    this.require('idle');
    this.log('離線示範 · 產生室內機狀態和控制器待機回覆，不計入實體握手。');
    this.demoFrame(this.info.state);
  }
}

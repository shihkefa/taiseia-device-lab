import {checkFrame} from './protocol.js?v=1.5.0';
import {checkS21,commandS21,ACK,NAK} from './s21.js?v=1.5.0';
import {checkCN105,isCN105Request} from './cn105.js?v=1.5.0';
import {checkX50A,isX50ARequest} from './x50a.js?v=1.5.0';
import {checkFujitsu,isFujitsuRequest,isFujitsuResponse} from './fujitsu.js?v=1.5.0';
import {checkGree,isGreeRequest,isGreeResponse} from './gree.js?v=1.5.0';
import {checkMidea,isMideaRequest,isMideaResponse,matchesMideaResponse} from './midea.js?v=1.5.0';
export const SERIAL_PRESETS={taiseia:{baudRate:9600,dataBits:8,parity:'none',stopBits:1},s21:{baudRate:2400,dataBits:8,parity:'even',stopBits:2},cn105:{baudRate:2400,dataBits:8,parity:'even',stopBits:1},x50a:{baudRate:9600,dataBits:8,parity:'even',stopBits:1},'x50a-e2':{baudRate:9600,dataBits:8,parity:'even',stopBits:2}};
// Web Serial has no line-inversion flag. The upstream controller's inverted
// UART needs matching hardware. Its decoded bytes share TaiSEIA's 8N1 slot.
SERIAL_PRESETS.fujitsu=SERIAL_PRESETS.taiseia;
SERIAL_PRESETS.midea=SERIAL_PRESETS.taiseia;
SERIAL_PRESETS.gree={baudRate:4800,dataBits:8,parity:'even',stopBits:1};
// A simulator-side evidence window, not a claim about equipment timeouts.
const CANDIDATE_MS=10000;
const candidates={
  gree:{label:'格力',check:checkGree,request:isGreeRequest,response:isGreeResponse,
    main:b=>b[3]===1,matches:(req,res)=>isGreeResponse(res)&&res[3]===0x31},
  midea:{label:'美的',check:checkMidea,request:isMideaRequest,response:isMideaResponse,
    main:b=>b[10]===0x40||b[10]===0x41&&(b[11]===0x81||b[11]===0x21&&b[12]===0&&b[13]===255),
    matches:matchesMideaResponse}
};
const legacyRequests={taiseia:isTaiRequest,s21:isS21Request,cn105:isCN105Request,
  x50a:isX50ARequest,fujitsu:isFujitsuRequest};
// Return null while the length is unavailable and -1 for impossible headers.
// Gree LEN counts CMD, payload and SUM. Midea LEN excludes SOF.
function candidateLength(b,i){
  const left=b.length-i;
  if(b[i]===0x7e){
    if(left>1&&b[i+1]!==0x7e)return -1;
    if(left<3)return null;
    return [3,5,14,16,26,44,47,49].includes(b[i+2])?b[i+2]+3:-1;
  }
  if(left<2)return null;
  if(b[i+1]<12||left>=3&&b[i+2]!==0xac||
     left>=4&&b[i+3]!==0&&b[i+3]!==((b[i+1]^0xac)&255))return -1;
  return b[i+1]+1;
}
const candidateProtocol=b=>b===0x7e?'gree':b===0xaa?'midea':null;
function completeCandidate(b,i,protocol='auto'){
  const p=candidateProtocol(b[i]);
  if(!p||protocol!=='auto'&&protocol!==p)return false;
  const n=candidateLength(b,i);
  return n>0&&i+n<=b.length&&candidates[p].request(b.slice(i,i+n));
}
// Preserve a possible header split across successive USB reads. Only used
// after the outer frame is already known to be invalid.
function candidateStart(b,i){
  return !!candidateProtocol(b[i])&&candidateLength(b,i)!==-1;
}
function legacyTail(b,i){
  // Keep only plausible partial prefixes, never arbitrary 02/03 controls
  // buried in a bad packet's binary payload.
  const n=b.length-i;
  switch(b[i]){
    case 0: return n<11&&[0,0,0,0,4,0,0,0,0,255,251].slice(0,n).every((v,j)=>b[i+j]===v);
    case 2: return n===1||[68,70,77,82,86].includes(b[i+1]);
    case 6: return n<6||b[i+1]>=128&&b[i+3]===1&&b[i+2]>n;
    case 0xfc: return (n<3||b[i+2]===1)&&(n<4||b[i+3]===0x30);
    default:return false;
  }
}
const SA_IDS=[1,3,4,8,14,15];
export function isTaiRequest(b){return b.length===6&&checkFrame(b)&&(b[1]===0?b[2]<=8&&b[2]!==3&&b[3]===255&&b[4]===255:SA_IDS.includes(b[1])&&(b[2]&127)!==127&&((b[2]&128)!==0||(b[3]===255&&b[4]===255)));}
export function isS21Request(b){return checkS21(b)&&(/^[FDR][A-Za-z0-9]$/.test(commandS21(b))||['M','V','VS000M'].includes(commandS21(b)));}

// 02 is also S21 STX and FC is also the start of CN105. A Fujitsu frame
// always has three zero bytes before the payload length. Never search its
// binary registers for S21 ETX or a fresh STX while receiving the frame.
function fujitsuPrefix(b,i=0){
  return [0,1,2,3,0xfc,0xfe].includes(b[i]) &&
    (b.length<=i+1||b[i+1]===0) && (b.length<=i+2||b[i+2]===0) && (b.length<=i+3||b[i+3]===0);
}
function completeFujitsuRequest(b,i){
  if(b[i]>3||i+5>b.length||!fujitsuPrefix(b,i))return false;
  const end=i+7+b[i+4];
  return end<=b.length&&b[i+4]<=121&&isFujitsuRequest(b.slice(i,end));
}
function nextInit(b,protocol){
  return b.findIndex((v,i)=>i>0&&(
    (protocol==='auto'||protocol==='fujitsu')&&v===0&&completeFujitsuRequest(b,i)||
    completeCandidate(b,i,protocol)));
}
function fujitsuLengthPossible(cmd,size){
  if(size>121||size<1)return false;
  if(cmd===3)return (size%2===0&&size<=60)||size%4===1;
  if(cmd===2)return size===1||size%4===0;
  return size===1||(cmd<2&&size===4);
}
function nextRequest(b){
  return b.findIndex((v,i)=>i>0&&(completeCandidate(b,i)||completeFujitsuRequest(b,i)||
    v===0xfc&&i+5<=b.length&&isCN105Request(b.slice(i,i+6+b[i+4]))||
    v===6&&(isTaiRequest(b.slice(i,i+6))||i+3<=b.length&&isX50ARequest(b.slice(i,i+b[i+2])))||
    v===2&&b[i+1]!==0&&isS21Request(b.slice(i,b.indexOf(3,i+3)+1))));
}
// Unknown 06 is held as a possible TaiSEIA length. It is only treated as an ACK
// after S21 has been selected or recognized from a complete valid command.
export class DiscoveryParser {
  constructor({protocol='auto',staleMs=300,maxBuffer=4096}={}){this.staleMs=staleMs;this.maxBuffer=maxBuffer;this.last=0;this.reset(protocol);}
  clear(){this.buffer=[];}
  reset(protocol='auto'){this.clear();this.protocol=protocol;this.candidateUntil=null;}
  confirm(protocol){if(this.protocol===protocol)this.candidateUntil=null;}
  push(bytes,now=performance.now()){
    const events=this.expire(now);this.buffer.push(...bytes);this.last=now;
    if(this.buffer.length>this.maxBuffer)return [...events,{type:'error',bytes:this.buffer.splice(0),reason:'接收緩衝超出上限'}];
    return [...events,...this.drain(false)];
  }
  expire(now=performance.now()){
    if(this.candidateUntil!==null&&now>=this.candidateUntil)this.reset();
    return this.buffer.length&&now-this.last>=this.staleMs?this.drain(true):[];
  }
  drain(stale){
    const events=[];
    while(this.buffer.length){
      const first=this.buffer[0],allowS21=['auto','s21'].includes(this.protocol),allowTai=['auto','taiseia'].includes(this.protocol);
      const family=candidateProtocol(first);
      if(family&&(this.protocol==='auto'||this.protocol===family)){
        const def=candidates[family],length=candidateLength(this.buffer,0);
        if(length===null||this.buffer.length<length){
          const next=stale&&this.protocol==='auto'?nextRequest(this.buffer):nextInit(this.buffer,this.protocol);
          if(!stale&&next<0)break;
          events.push({type:'error',protocol:family,bytes:this.buffer.splice(0,next>0?next:1),reason:def.label+'殘包或長度不符，重新同步'});continue;
        }
        if(length<0){
          events.push({type:'error',protocol:family,bytes:this.buffer.splice(0,1),reason:def.label+'標頭或長度不符，重新同步'});continue;
        }
        const bytes=Uint8Array.from(this.buffer.slice(0,length));
        if(!def.check(bytes)){
          // Preserve a later frame split across USB chunks. Never use a
          // failed checksum as permission to change appliance state.
          let next=this.protocol==='auto'?nextRequest(this.buffer):-1;
          if(next<0)next=this.buffer.findIndex((v,i)=>i>0&&candidateStart(this.buffer,i));
          if(next<0&&this.protocol==='auto')next=this.buffer.findIndex((v,i)=>i>0&&legacyTail(this.buffer,i));
          const count=next>0?Math.min(next,length):length;
          events.push({type:'error',protocol:family,bytes:this.buffer.splice(0,count),reason:def.label+'校驗失敗，靜默丟棄並重新同步'});continue;
        }
        // SUM8 can happen to match a partial Gree frame concatenated with
        // a complete request. Give the complete, supported request priority
        // only when the outer packet is neither a request nor a report.
        if(!def.request(bytes)&&!def.response(bytes)){
          const next=nextInit(this.buffer,this.protocol);
          if(next>0&&next<length){events.push({type:'error',protocol:family,bytes:this.buffer.splice(0,next),reason:def.label+'命令不符，保留完整有效命令'});continue;}
        }
        this.buffer.splice(0,length);
        if(this.protocol==='auto'&&def.request(bytes)){
          this.protocol=family;this.candidateUntil=this.last+CANDIDATE_MS;
        }
        events.push({type:'frame',protocol:family,bytes});continue;
      }
      if(['auto','fujitsu'].includes(this.protocol)&&fujitsuPrefix(this.buffer)){
        const length=this.buffer.length>=5?this.buffer[4]+7:null;
        if(length!==null&&!fujitsuLengthPossible(first,length-7)){
          events.push({type:'error',protocol:'fujitsu',bytes:this.buffer.splice(0,1),reason:'富士通資料長度不符；重新同步'});continue;
        }
        if(length===null||this.buffer.length<length){
          // A damaged length must not delay a valid initialization until
          // staleMs (300 ms), beyond the controller's 200 ms response window.
          // An incomplete response can contain arbitrary data, even a
          // checksum-valid frame from another family. Only a verified Init1
          // or a supported Gree/Midea command can pre-empt this timeout.
          const next=nextInit(this.buffer,this.protocol);
          if(!stale&&next<0)break;
          events.push({type:'error',protocol:'fujitsu',bytes:this.buffer.splice(0,next>0?next:1),reason:'富士通殘包或長度不符；重新同步'});continue;
        }
        const bytes=Uint8Array.from(this.buffer.slice(0,length));
        if(!checkFujitsu(bytes)){
          events.push({type:'error',protocol:'fujitsu',bytes:this.buffer.splice(0,1),reason:'富士通 checksum 不符；重新同步'});continue;
        }
        this.buffer.splice(0,length);
        if(this.protocol==='auto'&&isFujitsuRequest(bytes))this.protocol='fujitsu';
        events.push({type:'frame',protocol:'fujitsu',bytes});continue;
      }
      // A truncated CN105/X50A header can claim more bytes than both the
      // prefix and the next request. Never pre-empt a complete outer packet.
      if(this.protocol==='auto'&&((first===0xfc&&this.buffer[4]+6>this.buffer.length)||
          (first===6&&this.buffer[1]>=0x80&&this.buffer[2]>this.buffer.length))){
        const next=nextInit(this.buffer,this.protocol);
        if(next>0){events.push({type:'error',protocol:'auto',bytes:this.buffer.splice(0,next),reason:'未完成的前綴；保留後續有效命令'});continue;}
      }
      // X50A also starts with 06, but byte 2 is its length. Its command byte
      // occupies a different namespace from a TaiSEIA SA and S21's bare ACK.
      if(['auto','x50a'].includes(this.protocol)&&first===6&&(this.protocol==='x50a'||this.buffer.length>=2&&this.buffer[1]>=0x80)){
        const length=this.buffer.length>=3?this.buffer[2]:null;
        if(length!==null&&length<6||this.buffer.length>=4&&this.buffer[3]!==1){events.push({type:'error',protocol:'x50a',bytes:this.buffer.splice(0,1),reason:'X50A 標頭／長度不符；重新同步'});continue;}
        if(length===null||this.buffer.length<length){if(!stale)break;events.push({type:'error',protocol:'x50a',bytes:this.buffer.splice(0,1),reason:'X50A 殘包逾時；重新同步'});continue;}
        const bytes=Uint8Array.from(this.buffer.slice(0,length));
        if(!checkX50A(bytes)){events.push({type:'error',protocol:'x50a',bytes:this.buffer.splice(0,1),reason:'X50A checksum 不符；重新同步'});continue;}
        this.buffer.splice(0,length);if(this.protocol==='auto'&&isX50ARequest(bytes))this.protocol='x50a';events.push({type:'frame',protocol:'x50a',bytes});continue;
      }
      if(['auto','cn105'].includes(this.protocol)&&first===0xfc){
        const length=this.buffer.length>=5?this.buffer[4]+6:null;
        if(this.buffer.length>=4&&(this.buffer[2]!==1||this.buffer[3]!==0x30)||length>70){events.push({type:'error',protocol:'cn105',bytes:this.buffer.splice(0,1),reason:'CN105 標頭／長度不符；重新同步'});continue;}
        if(length===null||this.buffer.length<length){if(!stale)break;events.push({type:'error',protocol:'cn105',bytes:this.buffer.splice(0,1),reason:'CN105 殘包逾時；重新同步'});continue;}
        const bytes=Uint8Array.from(this.buffer.slice(0,length));
        if(!checkCN105(bytes)){
          // Keep partial Fujitsu headers too when a bad CN105 length
          // overlaps a new start that arrived in a separate USB chunk.
          const next=this.buffer.findIndex((b,i)=>i>0&&(
            b===0xfc&&this.buffer[i+2]===1&&this.buffer[i+3]===0x30||
            this.protocol==='auto'&&(fujitsuPrefix(this.buffer,i)||candidateProtocol(b))));
          events.push({type:'error',protocol:'cn105',bytes:this.buffer.splice(0,next>0?next:length),reason:'CN105 checksum 不符；靜默丟棄並重新同步'});continue;
        }
        this.buffer.splice(0,length);if(this.protocol==='auto'&&isCN105Request(bytes))this.protocol='cn105';
        events.push({type:'frame',protocol:'cn105',bytes});continue;
      }
      if(this.protocol==='s21'&&[ACK,NAK].includes(first)){events.push({type:'control',protocol:'s21',bytes:Uint8Array.from(this.buffer.splice(0,1))});continue;}
      if(allowS21&&first===2){
        if(this.protocol==='auto'&&this.buffer.length>1&&(fujitsuPrefix(this.buffer,1)||candidateProtocol(this.buffer[1]))){
          events.push({type:'error',protocol:'auto',bytes:this.buffer.splice(0,1),reason:'無效 S21 命令；保留後續封包'});continue;
        }
        const end=this.buffer.indexOf(3,3);
        // A stray S21 STX must not eat a complete request from another family.
        // Test the current full frame first, so binary payload is not resliced.
        if(this.protocol==='auto'&&(end<0||!checkS21(this.buffer.slice(0,end+1)))){
          const next=nextRequest(this.buffer);
          if(next>0){events.push({type:'error',protocol:'auto',bytes:this.buffer.splice(0,next),reason:'前導 STX 與後續協議不符；保留完整有效控制器命令'});continue;}
          // ETX (03) appears in Midea and Gree data. If an invalid S21
          // prefix ends there, keep the new header and its partial payload.
          const stop=this.buffer.findIndex((v,i)=>i>0&&(v===2||i===end));
          if(stop>0){
            const start=this.buffer.findIndex((v,i)=>i>0&&i<stop&&candidateStart(this.buffer,i));
            if(start>0){events.push({type:'error',protocol:'s21',bytes:this.buffer.splice(0,start),reason:'S21 校驗失敗，保留後續標頭'});continue;}
          }
        }
        const restart=this.buffer.indexOf(2,1);
        if(restart>0&&(end<0||restart<end)){events.push({type:'error',protocol:'s21',bytes:this.buffer.splice(0,restart),reason:'S21 新 STX；捨棄未完成前綴'});continue;}
        if(end<0){if(!stale&&this.buffer.length<=131)break;events.push({type:'error',protocol:'s21',bytes:this.buffer.splice(0,1),reason:'S21 殘包逾時／超長'});continue;}
        // A fragmented Fujitsu read starts with 03. Keep this byte if it
        // merely terminated a corrupt S21 prefix.
        if(this.protocol==='auto'&&!checkS21(this.buffer.slice(0,end+1))&&fujitsuPrefix(this.buffer,end)){
          events.push({type:'error',protocol:'s21',bytes:this.buffer.splice(0,end),reason:'S21 checksum 不符；保留可能的富士通前綴'});continue;
        }
        const bytes=Uint8Array.from(this.buffer.splice(0,end+1));
        if(!checkS21(bytes)){events.push({type:'error',protocol:'s21',bytes,reason:'S21 checksum 不符；靜默丟棄'});continue;}
        if(this.protocol==='auto'&&isS21Request(bytes))this.protocol='s21';
        events.push({type:'frame',protocol:'s21',bytes});continue;
      }
      if(allowTai&&first===6){
        if(this.buffer.length<6){if(!stale)break;events.push({type:'error',protocol:this.protocol,bytes:this.buffer.splice(0,1),reason:'未完成的 TaiSEIA 請求／未辨識 ACK'});continue;}
        const bytes=Uint8Array.from(this.buffer.slice(0,6));
        // Bare ACK + Fujitsu 02 with a four-byte write has a coincidentally
        // valid TaiSEIA XOR (06 02 00 00 00 04). Do not consume its header.
        if(this.protocol==='auto'&&!isTaiRequest(bytes)&&fujitsuPrefix(this.buffer,1)&&fujitsuLengthPossible(bytes[1],bytes[5])){
          if(!stale&&this.buffer.length<8+bytes[5])break;
          if(completeFujitsuRequest(this.buffer,1)){events.push({type:'error',protocol:'auto',bytes:this.buffer.splice(0,1),reason:'前導 06；保留完整富士通控制器命令'});continue;}
        }
        if(this.protocol==='auto'&&!isTaiRequest(bytes)&&isTaiRequest(this.buffer.slice(1,7))){events.push({type:'error',protocol:'taiseia',bytes:this.buffer.splice(0,1),reason:'前導 06 形成非請求框架；重新對齊有效控制器命令'});continue;}
        if(checkFrame(bytes)){this.buffer.splice(0,6);if(this.protocol==='auto'&&isTaiRequest(bytes))this.protocol='taiseia';events.push({type:'frame',protocol:'taiseia',bytes});continue;}
        events.push({type:'error',protocol:'taiseia',bytes:this.buffer.splice(0,1),reason:'TaiSEIA XOR 不符；重新同步'});continue;
      }
      events.push({type:'error',protocol:this.protocol,bytes:this.buffer.splice(0,1),reason:'未辨識位元組／目前協議不符'});
    }
    return events;
  }
}
// Evidence is separate from the simulated profile we choose to advertise.
// No serial open, bare ACK or TX completion alone can establish a handshake.
export class DiscoverySession {
  #cn105Followups=new WeakSet();
  #x50aFollowups=new WeakSet();
  #fujitsuStep=null;
  #probe=null;
  #selection=null;
  #parser;
  constructor(options={}){this.#parser=options.parser;this.reset(options);}
  get candidate(){return this.#probe!==null;}
  reset({protocol='auto',deviceId=1,autoDevice=true}={}){
    this.#probe=null;
    this.#selection={protocol,deviceId,autoDevice};
    this.configuredProtocol=protocol;this.protocol=null;this.deviceId=deviceId;this.autoDevice=autoDevice;
    this.deviceBasis='selected';this.declared=false;this.identitySent=false;this.pending=null;
    this.stage='waiting';this.evidence='等待有效控制器命令';this.lastRx=null;this.confirmedAt=null;
    this.#cn105Followups=new WeakSet();
    this.#x50aFollowups=new WeakSet();
    this.#fujitsuStep=null;
  }
  #expireProbe(now){
    if(!this.#probe||now<this.#probe.expires)return false;
    const family=this.protocol;
    this.reset(this.#selection);
    if(this.#parser?.protocol===family&&this.#parser.candidateUntil!==null&&this.#parser.candidateUntil<=now)this.#parser.reset(this.configuredProtocol);
    this.evidence=candidates[family].label+'候選逾時，等待新的有效命令';
    return true;
  }
  observe(protocol,bytes,now=performance.now()){
    this.#expireProbe(now);
    const def=Object.hasOwn(candidates,protocol)?candidates[protocol]:null;
    const valid=def?def.request(bytes):Object.hasOwn(legacyRequests,protocol)&&legacyRequests[protocol](bytes);
    if(!valid)return {accepted:false,reason:'不是可辨識的控制器命令'};
    if(this.configuredProtocol!=='auto'&&protocol!==this.configuredProtocol||this.protocol&&protocol!==this.protocol)return {accepted:false,reason:'協議與已鎖定連線不符'};
    this.protocol=protocol;
    let changed=false;
    if(def){
      changed=this.deviceId!==protocol;this.deviceId=protocol;this.deviceBasis=protocol+'-family';
      if(this.confirmedAt===null){
        // Count successful request/response pairs, not raw frames or writes
        // enqueued but cancelled by disconnection or UART reconfiguration.
        if(!this.#probe){
          const expires=this.#parser?.protocol===protocol?this.#parser.candidateUntil:null;
          this.#probe={expires:expires??now+CANDIDATE_MS,requests:new WeakSet(),sent:0};
          this.stage='detected';
          this.evidence=def.label+'候選，等待兩組有效主命令與狀態回覆';
        }
        if(def.main(bytes))this.#probe.requests.add(bytes);
      }
    }else if(protocol==='fujitsu'){
      changed=this.deviceId!=='fujitsu';this.deviceId='fujitsu';this.deviceBasis='fujitsu-family';
      // The second request is evidence only if the first ACK was already
      // written, not just scheduled. A new 00 starts a fresh exchange.
      const follows=bytes[0]===1&&this.identitySent&&now-this.identitySent.at<=10000;
      this.#fujitsuStep={request:bytes,follows};
      this.identitySent=false;
      if(bytes[0]===0){this.confirmedAt=null;this.stage='detected';this.evidence='收到富士通 00 初始化，等待第一段回覆';}
      else if(follows){this.evidence='已收到富士通 01 連線命令，等待第二段回覆';}
      else if(this.confirmedAt===null){this.stage='detected';this.evidence='富士通命令已辨識，尚未觀察到完整 00 → 01 初始化';}
    }else if(protocol==='x50a'){
      changed=this.deviceId!=='x50a';this.deviceId='x50a';this.deviceBasis='x50a-family';
      if(bytes[1]===0xaa){this.#x50aFollowups=new WeakSet();this.identitySent=false;this.confirmedAt=null;this.stage='detected';this.evidence='收到 X50A AA 初始化，等待就緒回覆';}
      else if(this.identitySent&&now-this.identitySent.at<=10000)this.#x50aFollowups.add(bytes);
    }else if(protocol==='cn105'){
      changed=this.deviceId!=='cn105';this.deviceId='cn105';this.deviceBasis='cn105-family';
      if([0x5a,0x5b].includes(bytes[1])){this.#cn105Followups=new WeakSet();this.identitySent=false;this.confirmedAt=null;this.stage='detected';this.evidence='收到 CN105 連線請求；尚未送出回覆';}
      else if(this.identitySent&&now-this.identitySent.at<=10000){this.#cn105Followups.add(bytes);if(this.confirmedAt===null)this.evidence='已收到 CN105 後續 GET／SET，等待支援的命令成功回覆';}
    }else if(protocol==='s21'){
      changed=this.deviceId!=='s21';this.deviceId='s21';this.deviceBasis='s21-family';
      if(this.pending){this.pending=null;this.stage='no-ack';this.evidence='控制器未回 ACK 即開始下一查詢；持續回覆，尚無 ACK 確認';}
    }else if(bytes[1]!==0){
      if(this.declared&&bytes[1]!==this.deviceId)return {accepted:false,reason:'控制器目標 SA 與本輪已宣告的設備不符；請重新偵測'};
      if(!this.declared&&this.autoDevice){changed=this.deviceId!==bytes[1];this.deviceId=bytes[1];}
      if(bytes[1]!==this.deviceId)return {accepted:false,reason:'控制器目標 SA 與手動選定設備不符'};
      this.deviceBasis='target-sa';this.declared=true;
      if(this.identitySent&&now-this.identitySent.at<=10000){this.stage='established';this.evidence='已回覆設備識別，控制器接著定址此 SA；TaiSEIA 無獨立回覆 ACK';this.confirmedAt=now;}
    }
    this.lastRx=now;
    if(this.stage==='waiting'){this.stage='detected';this.evidence='已收到校驗正確的控制器命令';}
    return {accepted:true,changed,deviceId:this.deviceId};
  }
  sent(protocol,request,response,now=performance.now()){
    if(Object.hasOwn(candidates,protocol)){
      if(this.#expireProbe(now)||!this.#probe||protocol!==this.protocol)return;
      const def=candidates[protocol];
      if(!this.#probe.requests.has(request)||!def.matches(request,response))return;
      this.#probe.requests.delete(request);
      if(++this.#probe.sent===1){
        this.stage='responding';this.evidence=def.label+'已完成第一組主命令與狀態回覆，等待第二組';
      }else{
        this.#probe=null;
        this.#parser?.confirm(protocol);
        this.confirmedAt=now;this.stage='established';
        this.evidence=def.label+'已完成兩組有效主命令與對應狀態回覆';
      }
    }else if(protocol==='fujitsu'){
      const step=this.#fujitsuStep;
      if(!step||step.request!==request||!isFujitsuResponse(response)||request[0]!==response[0]||response[5]!==1)return;
      this.#fujitsuStep=null;
      if(request[0]===0){this.identitySent={at:now};this.stage='identity-sent';this.evidence='已回覆富士通 00，等待控制器送出 01';}
      else if(step.follows){this.confirmedAt=now;this.stage='established';this.evidence='富士通 00 初始化、01 連線均已送出成功回覆';}
      else if(this.confirmedAt===null){this.stage='responding';this.evidence='已回覆富士通命令，尚未完成兩段初始化';}
    }else if(protocol==='x50a'){
      if(!checkX50A(response)||response[4]!==6||request[1]!==response[1])return;
      if(request[1]===0xaa&&response.length===7&&response[5]===1){this.identitySent={at:now};this.stage='identity-sent';this.evidence='已送出 X50A AA 就緒回覆，等待控制器後續查詢';}
      else if(this.#x50aFollowups.has(request)){this.#x50aFollowups.delete(request);this.stage='established';this.confirmedAt=now;this.evidence='已完成 AA → 就緒回覆 → 控制器後續命令 → 對應狀態回覆；X50A 無獨立 ACK';}
      else if(this.confirmedAt===null){this.stage='responding';this.evidence='已回覆 X50A 命令；尚未觀察到完整初始化流程';}
    }else if(protocol==='cn105'){
      if(request[1]===0x5a&&response[1]===0x7a){this.identitySent={at:now};this.stage='identity-sent';this.evidence='已送出 CN105 7A 連線回覆，等待控制器後續 GET／SET 確認';}
      else if(this.#cn105Followups.has(request)&&checkCN105(response)&&((request[1]===0x42&&response[1]===0x62&&request[5]===response[5])||(request[1]===0x41&&response[1]===0x61))){this.#cn105Followups.delete(request);this.stage='established';this.confirmedAt=now;this.evidence='已完成 CONNECT → 7A → 後續 GET／SET → 62／61 回覆；CN105 無控制器 ACK';}
      else if(this.confirmedAt===null){this.stage='responding';this.evidence='已回覆 CN105 查詢／寫入，尚未觀察到完整 CONNECT 流程';}
    }else if(protocol==='s21'&&response.length>1){
      this.pending={at:now,command:commandS21(response)};
      if(!this.confirmedAt){this.stage='waiting-ack';this.evidence='已送出 ACK 與狀態封包，等待控制器 ACK';}
    }else if(protocol==='taiseia'){
      if(request[1]===0&&[0,4].includes(request[2])){
        this.declared=true;this.identitySent={at:now};
        if(!this.confirmedAt){this.stage='identity-sent';this.evidence='已宣告模擬設備；等待控制器定址查詢確認';}
      }else if(!this.confirmedAt){this.stage='responding';this.evidence='已回覆查詢／控制；尚未觀察到完整識別流程';}
    }else if(protocol==='s21'&&response[0]===ACK&&!this.confirmedAt){this.stage='responding';this.evidence='已回覆寫入 ACK；等待查詢與控制器確認';}
  }
  control(byte,now=performance.now()){
    if(this.protocol!=='s21'||!this.pending)return {matched:false,reason:'未配對的 S21 控制字元，不能作為握手證據'};
    const pending=this.pending;this.pending=null;
    if(now-pending.at>1000){this.stage='ack-timeout';this.confirmedAt=null;this.evidence='ACK/NAK 超過 1000ms 配對期限';return {matched:false,reason:this.evidence};}
    this.lastRx=now;
    if(byte===ACK){this.stage='confirmed';this.confirmedAt=now;this.evidence=`已完成查詢 → ACK → ${pending.command} → 控制器 ACK`;return {matched:true,reason:this.evidence};}
    this.stage='rejected';this.confirmedAt=null;this.evidence=`控制器以 NAK 拒絕 ${pending.command}`;return {matched:true,reason:this.evidence};
  }
  expire(now=performance.now()){
    if(this.#expireProbe(now))return true;
    if(this.pending&&now-this.pending.at>1000){this.pending=null;this.stage='ack-timeout';this.confirmedAt=null;this.evidence='控制器 ACK 逾時；仍可處理後續查詢';return true;}
    return false;
  }
}

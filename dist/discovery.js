import {PROFILES} from './catalog.js?v=1.5.6';
import {checkFrame} from './protocol.js?v=1.5.6';
import {checkS21,commandS21,ACK,NAK} from './s21.js?v=1.5.6';
import {checkCN105,isCN105Request,cn105WriteValues,isCompatibleCN105Get,CN105_QUERIES} from './cn105.js?v=1.5.6';
import {checkX50A,isX50ARequest,x50aWriteValues} from './x50a.js?v=1.5.6';
import {checkFujitsu,isFujitsuRequest,isFujitsuResponse} from './fujitsu.js?v=1.5.6';
import {checkGree,isGreeRequest,isGreeResponse} from './gree.js?v=1.5.6';
import {checkMidea,isMideaRequest,isMideaResponse,matchesMideaResponse} from './midea.js?v=1.5.6';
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
// A valid envelope alone does not justify reconfiguring the port. Use the
// same field checks as the device engine, without applying any commands.
export function isCN105DiscoveryRequest(b){
  if(!isCN105Request(b))return false;
  const d=Array.from(b.slice(5,-1));
  if(b[1]===0x42)return Object.hasOwn(CN105_QUERIES,d[0])&&
    (d.slice(1).every(n=>n===0)||isCompatibleCN105Get(d));
  if(b[1]===0x41)try{cn105WriteValues(d);}catch{return false;}
  return true;
}
export function isX50ADiscoveryRequest(b){
  if(!isX50ARequest(b))return false;
  if([0xca,0xcb].includes(b[1]))try{x50aWriteValues(b[1],Array.from(b.slice(5,-1)));}catch{return false;}
  return true;
}
const legacyRequests={taiseia:isTaiRequest,s21:isS21Request,cn105:isCN105DiscoveryRequest,
  x50a:isX50ADiscoveryRequest,fujitsu:isFujitsuRequest};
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
    case 0:case 1:case 2:case 3:
      if(b[i]===2&&[68,70,77,82,86].includes(b[i+1]))return n<10;
      return fujitsuPrefix(b,i)&&(n<5||fujitsuLengthPossible(b[i],b[i+4])&&n<7+b[i+4]);
    case 6: return n<6||b[i+1]>=128&&b[i+3]===1&&b[i+2]>n;
    case 0xfc: return n<3||b[i+2]===1&&(n<4||b[i+3]===0x30&&(n<5||n<6+b[i+4]));
    default:return false;
  }
}
const sameBytes=(a,b)=>a.length===b.length&&a.every((v,i)=>b[i]===v);
const SA_IDS=PROFILES.map(p=>p.saId);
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
// Only complete supported requests can displace an invalid prefix. A
// convincing header alone (especially 02, 06 or FC) is not evidence.
function requestEnd(b,i){
  const first=b[i],left=b.length-i;
  if(completeCandidate(b,i))return i+candidateLength(b,i);
  if(first<=3&&completeFujitsuRequest(b,i))return i+7+b[i+4];
  if(first===0xfc&&left>=6&&b[i+2]===1&&b[i+3]===0x30){
    const end=i+6+b[i+4];
    if(end<=b.length&&isCN105DiscoveryRequest(b.slice(i,end)))return end;
  }
  if(first===6&&left>=6){
    if(b[i+1]<128)return isTaiRequest(b.slice(i,i+6))?i+6:0;
    const end=i+b[i+2];
    if(end<=b.length&&isX50ADiscoveryRequest(b.slice(i,end)))return end;
  }
  if(first===2&&[68,70,77,82,86].includes(b[i+1])){
    const end=b.indexOf(3,i+3)+1;
    if(end>i&&isS21Request(b.slice(i,end)))return end;
  }
  return 0;
}
function nextRequest(b,limit=b.length,minEnd=1){
  for(let i=1;i<Math.min(limit,b.length);i++)if(requestEnd(b,i)>=minEnd)return i;
  return -1;
}
// On a damaged frame resync in wire order, including a header divided
// across two USB reads. Never execute a request wholly inside bad data.
function recoveryOffset(b,length){
  const next=nextRequest(b,length,length);
  if(next>0)return next;
  for(let i=1;i<length;i++){
    if(legacyTail(b,i))return i;
    if(candidateProtocol(b[i])){
      const n=candidateLength(b,i);
      if(n===null||i+n>b.length)return i;
    }
  }
  return length;
}
// Unknown 06 is held as a possible TaiSEIA length. It is only treated as an ACK
// after S21 has been selected or recognized from a complete valid command.
export const SERIAL_GAP_MS=16;
export class DiscoveryParser {
  constructor({protocol='auto',staleMs=300,maxBuffer=4096}={}){this.staleMs=staleMs;this.maxBuffer=maxBuffer;this.last=0;this.reset(protocol);}
  clear(){this.buffer=[];this.burstStart=null;}
  // While waiting for the second exchange, continue to parse other
  // complete commands. This is essential on the shared 9600 8N1 slot.
  #tentative=null;
  get protocol(){return this.#tentative??this.mode;}
  reset(protocol='auto'){this.clear();this.mode=protocol;this.#tentative=null;this.candidateUntil=null;}
  releaseCandidate(){this.#tentative=null;this.candidateUntil=null;}
  confirm(protocol){this.mode=protocol;this.releaseCandidate();}
  #identify(family){
    if(this.mode!=='auto')return;
    if(!Object.hasOwn(candidates,family)){this.confirm(family);return;}
    if(this.#tentative===family)return;
    this.#tentative=family;this.candidateUntil=this.last+CANDIDATE_MS;
  }
  // During discovery the checksum of a truncated query can coincide with
  // the first byte of the next protocol. Allow one short USB burst to arrive
  // before choosing a family. Fixed modes and locked sessions reply immediately.
  pushSerial(bytes,now=performance.now()){
    return this.push(bytes,now,true);
  }
  flushSerial(){
    if(this.burstStart===null)return [];
    this.burstStart=null;
    return this.drain(false);
  }
  push(bytes,now=performance.now(),serial=false){
    const events=this.expire(now);this.buffer.push(...bytes);this.last=now;
    if(serial&&this.mode==='auto'&&this.buffer.length<=this.maxBuffer){
      this.burstStart??=now;
      if(now-this.burstStart>=160)events.push(...this.flushSerial());
      return events;
    }
    this.burstStart=null;
    if(this.buffer.length>this.maxBuffer)return [...events,{type:'error',bytes:this.buffer.splice(0),reason:'接收緩衝超出上限'}];
    return [...events,...this.drain(false)];
  }
  expire(now=performance.now()){
    // Expiry releases the provisional family without losing a different
    // protocol's header still arriving in the current USB burst.
    if(this.candidateUntil!==null&&now>=this.candidateUntil)this.releaseCandidate();
    const idle=now-this.last;
    if(idle>=this.staleMs&&this.buffer.length){this.burstStart=null;return this.drain(true);}
    const events=this.burstStart!==null&&idle>=SERIAL_GAP_MS?this.flushSerial():[];
    if(this.mode==='auto'&&idle>=65&&nextRequest(this.buffer)>0)events.push(...this.drain(true));
    return events;
  }
  drain(stale){
    const events=[];
    while(this.buffer.length){
      const first=this.buffer[0],allowS21=['auto','s21'].includes(this.mode),allowTai=['auto','taiseia'].includes(this.mode);
      const family=candidateProtocol(first);
      if(this.mode==='auto'&&this.buffer.length>1){
        const second=this.buffer[1];
        // ACK + CN105 looks like a long X50A frame, and 06 + 06 may
        // accidentally pass XOR. 02 + payload can mimic S21 delimiters.
        const foreign06=first===6&&(second===6||second===0xfc||second===0x7e||
          (second===0xaa&&this.buffer[3]!==1&&this.buffer.length>=4)||
          (second===2&&this.buffer[2]!==0&&this.buffer.length>=3));
        const foreign02=first===2&&(
          ![0,68,70,71,77,82,83,86].includes(second)||
          second===0&&!fujitsuPrefix(this.buffer)||
          [68,70,71,82,83].includes(second)&&this.buffer.length>=3&&
            !/[a-z0-9]/i.test(String.fromCharCode(this.buffer[2])));
        if(foreign06||foreign02){
          events.push({type:'error',protocol:'auto',bytes:this.buffer.splice(0,1),reason:'前導控制字元，保留後續標頭'});continue;
        }
      }
      if(family&&(this.mode==='auto'||this.mode===family)){
        const def=candidates[family],length=candidateLength(this.buffer,0);
        if(length===null||this.buffer.length<length){
          const next=stale&&this.mode==='auto'?nextRequest(this.buffer):nextInit(this.buffer,this.mode);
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
          const count=this.mode==='auto'?recoveryOffset(this.buffer,length):1;
          events.push({type:'error',protocol:family,bytes:this.buffer.splice(0,count),reason:def.label+'校驗失敗，靜默丟棄並重新同步'});continue;
        }
        // SUM8 can happen to match a partial Gree frame concatenated with
        // a complete request. Give the complete, supported request priority
        // only when the outer packet is neither a request nor a report.
        if(!def.request(bytes)&&!def.response(bytes)){
          const next=this.mode==='auto'?recoveryOffset(this.buffer,length):nextInit(this.buffer,this.mode);
          if(next>0&&next<length){events.push({type:'error',protocol:family,bytes:this.buffer.splice(0,next),reason:def.label+'命令不符，保留完整有效命令'});continue;}
        }
        if(this.mode==='auto'&&def.request(bytes)){
          const next=nextRequest(this.buffer,length,length+1);
          if(next>0){
            events.push({type:'error',protocol:family,bytes:this.buffer.splice(0,next),reason:'校驗位與後續完整命令重疊，重新同步'});continue;
          }
        }
        this.buffer.splice(0,length);
        if(this.mode==='auto'&&def.request(bytes)){
          this.#identify(family);
        }
        events.push({type:'frame',protocol:family,bytes});continue;
      }
      if(['auto','fujitsu'].includes(this.mode)&&fujitsuPrefix(this.buffer)){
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
          const next=nextInit(this.buffer,this.mode);
          if(!stale&&next<0)break;
          events.push({type:'error',protocol:'fujitsu',bytes:this.buffer.splice(0,next>0?next:1),reason:'富士通殘包或長度不符；重新同步'});continue;
        }
        const bytes=Uint8Array.from(this.buffer.slice(0,length));
        if(!checkFujitsu(bytes)){
          events.push({type:'error',protocol:'fujitsu',bytes:this.buffer.splice(0,1),reason:'富士通 checksum 不符；重新同步'});continue;
        }
        this.buffer.splice(0,length);
        if(this.mode==='auto'&&isFujitsuRequest(bytes))this.#identify('fujitsu');
        events.push({type:'frame',protocol:'fujitsu',bytes});continue;
      }
      // A truncated CN105/X50A header can claim more bytes than both the
      // prefix and the next request. Never pre-empt a complete outer packet.
      if(this.mode==='auto'&&((first===0xfc&&this.buffer[4]+6>this.buffer.length)||
          (first===6&&this.buffer[1]>=0x80&&this.buffer[2]>this.buffer.length))){
        const next=nextInit(this.buffer,this.mode);
        if(next>0){events.push({type:'error',protocol:'auto',bytes:this.buffer.splice(0,next),reason:'未完成的前綴；保留後續有效命令'});continue;}
      }
      // X50A also starts with 06, but byte 2 is its length. Its command byte
      // occupies a different namespace from a TaiSEIA SA and S21's bare ACK.
      if(['auto','x50a'].includes(this.mode)&&first===6&&(this.mode==='x50a'||this.buffer.length>=2&&this.buffer[1]>=0x80)){
        const length=this.buffer.length>=3?this.buffer[2]:null;
        if(length!==null&&length<6||this.buffer.length>=4&&this.buffer[3]!==1){events.push({type:'error',protocol:'x50a',bytes:this.buffer.splice(0,1),reason:'X50A 標頭／長度不符；重新同步'});continue;}
        if(length===null||this.buffer.length<length){if(!stale)break;events.push({type:'error',protocol:'x50a',bytes:this.buffer.splice(0,1),reason:'X50A 殘包逾時；重新同步'});continue;}
        const bytes=Uint8Array.from(this.buffer.slice(0,length));
        if(!checkX50A(bytes)){events.push({type:'error',protocol:'x50a',bytes:this.buffer.splice(0,1),reason:'X50A checksum 不符；重新同步'});continue;}
        if(this.mode==='auto'&&bytes[4]===0&&!isX50ADiscoveryRequest(bytes)){
          const next=recoveryOffset(this.buffer,length);
          if(next<length){events.push({type:'error',protocol:'x50a',bytes:this.buffer.splice(0,next),reason:'X50A 請求參數不符，重新同步'});continue;}
        }
        this.buffer.splice(0,length);if(this.mode==='auto'&&isX50ADiscoveryRequest(bytes))this.#identify('x50a');events.push({type:'frame',protocol:'x50a',bytes});continue;
      }
      if(['auto','cn105'].includes(this.mode)&&first===0xfc){
        const length=this.buffer.length>=5?this.buffer[4]+6:null;
        if(this.buffer.length>=4&&(this.buffer[2]!==1||this.buffer[3]!==0x30)||length>70){events.push({type:'error',protocol:'cn105',bytes:this.buffer.splice(0,1),reason:'CN105 標頭／長度不符；重新同步'});continue;}
        if(length===null||this.buffer.length<length){if(!stale)break;events.push({type:'error',protocol:'cn105',bytes:this.buffer.splice(0,1),reason:'CN105 殘包逾時；重新同步'});continue;}
        const bytes=Uint8Array.from(this.buffer.slice(0,length));
        if(!checkCN105(bytes)){
          // Keep partial Fujitsu headers too when a bad CN105 length
          // overlaps a new start that arrived in a separate USB chunk.
          const next=this.mode==='auto'?recoveryOffset(this.buffer,length):1;
          events.push({type:'error',protocol:'cn105',bytes:this.buffer.splice(0,next>0?next:length),reason:'CN105 checksum 不符；靜默丟棄並重新同步'});continue;
        }
        if(this.mode==='auto'&&[0x41,0x42].includes(bytes[1])&&!isCN105DiscoveryRequest(bytes)){
          const next=recoveryOffset(this.buffer,length);
          if(next<length){events.push({type:'error',protocol:'cn105',bytes:this.buffer.splice(0,next),reason:'CN105 請求參數不符，重新同步'});continue;}
        }
        this.buffer.splice(0,length);if(this.mode==='auto'&&isCN105DiscoveryRequest(bytes))this.#identify('cn105');
        events.push({type:'frame',protocol:'cn105',bytes});continue;
      }
      if(this.mode==='s21'&&[ACK,NAK].includes(first)){events.push({type:'control',protocol:'s21',bytes:Uint8Array.from(this.buffer.splice(0,1))});continue;}
      if(allowS21&&first===2){
        if(this.mode==='auto'&&this.buffer.length>1&&(fujitsuPrefix(this.buffer,1)||candidateProtocol(this.buffer[1]))){
          events.push({type:'error',protocol:'auto',bytes:this.buffer.splice(0,1),reason:'無效 S21 命令；保留後續封包'});continue;
        }
        const end=this.buffer.indexOf(3,3);
        if(this.mode==='auto'&&end>=0&&requestEnd(this.buffer,end)>end+1){
          events.push({type:'error',protocol:'s21',bytes:this.buffer.splice(0,end),reason:'ETX 與完整富士通命令重疊，保留後續標頭'});continue;
        }
        // A stray S21 STX must not eat a complete request from another family.
        // Test the current full frame first, so binary payload is not resliced.
        if(this.mode==='auto'&&(end<0||!checkS21(this.buffer.slice(0,end+1)))){
          const next=nextRequest(this.buffer);
          if(next>0){events.push({type:'error',protocol:'auto',bytes:this.buffer.splice(0,next),reason:'前導 STX 與後續協議不符；保留完整有效控制器命令'});continue;}
          // ETX (03) appears in Midea and Gree data. If an invalid S21
          // prefix ends there, keep the new header and its partial payload.
          const stop=this.buffer.findIndex((v,i)=>i>0&&(v===2||i===end));
          if(stop>0){
            const start=this.buffer.findIndex((v,i)=>i>0&&i<stop&&(candidateStart(this.buffer,i)||legacyTail(this.buffer,i)));
            if(start>0){events.push({type:'error',protocol:'s21',bytes:this.buffer.splice(0,start),reason:'S21 校驗失敗，保留後續標頭'});continue;}
          }
        }
        const restart=this.buffer.indexOf(2,1);
        if(restart>0&&(end<0||restart<end)){events.push({type:'error',protocol:'s21',bytes:this.buffer.splice(0,restart),reason:'S21 新 STX；捨棄未完成前綴'});continue;}
        if(end<0){if(!stale&&this.buffer.length<=131)break;events.push({type:'error',protocol:'s21',bytes:this.buffer.splice(0,1),reason:'S21 殘包逾時／超長'});continue;}
        // A fragmented Fujitsu read starts with 03. Keep this byte if it
        // merely terminated a corrupt S21 prefix.
        if(this.mode==='auto'&&!checkS21(this.buffer.slice(0,end+1))&&fujitsuPrefix(this.buffer,end)){
          events.push({type:'error',protocol:'s21',bytes:this.buffer.splice(0,end),reason:'S21 checksum 不符；保留可能的富士通前綴'});continue;
        }
        const bytes=Uint8Array.from(this.buffer.splice(0,end+1));
        if(!checkS21(bytes)){events.push({type:'error',protocol:'s21',bytes,reason:'S21 checksum 不符；靜默丟棄'});continue;}
        if(this.mode==='auto'&&isS21Request(bytes))this.#identify('s21');
        events.push({type:'frame',protocol:'s21',bytes});continue;
      }
      if(allowTai&&first===6){
        if(this.buffer.length<6){if(!stale)break;events.push({type:'error',protocol:this.mode,bytes:this.buffer.splice(0,1),reason:'未完成的 TaiSEIA 請求／未辨識 ACK'});continue;}
        const bytes=Uint8Array.from(this.buffer.slice(0,6));
        if(this.mode==='auto'&&checkFrame(bytes)){
          const request=isTaiRequest(bytes);
          const next=nextRequest(this.buffer,6,7);
          if(next>0){
            events.push({type:'error',protocol:'auto',bytes:this.buffer.splice(0,next),reason:'06 前綴與完整請求重疊，保留後續命令'});continue;
          }
          if(!request){
            // Preserve a partial header when a non-request accidentally
            // passes XOR. A genuine SA-type reply ends in 06 for SA 04.
            const tail=bytes.findIndex((v,i)=>i>0&&i<5&&(v===6||v===0xfc||candidateStart(this.buffer,i)||
              (v===2&&[68,70,77,82,86].includes(bytes[i+1]))||
              (i<=3&&v<=3&&fujitsuPrefix(this.buffer,i)&&!(bytes[1]===0&&bytes[2]===4&&bytes[3]===0&&i>1))));
            if(tail>0){
              events.push({type:'error',protocol:'auto',bytes:this.buffer.splice(0,tail),reason:'非控制器命令，保留後續標頭'});continue;
            }
          }
        }
        if(checkFrame(bytes)){this.buffer.splice(0,6);if(this.mode==='auto'&&isTaiRequest(bytes)&&(!this.manualSA||!bytes[1]||bytes[1]===this.manualSA))this.#identify('taiseia');events.push({type:'frame',protocol:'taiseia',bytes});continue;}
        events.push({type:'error',protocol:'taiseia',bytes:this.buffer.splice(0,1),reason:'TaiSEIA XOR 不符；重新同步'});continue;
      }
      events.push({type:'error',protocol:this.mode,bytes:this.buffer.splice(0,1),reason:'未辨識位元組／目前協議不符'});
    }
    return events;
  }
}
// Evidence is separate from the simulated profile we choose to advertise.
// No serial open, bare ACK or TX completion alone can establish a handshake.
export class DiscoverySession {
  #s21Latest=null;
  #s21Echo=null;
  #taiFollowups=new WeakSet();
  #cn105Followups=new WeakSet();
  #x50aFollowups=new WeakSet();
  #fujitsuStep=null;
  #probe=null;
  #selection=null;
  #parser;
  constructor(options={}){this.#parser=options.parser;this.reset(options);}
  get candidate(){return this.#probe!==null;}
  reset({protocol='auto',deviceId=1,autoDevice=true,taiDeviceId=SA_IDS.includes(deviceId)?deviceId:1}={}){
    this.#probe=null;this.#s21Latest=null;this.#s21Echo=null;this.#taiFollowups=new WeakSet();
    this.#selection={protocol,deviceId,autoDevice,taiDeviceId};
    if(this.#parser)this.#parser.manualSA=autoDevice?null:taiDeviceId;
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
    if(this.#parser?.protocol===family&&this.#parser.candidateUntil!==null&&this.#parser.candidateUntil<=now)this.#parser.releaseCandidate();
    this.evidence=candidates[family].label+'候選逾時，等待新的有效命令';
    return true;
  }
  observe(protocol,bytes,now=performance.now()){
    this.#expireProbe(now);
    const def=Object.hasOwn(candidates,protocol)?candidates[protocol]:null;
    // A USB adapter can loop back the device's ACK followed by its own
    // G/S payload. If the exact payload follows the ACK, restore the pending
    // request so the real controller can still ACK or NAK it.
    const echo=this.#s21Echo;this.#s21Echo=null;
    if(protocol==='s21'&&echo&&now-echo.at<=1000&&sameBytes(echo.reply,bytes)){
      this.pending=echo;this.confirmedAt=null;this.stage='waiting-ack';
      this.evidence='收到 S21 回覆回音，仍在等控制器 ACK';
      return {accepted:false,echo:true,reason:this.evidence};
    }
    const valid=def?def.request(bytes):Object.hasOwn(legacyRequests,protocol)&&legacyRequests[protocol](bytes);
    if(!valid)return {accepted:false,reason:'不是可辨識的控制器命令'};
    if(this.#probe&&protocol!==this.protocol&&this.configuredProtocol==='auto'){
      if(protocol==='taiseia'&&bytes[1]&&!this.autoDevice&&bytes[1]!==this.#selection.taiDeviceId)
        return {accepted:false,reason:'控制器目標 SA 與手動選定設備不符'};
      this.reset(this.#selection);
    }
    if(this.configuredProtocol!=='auto'&&protocol!==this.configuredProtocol||this.protocol&&protocol!==this.protocol)return {accepted:false,reason:'協議與已鎖定連線不符'};
    if(protocol==='taiseia'&&!this.protocol){
      if(bytes[1]&&!this.autoDevice&&bytes[1]!==this.#selection.taiDeviceId)
        return {accepted:false,reason:'控制器目標 SA 與手動選定設備不符'};
      this.deviceId=this.#selection.taiDeviceId;
    }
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
      this.#s21Latest=bytes;
      if(this.pending){this.pending=null;this.confirmedAt=null;this.stage='no-ack';this.evidence='控制器未回 ACK 即開始下一查詢；持續回覆，尚無 ACK 確認';}
    }else if(bytes[1]!==0){
      if(this.declared&&bytes[1]!==this.deviceId)return {accepted:false,reason:'控制器目標 SA 與本輪已宣告的設備不符；請重新偵測'};
      if(!this.declared&&this.autoDevice){changed=this.deviceId!==bytes[1];this.deviceId=bytes[1];}
      if(bytes[1]!==this.deviceId)return {accepted:false,reason:'控制器目標 SA 與手動選定設備不符'};
      this.deviceBasis='target-sa';this.declared=true;
      if(this.identitySent&&now-this.identitySent.at<=10000)this.#taiFollowups.add(bytes);
    }
    this.lastRx=now;
    if(this.stage==='waiting'){this.stage='detected';this.evidence='已收到校驗正確的控制器命令';}
    return {accepted:true,changed,deviceId:this.deviceId};
  }
  sent(protocol,request,response,now=performance.now()){
    if(this.protocol!==protocol)return;
    if(protocol==='s21'&&this.#s21Latest!==request)return;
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
      if(request[1]===0x5a&&checkCN105(response)&&response[1]===0x7a&&response[4]===1&&response[5]===0){this.identitySent={at:now};this.stage='identity-sent';this.evidence='已送出 CN105 7A 連線回覆，等待控制器後續 GET／SET 確認';}
      else if(this.#cn105Followups.has(request)&&checkCN105(response)&&((request[1]===0x42&&response[1]===0x62&&request[5]===response[5])||(request[1]===0x41&&response[1]===0x61))){this.#cn105Followups.delete(request);this.stage='established';this.confirmedAt=now;this.evidence='已完成 CONNECT → 7A → 後續 GET／SET → 62／61 回覆；CN105 無控制器 ACK';}
      else if(this.confirmedAt===null){this.stage='responding';this.evidence='已回覆 CN105 查詢／寫入，尚未觀察到完整 CONNECT 流程';}
    }else if(protocol==='s21'&&response.length>1){
      if(!checkS21(response)||response[1]!==request[1]+1||response[2]!==request[2])return;
      this.pending={at:now,command:commandS21(response),reply:Array.from(response)};
      if(this.confirmedAt===null){this.stage='waiting-ack';this.evidence='已送出 ACK 與狀態封包，等待控制器 ACK';}
    }else if(protocol==='taiseia'){
      if(!checkFrame(response)||response[1]!==request[1])return;
      if(response.length===6&&response[2]===request[2]&&request[1]===this.deviceId&&this.#taiFollowups.delete(request)){
        this.stage='established';this.confirmedAt=now;
        this.evidence='設備識別後已完成對應 SA 的定址命令及回覆';
      }else if(request[1]===0&&[0,4].includes(request[2])){
        if(request[2]===0&&(response.length<11||response[7]!==this.deviceId))return;
        if(request[2]===4&&(response[2]!==4||response[3]!==0||response[4]!==this.deviceId))return;
        this.#taiFollowups=new WeakSet();
        this.declared=true;this.identitySent={at:now};
        if(this.confirmedAt===null){this.stage='identity-sent';this.evidence='已宣告模擬設備；等待控制器定址查詢確認';}
      }else if(this.confirmedAt===null){this.stage='responding';this.evidence='已回覆查詢／控制；尚未觀察到完整識別流程';}
    }else if(protocol==='s21'&&response[0]===ACK&&!this.confirmedAt){this.stage='responding';this.evidence='已回覆寫入 ACK；等待查詢與控制器確認';}
  }
  control(byte,now=performance.now()){
    this.#s21Echo=null;
    if(this.protocol!=='s21'||!this.pending)return {matched:false,reason:'未配對的 S21 控制字元，不能作為握手證據'};
    const pending=this.pending;this.pending=null;
    if(now-pending.at>1000){this.stage='ack-timeout';this.confirmedAt=null;this.evidence='ACK/NAK 超過 1000ms 配對期限';return {matched:false,reason:this.evidence};}
    this.lastRx=now;
    if(byte===ACK){this.#s21Echo=pending;this.stage='confirmed';this.confirmedAt=now;this.evidence=`已完成查詢 → ACK → ${pending.command} → 控制器 ACK`;return {matched:true,reason:this.evidence};}
    this.stage='rejected';this.confirmedAt=null;this.evidence=`控制器以 NAK 拒絕 ${pending.command}`;return {matched:true,reason:this.evidence};
  }
  expire(now=performance.now()){
    if(this.#expireProbe(now))return true;
    if(this.pending&&now-this.pending.at>1000){this.pending=null;this.stage='ack-timeout';this.confirmedAt=null;this.evidence='控制器 ACK 逾時；仍可處理後續查詢';return true;}
    return false;
  }
}

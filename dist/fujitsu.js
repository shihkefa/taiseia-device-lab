// Fujitsu UTY-TFSXW1, appliance side. Protocol references and assumptions: docs/fujitsu.md.
import {hex,hexWord} from './protocol.js?v=1.5.6';

export const FUJITSU_GROUPS={
  init1:[0x0001,0x0101],
  init2:[0x0110,0x0111,0x0112,0x0113,0x0114,0x0115,0x0117,0x011a,0x011d,0x0120,0x0130,0x0131,0x0142,0x0143],
  init3:[0x0150,0x0151,0x0152,0x0153,0x0154,0x0155,0x0156,0x0170,0x0171,0x0193],
  A:[0x1000,0x1001,0x1002,0x1003,0x1010,0x1011,0x10a0,0x1022,0x1023,0x10a9,0x1031,0x1033,0x1034],
  B:[0x1100,0x1101,0x1102,0x1103,0x1104,0x1105,0x1106,0x1107,0x1108,0x1109,0x1120,0x1121,0x1144,0x1200,0x1201,0x1202,0x1203,0x1204,0x1141],
  C:[0x1400,0x1401,0x1402,0x1403,0x1404,0x1405,0x1406,0x140e,0x2000,0x2020,0x2021,0xf001]
};
const addrText=id=>'0x'+hexWord(id);
const be=(b,i)=>b[i]*256+b[i+1];
function word(n){
  if(!Number.isInteger(n)||n<0||n>65535)throw RangeError('富士通暫存器需為 16 位元無號整數');
  return [n>>8,n&255];
}
export const checksumFujitsu=bytes=>bytes.reduce((v,b)=>v-b,65535)&65535;
function frame(cmd,payload){
  if(!payload.length||payload.length>121)throw RangeError('富士通封包超出 128 bytes');
  const body=[cmd,0,0,0,payload.length,...payload];
  return Uint8Array.from([...body,...word(checksumFujitsu(body))]);
}
export function initFujitsu(step=1){
  if(step!==1&&step!==2)throw RangeError('只有兩階段握手');
  return frame(step-1,step===1?[0,0,0,0]:[0,4,0,1]);
}
export function readFujitsu(addresses){
  if(!addresses.length||addresses.length>30)throw RangeError('單次讀取限 1–30 個暫存器');
  return frame(3,Array.from(addresses).flatMap(word));
}
export function writeFujitsu(entries){
  if(!entries.length||entries.length>30)throw RangeError('單次寫入限 1–30 個暫存器');
  return frame(2,entries.flatMap(([addr,value])=>[...word(addr),...word(value)]));
}
export function checkFujitsu(b){
  return b.length>=8&&b.length<=128&&[0,1,2,3,0xfc,0xfe].includes(b[0])&&
    b[1]===0&&b[2]===0&&b[3]===0&&b[4]+7===b.length&&
    b.every(n=>Number.isInteger(n)&&n>=0&&n<=255)&&be(b,b.length-2)===checksumFujitsu(b.slice(0,-2));
}
export function isFujitsuRequest(b){
  if(!checkFujitsu(b))return false;
  switch(b[0]){
    case 0:case 1:return b[4]===4&&initFujitsu(b[0]+1).every((n,i)=>b[i]===n);
    case 2:return b[4]%4===0;
    case 3:return b[4]%2===0&&b[4]<=60;
    default:return false;
  }
}
export function isFujitsuResponse(b){
  if(!checkFujitsu(b))return false;
  if(b[0]>=0xfc)return b[4]===1&&b[5]===2;
  return b[5]===1&&(b[0]===3?b[4]>=5&&b[4]%4===1:b[4]===1);
}

const ON_OFF={0:'關閉',1:'開啟'};
const POSITION={1:'位置 1',2:'位置 2',3:'位置 3',4:'位置 4',5:'位置 5',6:'位置 6'};
const field=(id,name,raw,min,max,extra={})=>({
  id,name,raw,min,max,scale:1,unit:'',enum:null,signed:false,enabled:true,writable:true,
  command:addrText(id),confidence:'FujitsuAC · TFSXW1',rangeBasis:'模擬設定，實機功能依機型而異',...extra
});
const toggle=(id,name,cap)=>field(id,name,0,0,1,{enum:ON_OFF,cap});
const sensor=(id,name,temp)=>field(id,name,5025+temp*100,25,15025,
  {offset:5025,scale:0.01,unit:'°C',writable:false,unavailable:true});
export const FUJITSU_PROFILE={
  schema:1,protocol:'fujitsu',saId:'fujitsu',name:'富士通空調（TFSXW1）',brand:'Fujitsu',model:'UTY-TFSXW1',
  replyDelay:0,confidence:'9600 8N1 · 參考控制器 TX／RX 反相 · 待實機驗證',
  services:[
    toggle(0x1000,'電源'),
    field(0x1001,'運轉模式',1,0,4,{enum:{0:'自動',1:'冷房',2:'除濕',3:'送風',4:'暖房'}}),
    field(0x1002,'目標溫度',260,160,300,{scale:0.1,step:0.5,unit:'°C'}),
    field(0x1003,'風速',0,0,11,{enum:{0:'自動',2:'靜音',5:'低',8:'中',11:'高'}}),
    field(0x1010,'上下風向',1,1,6,{enum:POSITION,cap:0x0130}),
    toggle(0x1011,'上下擺風',0x0131),
    field(0x1022,'左右風向',3,1,6,{enum:POSITION,cap:0x0142}),
    toggle(0x1023,'左右擺風',0x0143),
    sensor(0x1033,'室內溫度',27),sensor(0x2020,'室外溫度',31),
    field(0x2021,'除霜狀態',0,0,1,{enum:{0:'正常',1:'除霜中'},writable:false}),
    toggle(0x1100,'經濟運轉',0x0150),toggle(0x1101,'低溫保暖',0x0151),
    toggle(0x1102,'人體感測',0x0152),toggle(0x1108,'節能風扇',0x0153),
    toggle(0x1120,'強力運轉',0x0170),toggle(0x1121,'室外機低噪音',0x0171),
    toggle(0x1144,'盤管乾燥',0x0193)
  ]
};
const fieldsById=new Map(FUJITSU_PROFILE.services.map(s=>[s.id,s]));
const caps=new Map(FUJITSU_PROFILE.services.filter(s=>s.cap).map(s=>[s.cap,s]));
const directions=new Map([[0x10a0,[0x1010,0x1011]],[0x10a9,[0x1022,0x1023]]]);
const defaults=new Map(Object.values(FUJITSU_GROUPS).flat().map(id=>[id,0xffff]));
for(const id of [...FUJITSU_GROUPS.init1,0x0154,0x0155,0x0156,0x1034])defaults.set(id,0);
for(const id of FUJITSU_GROUPS.init2.slice(0,10))defaults.set(id,1);
defaults.set(0x1031,0x0181);
export function validateFujitsuValue(s,raw){
  if(raw===65535&&s.unavailable)return null;
  if(!Number.isInteger(raw)||raw<s.min||raw>s.max||s.enum&&!Object.hasOwn(s.enum,raw))return s.name+' 數值無效';
  if(s.id===0x1002&&raw%5)return '目標溫度以 0.5 °C 為單位';
  return null;
}
export function displayFujitsuValue(s,v){
  if(v===65535)return '未提供';
  return s.enum?.[v]??(Number(((v-(s.offset??0))*s.scale).toFixed(2))+(s.unit?' '+s.unit:''));
}
export function validateFujitsuProfile(profile){
  const p=structuredClone(FUJITSU_PROFILE);
  if(!profile||profile.protocol!==p.protocol||profile.saId!==p.saId||profile.schema!==1||
    !Number.isInteger(profile.replyDelay)||profile.replyDelay<0||profile.replyDelay>2000||
    !Array.isArray(profile.services)||profile.services.length!==p.services.length)throw Error('富士通設定不完整或回覆延遲無效');
  p.replyDelay=profile.replyDelay;
  for(const s of p.services){
    const items=profile.services.filter(x=>x?.id===s.id),item=items[0];
    if(items.length!==1||validateFujitsuValue(s,item.raw)||typeof item.enabled!=='boolean'||(!s.cap&&!item.enabled))
      throw Error('富士通設定無效 · '+s.name);
    s.raw=item.raw;s.enabled=item.enabled;
  }
  return p;
}

export class FujitsuEngine{
  constructor(profile=FUJITSU_PROFILE){this.profile=validateFujitsuProfile(profile);}
  get services(){return this.profile.services;}
  service(id){return this.services.find(s=>s.id===id);}
  value(id){
    const s=this.service(id);
    if(s)return s.enabled?s.raw:0xffff;
    if(caps.has(id))return this.service(caps.get(id).id).enabled?(id===0x130||id===0x142?6:1):0;
    if(directions.has(id)){
      const [position,swing]=directions.get(id);
      return this.value(swing)===1?0x20:this.value(position);
    }
    return defaults.get(id)??0xffff;
  }
  handle(bytes){
    const reject=reason=>({accepted:false,responses:[],changes:[],reason:'富士通 · '+reason});
    if(!isFujitsuRequest(bytes))return reject('控制器命令、長度或校驗不符');
    const cmd=bytes[0],changes=[],payload=[1];
    if(cmd===3){
      for(let i=5;i<bytes.length-2;i+=2){
        const addr=be(bytes,i);
        if(!defaults.has(addr))return reject('未映射的讀取位址 '+addrText(addr));
        payload.push(...word(addr),...word(this.value(addr)));
      }
    }
    if(cmd===2){
      // Commit the complete batch only after all writes pass. A failed batch
      // gets no invented success ACK or undocumented error status.
      const proposed=new Map();
      for(let i=5;i<bytes.length-2;i+=4){
        const id=be(bytes,i),raw=be(bytes,i+2),s=this.service(id);
        if(!s?.enabled||!s.writable)return reject(addrText(id)+' 不支援寫入');
        if(proposed.has(id))return reject('重複的寫入位址 '+addrText(id));
        // ESPHome's vane selector emits [swing off, position Swing].
        // Preserve the last fixed position for when the swing stops.
        if(raw===0x20&&(id===0x1010||id===0x1022)&&i===9&&bytes[4]===8&&proposed.get(id+1)===0){
          proposed.set(id+1,1);
          continue;
        }
        const error=validateFujitsuValue(s,raw);
        if(error)return reject(error);
        proposed.set(id,raw);
      }
      if(proposed.has(0x1002)){
        const mode=proposed.get(0x1001)??this.value(0x1001);
        if(mode===3)return reject('送風模式無法設定溫度');
        if(mode!==4&&proposed.get(0x1002)<180)return reject('非暖房模式最低 18 °C');
      }
      for(const [id,after] of proposed)changes.push({id,before:this.service(id).raw,after});
      for(const {id,after} of changes)this.service(id).raw=after;
    }
    return {accepted:true,responses:[frame(cmd,payload)],changes,reason:decodeFujitsu(bytes)+' · 已回覆'};
  }
}

function describeRegister(id,v){
  if((id===0x1010||id===0x1022)&&v===0x20)return [fieldsById.get(id).name,'擺動'];
  const s=fieldsById.get(id);
  if(s)return [s.name,displayFujitsuValue(s,v)];
  if(caps.has(id)){
    const target=caps.get(id);
    return [target.name+'能力',v===65535?'未提供':target.enum===POSITION?v+' 段':v===1?'支援':v===0?'不支援':String(v)];
  }
  if(directions.has(id))return [id===0x10a0?'上下風向回報':'左右風向回報',v===32?'擺動':v===65535?'未提供':v===0?'停止':'位置 '+v];
  return [defaults.has(id)?'參考暫存器':'未映射暫存器',v===65535?'FFFF（原始值）':String(v)];
}
export function inspectFujitsu(input){
  const b=Array.from(input),fields=[],warnings=[],request=isFujitsuRequest(b),reply=isFujitsuResponse(b);
  const add=(offset,n,label,value)=>{
    const raw=b.slice(offset,offset+n);
    if(raw.length)fields.push({offset,length:raw.length,raw:hex(raw),label,value:String(value)});
  };
  const cmd=b[0],name=({0:'初始化 1',1:'初始化 2',2:'寫入',3:'讀取',252:'重啟通知 FC',254:'重啟通知 FE'})[cmd]||'未知命令';
  let summary='富士通 TFSXW1 · '+name;
  add(0,1,'命令',name);add(1,3,'保留位','應為 00 00 00');add(4,1,'資料長度',b[4]+' bytes');
  if(!checkFujitsu(b))warnings.push('框架、長度或 16 位元校驗不符');
  else if(!request&&!reply)warnings.push('不符合 TFSXW1 初始化、暫存器或回覆格式');
  if(reply){
    add(5,1,'狀態',cmd>=252?'重啟提示':'成功');
    if(cmd<3)summary+=' ACK';
  }
  if(request&&cmd<2)add(5,4,'初始化參數','Init'+(cmd+1));
  if((request&&cmd>=2)||(reply&&cmd===3)){
    const withValue=reply||cmd===2,labels=[],addresses=[];
    for(let i=reply?6:5;i<b.length-2;i+=withValue?4:2){
      const id=be(b,i),v=withValue?be(b,i+2):0,[label,value]=describeRegister(id,v);
      addresses.push(id);add(i,2,'暫存器 '+addrText(id),label);
      if(withValue)add(i+2,2,label,value);
      labels.push(label+(withValue?' '+value:''));
    }
    const group=Object.entries(FUJITSU_GROUPS).find(([,ids])=>ids.length===addresses.length&&ids.every((id,i)=>addresses[i]===id));
    summary+=(reply?'回覆':'命令')+' · '+(group?group[0]+' · ':'')+addresses.length+' 筆 · '+labels.slice(0,3).join('、')+(labels.length>3?'…':'');
  }
  if(b.length>=8)add(b.length-2,2,'CHECKSUM','收到 '+hexWord(be(b,b.length-2))+'，計算 '+hexWord(checksumFujitsu(b.slice(0,-2)))+'（FFFF 減各 byte 總和）');
  return {summary,fields,warnings};
}
export const decodeFujitsu=b=>inspectFujitsu(b).summary;

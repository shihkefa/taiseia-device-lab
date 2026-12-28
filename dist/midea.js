// Appliance side of the Midea AC UART subset. See docs/midea.md for wire vectors.
import {hex,hexWord} from './protocol.js?v=1.5.3';

const bool={0:'關閉',1:'開啟'};
const service=(id,name,command,raw,min,max,options={})=>({
  id,name,command,raw,min,max,signed:false,scale:1,unit:'',enum:null,writable:true,
  enabled:true,confidence:'MideaUART',rangeBasis:'模擬範圍，請依機型確認',...options
});
const flag=(id,name,command)=>service(id,name,command,0,0,1,{enum:bool});
const probe=(id,name,command,raw)=>service(id,name,command,raw,1,254,
  {offset:50,scale:0.5,unit:'°C',writable:false});
export const MIDEA_PROFILE={
  schema:1,protocol:'midea',saId:'midea',name:'美的空調（Midea）',brand:'Midea',model:'SIM-AC',
  syncMode:'auto',capabilities:true,energyMode:'off',replyDelay:0,confidence:'9600 8N1 · MideaUART · 待實機驗證',
  services:[
    flag(0,'電源','40／C0 [1]'),
    service(1,'運轉模式','40／C0 [2]',2,1,5,{enum:{1:'自動',2:'冷房',3:'除濕',4:'暖房',5:'送風'}}),
    service(2,'風速','40／C0 [3]',102,20,102,{enum:{20:'靜音',30:'低（部分機型）',40:'低',50:'中（部分機型）',60:'中',80:'高',100:'強風',102:'自動'}}),
    service(3,'目標溫度','40／C0 [2]',52,32,60,{scale:0.5,unit:'°C'}),
    service(4,'擺風','40／C0 [7]',0,0,15,{enum:{0:'停止',3:'左右',12:'上下',15:'上下及左右'}}),
    probe(5,'室內溫度','C0 [11]',104),probe(6,'室外溫度','C0 [12]',112),
    flag(7,'節能','40／C0 [9]'),flag(8,'強力','40／C0 [8／10]'),
    flag(9,'睡眠','40／C0 [10]'),flag(10,'防凍','40 [21／22] → C0 [21]'),
    service(11,'累計能耗','C1 第 4 組 [4–7] BCD',0,0,99999999,{scale:0.01,unit:'kWh',writable:false,enabled:false}),
    flag(12,'負離子','40／C0 [9]')
  ]
};
export function validateMideaValue(s,n){
  if(!Number.isInteger(n)||n<s.min||n>s.max||s.enum&&!Object.hasOwn(s.enum,n))return s.name+' 數值無效';
  return null;
}
export function displayMideaValue(s,n){
  if(s.enum)return s.enum[n]??'未收錄 '+n;
  if([5,6].includes(s.id)&&(n===0||n===255))return '未提供';
  return Number(((n-(s.offset??0))*s.scale).toFixed(2))+(s.unit?' '+s.unit:'');
}
export function validateMideaProfile(input){
  const p=structuredClone(MIDEA_PROFILE);
  if(!input||input.schema!==1||input.protocol!=='midea'||input.saId!=='midea'||
    !Number.isInteger(input.replyDelay)||input.replyDelay<0||input.replyDelay>2000||
    !['auto','standard','portasplit'].includes(input.syncMode)||typeof input.capabilities!=='boolean'||
    !['off','bcd'].includes(input.energyMode)||!Array.isArray(input.services)||input.services.length!==p.services.length)
    throw Error('美的設定檔、同步模式或延遲無效');
  for(const key of ['syncMode','capabilities','energyMode','replyDelay'])p[key]=input[key];
  for(const s of p.services){
    const found=input.services.filter(x=>x?.id===s.id);
    if(found.length!==1||validateMideaValue(s,found[0].raw)||typeof found[0].enabled!=='boolean'||s.id!==11&&!found[0].enabled)
      throw Error('美的設定無效 · '+s.name);
    s.raw=found[0].raw;
    if(s.id===11)s.enabled=p.energyMode==='bcd';
    if(s.id===4&&p.syncMode==='portasplit'){
      s.enum={0:'停止',12:'上下'};
      s.raw&=12; // Keep the vertical axis when switching from both to PortaSplit.
    }
  }
  return p;
}

// CRC-8/MAXIM, reflected polynomial 0x8C, init 0. The outer checksum excludes AA.
export function crcMidea(data){
  let crc=0;
  for(const byte of data){
    crc^=byte;
    for(let bit=0;bit<8;bit++)crc=crc&1?(crc>>1)^0x8c:crc>>1;
  }
  return crc;
}
export const checksumMidea=body=>body.reduce((sum,n)=>sum-n,0)&255;
function frame(data,type,proto,zeroSync){
  const len=data.length+11;
  const b=[0xaa,len,0xac,zeroSync?0:len^0xac,0,0,0,0,proto,type,...data,crcMidea(data)];
  return Uint8Array.from([...b,checksumMidea(b.slice(1))]);
}
export function checkMidea(b){
  return b.length>=13&&b.length<=256&&b[0]===0xaa&&b[1]===b.length-1&&b[2]===0xac&&
    (b[3]===0||b[3]===(b[1]^0xac))&&b.every(n=>Number.isInteger(n)&&n>=0&&n<=255)&&
    checksumMidea(b.slice(1))===0&&crcMidea(b.slice(10,-1))===0;
}
const prefix=(b,...head)=>head.every((n,i)=>b[i]===n);
const body=b=>b.slice(10,-2);
function requestKind(b){
  const d=body(b);
  if(b[9]===2&&d[0]===0x40&&[24,25].includes(d.length))return 'write';
  if(b[9]!==3)return null;
  if(d.length===3&&prefix(d,0xb5,1)&&[0x11,0].includes(d[2])||d.length===4&&prefix(d,0xb5,1,0))return 'caps';
  if([4,5].includes(d.length)&&prefix(d,0xb5,1,1)&&d[3]<=1)return 'caps2';
  if(d.length===22&&prefix(d,0x41,0x81))return 'read';
  if(d.length===12&&b[3]===0&&prefix(d,0x41,0x21,0,0xff))return 'short';
  if([21,23].includes(d.length)&&prefix(d,0x41,0x21,1,0x44))return 'energy';
  return null;
}
// A valid CRC identifies a frame, but a 40 command must also describe a
// supported state before discovery can reserve the shared 9600 8N1 slot.
function validateWrite(d,portable,values){
  if(portable&&!(d[1]&2))return 'PortaSplit 缺少控制來源位元';
  for(const [id,raw] of values){
    const error=validateMideaValue(MIDEA_PROFILE.services[id],raw);
    if(error)return error;
    if(id===4&&portable&&![0,12].includes(raw))return 'PortaSplit 僅模擬上下擺風';
  }
  return null;
}
export function isMideaRequest(b){
  if(!checkMidea(b))return false;
  const kind=requestKind(b);
  if(kind!=='write')return kind!==null;
  const d=body(b),portable=b[3]===0;
  return !validateWrite(d,portable,decodeState(d,portable));
}
function parseCaps(d){
  const entries=[];
  let at=2;
  if(!d[1])return null;
  for(let i=0;i<d[1];i++){
    if(at+3>d.length||at+3+d[at+2]>d.length)return null;
    const n=d[at+2];
    entries.push({id:d[at]|d[at+1]<<8,at,n});
    at+=3+n;
  }
  return d.length-at<=2?entries:null;
}
export function isMideaResponse(b){
  if(!checkMidea(b)||![2,3].includes(b[9]))return false;
  const d=body(b);
  if(d[0]===0xc0)return d.length>=16;
  if(b[9]!==3)return false;
  if(d[0]===0xc1)return d.length>=19&&(d[3]&15)===4;
  return d[0]===0xb5&&!!parseCaps(d);
}
export function matchesMideaResponse(req,res){
  if(!isMideaRequest(req)||!isMideaResponse(res)||req[9]!==res[9])return false;
  const kind=requestKind(req);
  if(kind==='caps'||kind==='caps2')return res[10]===0xb5;
  if(kind==='energy')return res[10]===0xc1;
  // Only supported state values may confirm a simulated exchange. Preserve
  // other devices' raw bytes and warnings for passive capture analysis.
  if(decodeState(body(res)).some(([id,n])=>id<=4&&validateMideaValue(MIDEA_PROFILE.services[id],n)))return false;
  // Different controllers echo either the message ID or the request CRC.
  return res[10]===0xc0&&[req.at(-3),req.at(-2)].includes(res.at(-3));
}

const capLabels={0x210:'風速控制',0x212:'節能',0x213:'防凍',0x214:'模式',0x215:'擺風',0x216:'能耗',0x21a:'強力',0x225:'溫度範圍'};
function capabilities(p,second,portable){
  const entries=second?[[0x212,1],[0x213,1],[0x21a,1],[0x216,p.energyMode==='bcd'?2:0]]:
    [[0x210,0],[0x214,1],[0x215,portable?0:1],[0x225,32,60,32,60,32,60,1]];
  const tlv=entries.flatMap(([id,...v])=>[id&255,id>>8,v.length,...v]);
  return [0xb5,entries.length,...tlv,second?0:1,0];
}
function decodeState(d,portable=false){
  const write=d[0]===0x40,alt=d[write?18:13]&31,integer=alt?alt+12:16+(d[2]&15);
  const values=[
    [0,d[1]&1],[1,d[2]>>5],[2,d[3]&127],[3,integer*2+((d[2]>>4)&1)],[4,d[7]&15],
    [7,write?d[9]>>7:(d[9]>>4)&1],[8,(d[8]&32||d[10]&2)?1:0],[9,d[10]&1],
    [10,(d[write&&portable?22:21]>>7)&1],[12,(d[9]>>5)&1]
  ];
  if(!write)values.push([5,d[11]],[6,d[12]]);
  return values;
}
function status(unit,req){
  const v=id=>unit.service(id).raw,integer=v(3)>>1;
  const d=Array(23).fill(0);
  d[0]=0xc0;d[1]=v(0);d[2]=v(1)<<5|(v(3)&1)<<4|(integer-16);d[3]=v(2);
  d[4]=d[5]=0x7f;d[7]=0x30|v(4);d[8]=v(8)<<5;d[9]=v(7)<<4|v(12)<<5;
  d[10]=v(9)|v(8)<<1;d[11]=v(5);d[12]=v(6);
  // Protocol 03 examples have no alternative setpoint or decimal nibbles.
  // Half degrees remain encoded in d[2], d[11] and d[12].
  d[21]=v(10)<<7;
  d[22]=req[8]===3&&req[10]===0x41?req.at(-2):req.at(-3);
  return d;
}
function energy(raw){
  const digits=String(raw).padStart(8,'0');
  const d=Array(20).fill(0);d.splice(0,4,0xc1,0x21,1,0x44);
  for(let i=0;i<4;i++)d[i+4]=parseInt(digits.slice(2*i,2*i+2),16);
  return d;
}
export class MideaEngine{
  constructor(profile=MIDEA_PROFILE){this.profile=validateMideaProfile(profile);}
  get services(){return this.profile.services;}
  service(id){return this.services.find(s=>s.id===id);}
  handle(b){
    const reject=why=>({accepted:false,responses:[],changes:[],reason:'美的 · '+why});
    const p=this.profile,portable=b[3]===0,kind=checkMidea(b)?requestKind(b):null;
    if(!kind)return reject('請求格式、資料 CRC 或外層校驗不符');
    if(p.syncMode==='standard'&&portable||p.syncMode==='portasplit'&&!portable)return reject('請求 SYNC 與設定不符');
    let reply;
    const changes=[];
    if(kind==='caps'||kind==='caps2'){
      if(!p.capabilities)return reject('已停用能力查詢回覆');
      reply=capabilities(p,kind==='caps2',portable);
    }else if(kind==='energy'){
      if(p.energyMode!=='bcd')return reject('未啟用第 4 組 BCD 累計能耗模擬');
      reply=energy(this.service(11).raw);
    }else{
      if(kind==='write'){
        const d=body(b),values=decodeState(d,portable),error=validateWrite(d,portable,values);
        if(error)return reject(error);
        for(const [id,after] of values){
          const s=this.service(id);
          if(after!==s.raw)changes.push({id,before:s.raw,after});
        }
        for(const {id,after} of changes)this.service(id).raw=after;
      }
      reply=status(this,b);
    }
    return {accepted:true,responses:[frame(reply,b[9],b[8],true)],changes,reason:decodeMidea(b)+' · 已回覆'};
  }
}

function shortcuts(p){
  const port=p.syncMode==='portasplit';
  const query=(d,proto=0)=>frame(d,3,proto,port);
  const read=id=>query(port?[0x41,0x21,0,255,3,255,0,2,0,0,0,id]:
    [0x41,0x81,0,255,3,255,0,2,...Array(12).fill(0),3,id]);
  function write(power,swing,fan=60){
    const d=Array(24).fill(0);
    d[0]=0x40;d[1]=2|power;d[2]=0x58;d[3]=fan;d[4]=d[5]=127;d[7]=0x30|swing;
    d[18]=12;
    if(port){d[6]=0xf0;d[19]=128;d[21]=10;d[23]=3;}
    return frame(d,2,port?2:0,port);
  }
  const caps=p.capabilities?[
    ['B5 能力 1',query([0xb5,1,port?0:0x11],port?3:0)],
    ['B5 能力 2',query([0xb5,1,1,port?1:0],port?3:0)]
  ]:[];
  const power=p.energyMode==='bcd'?[['C1 累計能耗',query([0x41,0x21,1,0x44,...Array(17).fill(0),4,5])]]:[];
  return {read,write,caps,power};
}
export function mideaQuick(p=MIDEA_PROFILE){
  const {read,write,caps,power}=shortcuts(p);
  return [...caps,['查詢狀態',read(1)],['冷房 24.5°C 上下擺風',write(1,12)],
    ['自動風速',write(1,0,102)],['關機',write(0,0)],...power];
}
export function mideaDemo(p=MIDEA_PROFILE){
  const {read,write,caps,power}=shortcuts(p);
  return [...caps.map(x=>x[1]),read(1),read(2),write(1,12),read(4),...power.map(x=>x[1])];
}
export function inspectMidea(input){
  const b=Array.from(input),d=body(b),fields=[],warnings=[],valid=checkMidea(b);
  const expected=b.length>=2?checksumMidea(b.slice(1,-1)):null,actual=b.at(-1);
  const expectedCRC=b.length>=13?crcMidea(d):null,actualCRC=b.at(-2);
  const checksum={algorithm:'CRC-8/MAXIM + −SUM8',valid,expected,actual,expectedCRC,actualCRC};
  const add=(offset,n,label,value)=>{
    const bytes=b.slice(offset,offset+n);
    if(bytes.length)fields.push({offset,length:bytes.length,raw:hex(bytes),label,value:String(value)});
  };
  let summary='美的 Midea · ';
  add(0,1,'起始碼','AA');add(1,1,'LEN',b[1]+' + 1，實際 '+b.length);
  add(2,1,'設備類型','AC 空調');
  add(3,1,'SYNC',b[3]===0?'00（回覆或零同步請求）':b[3]===(b[1]^0xac)?'LEN XOR AC':'未收錄');
  add(4,4,'保留位','保留原始值');add(8,1,'協議版本',b[8]);
  add(9,1,'類型',({2:'控制',3:'查詢'})[b[9]]??'未收錄');
  // Passive analysis still shows rejected control fields and the reason.
  const kind=valid?requestKind(b):null,req=kind!==null,res=isMideaResponse(b);
  if(!valid){
    summary+='封包無效';
    if(expectedCRC!==null&&actualCRC!==expectedCRC)warnings.push('資料 CRC-8 不符');
    if(actual!==expected)warnings.push('外層校驗不符');
    if(!warnings.length)warnings.push('起始碼、長度、設備類型或 SYNC 不符');
  }else if(!req&&!res){
    summary+='未支援的資料';warnings.push('命令、類型或資料長度未收錄，不作狀態更新');
  }else if(d[0]===0xb5){
    summary+='B5 能力'+(req?kind==='caps2'?'查詢 2':'查詢 1':'回覆');
    if(res)for(const {at,n,id} of parseCaps(d)){
      add(10+at,n+3,'0x'+hexWord(id)+' '+(capLabels[id]??'未映射能力'),hex(d.slice(at+3,at+3+n)));
    }
  }else if(d[0]===0x41){
    summary+=kind==='energy'?'41 21 能耗查詢（第 4 組）':kind==='short'?'41 21 PortaSplit 短狀態查詢':'41 81 狀態查詢';
  }else if(d[0]===0xc1){
    summary+='C1 第 4 組能耗回覆';
    const digits=hex(d.slice(4,8)).replaceAll(' ','');
    if(/^\d{8}$/.test(digits)){
      const value=(Number(digits)/100).toFixed(2)+' kWh';
      add(14,4,'累計能耗（假設 BCD）',value);summary+=' · BCD '+value;
      warnings.push('僅在機型使用 BCD 時適用，無法單靠封包排除二進位編碼');
    }else{
      add(14,4,'累計能耗原碼',digits);warnings.push('資料不是有效 BCD，未換算 kWh');
    }
  }else{
    const port=req&&b[3]===0,values=decodeState(d,port);
    const error=req&&validateWrite(d,port,values);
    if(error)warnings.push(error);
    const offsets=[1,2,3,2,7,11,12,9,8,10,port?22:21,4,9],labels=[];
    summary+=req?'40 控制':'C0 狀態回覆';
    for(const [id,raw] of values){
      if(offsets[id]>=d.length)continue;
      const s=MIDEA_PROFILE.services[id];
      const val=displayMideaValue(s,raw);
      if(!req&&validateMideaValue(s,raw)&&![5,6].includes(id))warnings.push(s.name+' 超出模擬範圍');
      add(10+offsets[id],1,s.name,val);
      if(id<2||id===3)labels.push(val);
    }
    if(req)add(11,1,'本次命令提示音',d[1]&64?'啟用':'停用');
    const alt=req?18:13;
    if(d[alt]&31)add(10+alt,1,'延伸目標溫度整數',(d[alt]&31)+12+' °C');
    summary+=' · '+labels.join('／');
  }
  if(d.length)add(10,d.length,'原始資料區',hex(d));
  if(expectedCRC!==null){
    add(b.length-2,1,'CRC-8/MAXIM','收到 '+hex([actualCRC])+'，計算 '+hex([expectedCRC]));
    add(b.length-1,1,'外層校驗','收到 '+hex([actual])+'，計算 '+hex([expected]));
  }
  return {summary,fields,warnings,checksum};
}
export const decodeMidea=b=>inspectMidea(b).summary;

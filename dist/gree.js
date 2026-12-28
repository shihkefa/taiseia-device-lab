// Gree indoor-unit simulator. Absolute wire offsets include the two 7E bytes.
// The maxrd / CS532AX differences and simulated defaults are in docs/gree.md.
import {hex} from './protocol.js?v=1.5.6';

const VARIANTS={
  maxrd:{request:0x2f,report:0x2f,model:'GRJWB04-J / CS532AE'},
  cs532ax:{request:0x2c,report:0x2f,model:'CS532AX · 2F'},
  cs532ax31:{request:0x2c,report:0x31,model:'CS532AX · 31'}
};
const ON_OFF={0:'關閉',1:'開啟'};
const field=(id,command,name,raw,min,max,extra={})=>({
  id,name,command,raw,min,max,scale:1,unit:'',enum:null,signed:false,enabled:true,writable:true,
  confidence:'格力 UART · 參考開源實作',rangeBasis:'欄位編號含 7E 7E，使用十進位偏移。實機支援程度依機型而異。',...extra
});
const toggle=(id,command,name,raw=0)=>field(id,command,name,raw,0,1,{enum:ON_OFF});
export const GREE_PROFILE={
  schema:1,protocol:'gree',saId:'gree',name:'格力空調（Gree）',brand:'Gree',model:VARIANTS.maxrd.model,
  variant:'maxrd',tempCodec:'offset40',replyDelay:0,confidence:'4800 8E1 · 格力模組介面 · 待實機驗證',
  services:[
    toggle(0,'B8.7','電源'),
    field(1,'B8.6–4','運轉模式',1,0,4,{enum:{0:'自動',1:'冷房',2:'除濕',3:'送風',4:'暖房'}}),
    field(2,'B8.1–0 / B10.0','風速',0,0,4,{enum:{0:'自動',1:'低',2:'中',3:'高',4:'強力'}}),
    field(3,'B9.7–4','目標溫度',26,16,30,{unit:'°C'}),
    field(4,'B46','回風溫度',54,0,120,{scale:0.5,step:1,unit:'°C',writable:false}),
    field(5,'B12.7–4','上下風向',0,0,11,{enum:{0:'停止',1:'全幅擺風',2:'固定最上',3:'固定中上',4:'固定中間',5:'固定中下',6:'固定最下',7:'下方擺風',8:'中下擺風',9:'中央擺風',10:'中上擺風',11:'上方擺風'}}),
    field(6,'B12.2–0','左右風向',0,0,6,{enum:{0:'停止',1:'全幅擺風',2:'固定最左',3:'固定中左',4:'固定中間',5:'固定中右',6:'固定最右'}}),
    toggle(7,'B10.1','面板燈',1),
    field(8,'B13.5–4','面板顯示',0,0,3,{enum:{0:'自動',1:'設定溫度',2:'室內溫度',3:'室外溫度'}}),
    field(9,'B11.7','顯示單位',0,0,1,{enum:{0:'攝氏',1:'華氏'}}),
    toggle(10,'B4.2 / B10.2','電漿淨化'),
    toggle(11,'B8.3','睡眠'),
    toggle(12,'B10.3','X-FAN 乾燥'),
    toggle(13,'B15.6','節能')
  ]
};

export function validateGreeValue(s,raw){
  if(!Number.isInteger(raw)||raw<s.min||raw>s.max||(s.enum&&!Object.hasOwn(s.enum,raw)))return s.name+' 數值無效';
  if(s.id===4&&s.step===1&&raw%2)return 'raw − 40 僅支援整數回風溫度';
  return null;
}
export function displayGreeValue(s,raw){
  return s.enum?.[raw]??String(raw*s.scale)+(s.unit?' '+s.unit:'');
}
export function validateGreeProfile(profile){
  const p=structuredClone(GREE_PROFILE);
  if(!profile||profile.protocol!=='gree'||profile.saId!=='gree'||profile.schema!==1||
    !Number.isInteger(profile.replyDelay)||profile.replyDelay<0||profile.replyDelay>2000||
    typeof profile.variant!=='string'||!Object.hasOwn(VARIANTS,profile.variant)||
    !['offset40','half16'].includes(profile.tempCodec)||!Array.isArray(profile.services)||
    profile.services.length!==p.services.length)throw Error('格力設定檔、機型、溫度編碼或回覆延遲無效');
  p.variant=profile.variant;p.model=VARIANTS[p.variant].model;
  p.tempCodec=profile.tempCodec;p.replyDelay=profile.replyDelay;
  if(p.tempCodec==='half16')p.services[4].step=0.5;
  for(const s of p.services){
    const entries=profile.services.filter(entry=>entry?.id===s.id);
    if(entries.length!==1||entries[0].enabled!==true)throw Error('格力功能設定無效 · '+s.name);
    const error=validateGreeValue(s,entries[0].raw);
    if(error)throw Error(error);
    s.raw=entries[0].raw;
  }
  return p;
}

// Caller supplies LEN through the last payload byte, excluding 7E 7E and SUM.
export const checksumGree=body=>body.reduce((sum,v)=>sum+v,0)&255;
function frame(command,data){
  const body=[data.length+2,command,...data];
  return Uint8Array.from([0x7e,0x7e,...body,checksumGree(body)]);
}
export function checkGree(b){
  return b.length>=5&&b[0]===0x7e&&b[1]===0x7e&&b.length===b[2]+3&&
    b.every(v=>Number.isInteger(v)&&v>=0&&v<=255)&&b.at(-1)===checksumGree(b.slice(2,-1));
}

// Exact documented CS532AX startup probes. Do not acknowledge unknown pings.
const startup=frame(2,[0,0,0,0,0,0,1,0,0x28,0x1e,0x19,0x23,0x23,0]);
const startupReply=frame(0x32,[0]);
const identify=frame(4,[7,0,0]);
const identifyReply=frame(0x44,[1,0,1,...Array(20).fill(0),1]);
const polls=[[0,0x80,0x7e],[0,0,0x7e],[1,0,0],[1,0,0x7e]].map(
  ([first,a,b])=>frame(3,[first,...Array(9).fill(0),a,b]));
const same=(a,b)=>a.length===b.length&&a.every((n,i)=>n===b[i]);
function kindOf(b){
  if(!checkGree(b))return null;
  if(b[3]===0x01&&(b[2]===0x2f||b[2]===0x2c)){
    if(!(b[11]&2)||(b[2]===0x2f?b[43]!==2:![0,2].includes(b[43])))return null;
    if(b[7]===0xaf)return b[15]&8?null:'write';
    if(b[7]!==0)return null;
    return b[2]===0x2c||b[15]&8?'read':'clear';
  }
  if(b[3]===0x31&&(b[2]===0x2f||b[2]===0x31))return 'report';
  if(same(b,startup))return 'startup';
  if(same(b,identify))return 'identify';
  if(polls.some(p=>same(b,p)))return 'poll';
  if(same(b,startupReply))return 'startupReply';
  if(same(b,identifyReply))return 'identifyReply';
  return null;
}
const requests=['read','write','clear','startup','identify','poll'];
export function isGreeRequest(b){
  const kind=kindOf(b);
  return requests.includes(kind)&&(kind!=='write'||!invalidWrite(unpack(b),b));
}
export function isGreeResponse(b){
  const kind=kindOf(b);
  return kind==='report'?!invalidWrite(unpack(b),b):kind==='startupReply'||kind==='identifyReply';
}

function unpack(b){
  // The sensor at byte 46 belongs to reports only. In a 2C request it is SUM.
  return [
    b[8]>>7,(b[8]>>4)&7,b[10]&1?4:b[8]&3,16+(b[9]>>4),null,
    b[12]>>4,b[12]&7,(b[10]>>1)&1,(b[13]>>4)&3,b[11]>>7,
    ((b[4]|b[10])>>2)&1,(b[8]>>3)&1,(b[10]>>3)&1,(b[15]>>6)&1
  ];
}
function invalidWrite(values,b){
  if((b[11]&0x40)&&[20,25,30].includes(values[3]))return '目標溫度與 TEMREC 修正位不符';
  for(const s of GREE_PROFILE.services){
    if(!s.writable)continue;
    const error=validateGreeValue(s,values[s.id]);
    if(error)return error;
  }
  return null;
}
function stateFrame(profile,kind,values,temrec=false){
  const report=kind==='report',variant=VARIANTS[profile.variant];
  const len=report?variant.report:variant.request;
  const d=new Uint8Array(len-2);
  const [power,mode,fan,temp,room,vertical,horizontal,light,display,unit,plasma,sleep,xfan,save]=values;
  d[0]=plasma<<2;
  if(report&&power)d[2]=0x40;
  d[3]=kind==='write'?0xaf:0;
  d[4]=(power<<7)|(mode<<4)|(sleep<<3)|(fan===4?0:fan);
  d[5]=(temp-16)<<4;
  d[6]=(xfan<<3)|(plasma<<2)|(light<<1)|Number(fan===4);
  d[7]=2|(unit<<7)|(Number(temrec)<<6);
  d[8]=(vertical<<4)|horizontal;
  d[9]=display<<4;
  d[11]=(save<<6)|(kind==='read'&&len===0x2f?8:0);
  if(report){
    d[42]=profile.tempCodec==='half16'?room+16:room/2+40;
  }else{
    d[39]=2;
  }
  return frame(report?0x31:1,d);
}

export class GreeEngine{
  constructor(profile=GREE_PROFILE){
    this.profile=validateGreeProfile(profile);
    this.temrecAt=null;
  }
  get services(){return this.profile.services;}
  service(id){return this.services.find(s=>s.id===id);}
  value(id){return this.service(id)?.raw;}
  handle(bytes){
    const kind=kindOf(bytes),changes=[];
    const reject=reason=>({accepted:false,responses:[],changes:[],reason:'格力 · '+reason});
    if(!requests.includes(kind))return reject('命令、長度、更新旗標或校驗不符');
    if(kind==='write'){
      const values=unpack(bytes),error=invalidWrite(values,bytes);
      if(error)return reject(error);
      // One AF applies the entire set atomically. A subsequent clear never
      // reapplies stale values, even if the virtual remote changed the unit.
      for(const s of this.services){
        const after=values[s.id];
        if(s.writable&&s.raw!==after)changes.push({id:s.id,before:s.raw,after});
      }
      for(const change of changes)this.service(change.id).raw=change.after;
      this.temrecAt=bytes[11]&0x40?values[3]:null;
    }
    // The published 0E ping maps to 2F even for units with longer 31 reports.
    const reportProfile=kind==='poll'?{...this.profile,variant:'cs532ax'}:this.profile;
    const reply=kind==='startup'?startupReply.slice():kind==='identify'?identifyReply.slice():
      stateFrame(reportProfile,'report',this.services.map(s=>s.raw),this.temrecAt===this.value(3));
    return {accepted:true,responses:[reply],changes,reason:decodeGree(bytes)+' · 已回覆'};
  }
}

const actions={
  read:'狀態查詢',clear:'清除更新旗標',write:'寫入設定',report:'室內機狀態',
  startup:'啟動探測',startupReply:'啟動回覆',identify:'模組探測',identifyReply:'模組探測回覆',poll:'狀態輪詢'
};
export function inspectGree(input,profile=GREE_PROFILE){
  const b=Array.from(input),fields=[],warnings=[],kind=kindOf(b);
  const expected=b.length>=5?checksumGree(b.slice(2,-1)):null,actual=b.at(-1)??null;
  const checksum={valid:checkGree(b),algorithm:'SUM8（LEN 至資料末位）',expected,actual};
  const add=(offset,length,label,value)=>{
    const raw=b.slice(offset,offset+length);
    if(raw.length)fields.push({offset,length:raw.length,raw:hex(raw),label,value:String(value)});
  };
  let summary='格力 Gree · '+(actions[kind]??'未辨識封包');
  add(0,2,'同步碼','7E 7E');add(2,1,'LEN',b[2]+' bytes（含命令及校驗）');
  add(3,1,'命令',actions[kind]??'未支援');
  if(!checksum.valid)warnings.push('同步碼、長度或 SUM8 校驗不符');
  else if(!kind)warnings.push('未支援此命令、機型長度或更新旗標，模擬器不回覆');
  if(['read','clear','write','report'].includes(kind)){
    const values=unpack(b),report=kind==='report',state=report||kind==='write';
    if(!report){
      add(7,1,'更新動作',kind==='write'?'AF · 套用設定':kind==='clear'?'00 · 僅清除':'00 · 不改變狀態');
      if(b[2]===0x2f){
        add(15,1,'不更新旗標',b[15]&8?'開啟':'關閉');
        add(44,1,'本次命令音',b[44]&1?'靜音':'未要求靜音');
      }
    }
    if(state){
      const error=invalidWrite(values,b);
      if(error)warnings.push(error+(report?'，狀態值待核對':'，整批設定不套用'));
    }
    const offsets=[8,8,8,9,46,12,12,10,13,11,10,8,10,15];
    const text=id=>GREE_PROFILE.services[id].enum?.[values[id]]??(id===3?values[id]+' °C':'未定義 ('+values[id]+')');
    if(state){
      summary+=' · '+text(0)+'／'+text(1)+'／'+text(2)+'／'+text(3);
      for(const s of GREE_PROFILE.services){
        if(s.id===4)continue;
        add(offsets[s.id],1,s.name,text(s.id));
      }
      if(values[2]===4)add(10,1,'強力運轉','已設定強力位元，優先於一般風速');
      if(values[9]||b[11]&0x40){
        // maxrd's Temrec0/1 tables represent the two Fahrenheit values
        // rounding to a single nominal Celsius setting where available.
        const fahrenheit=Math.ceil((values[3]-0.5)*1.8+32)+((b[11]>>6)&1);
        add(11,1,'TEMREC',((b[11]>>6)&1)+' · '+fahrenheit+' °F（maxrd 對照）');
      }
      if(report){
        const a=b[46]-40,h=(b[46]-16)/2,half=profile?.tempCodec==='half16';
        add(46,1,'回風溫度',(half?h:a)+' °C');
        add(46,1,'回風編碼',half?'(raw − 16) / 2，另依 raw − 40 為 '+a+' °C':'raw − 40，另依 (raw − 16) / 2 為 '+h+' °C');
      }
    }else{
      add(8,6,'設定區','僅供參考，室內機維持原狀');
    }
  }
  if(b.length>=5)add(b.length-1,1,'SUM8','收到 '+hex([actual])+'，計算 '+hex([expected]));
  fields.sort((a,b)=>a.offset-b.offset);
  return {summary,fields,warnings,checksum};
}
export const decodeGree=(b,profile)=>inspectGree(b,profile).summary;

export function greeQuick(profile=GREE_PROFILE){
  const p=validateGreeProfile(profile),values=p.services.map(s=>s.raw);
  const make=(kind,overrides={})=>stateFrame(p,kind,Object.assign([...values],overrides));
  const cold={0:1,1:1,2:0,3:24,5:1,6:1};
  const commands=[
    ['查詢狀態',make('read')],
    ['冷房 24°C 雙向擺風',make('write',cold)],
    [p.variant==='maxrd'?'清除更新旗標':'取消 AF 更新',make('clear',cold)],
    ['關機',make('write',{0:0})],
    ['暖房 26°C',make('write',{0:1,1:4,3:26})],
    ['除濕低風',make('write',{0:1,1:2,2:1})],
    ['送風高速',make('write',{0:1,1:3,2:3})],
    ['自動運轉',make('write',{0:1,1:0,2:0})]
  ];
  if(p.variant!=='maxrd')commands.push(['啟動探測',startup.slice()],['模組探測',identify.slice()],['輪詢',polls[0].slice()]);
  return commands;
}
export function greeDemo(profile=GREE_PROFILE){
  const [[,query],[,set],[,clear]]=greeQuick(profile);
  return [query,query.slice(),set,clear,query.slice()];
}

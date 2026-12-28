// Exercise all 256 one-byte prefixes, then every proper nonempty prefix of
// each sample request. Test a single read and USB fragmentation (1 ms/byte).
// The first check models the idle timer. The second allows resynchronization.
import {DiscoveryParser,isTaiRequest,isS21Request} from '../dist/discovery.js';
import {frame} from '../dist/protocol.js';
import {frameS21} from '../dist/s21.js';
import {connectCN105,queryCN105,sampleSetCN105} from '../dist/cn105.js';
import {connectX50A,queryX50A,sampleSetX50A,sampleFanX50A} from '../dist/x50a.js';
import {initFujitsu,readFujitsu,writeFujitsu,FUJITSU_GROUPS} from '../dist/fujitsu.js';
import {greeDemo,greeQuick,GREE_PROFILE} from '../dist/gree.js';
import {mideaDemo,MIDEA_PROFILE} from '../dist/midea.js';
const sources={
 taiseia:[frame(0,0,65535),frame(0,8,65535),frame(1,0,65535),frame(1,128,1),frame(4,0,65535),frame(0,7,65535),frame(1,131,25),frame(0,4,65535)],
 s21:[frameS21("F1"),frameS21("RH"),frameS21("D2",[48]),frameS21("D1",[49,51,80,65]),frameS21('M')],
 cn105:[connectCN105(),queryCN105(2),sampleSetCN105(),queryCN105(3),queryCN105(6)],
 x50a:[connectX50A(),queryX50A(0xba),queryX50A(0xcb),queryX50A(0xca),sampleSetX50A(),sampleFanX50A()],
 fujitsu:[initFujitsu(),initFujitsu(2),readFujitsu([0x1001]),writeFujitsu([[0x1000,1]]),readFujitsu(FUJITSU_GROUPS.A),readFujitsu(FUJITSU_GROUPS.C)],
 gree:[...greeQuick({...GREE_PROFILE,variant:'cs532ax31'}).map(x=>x[1]),...greeDemo().slice(1,4)],
 midea:[...mideaDemo(),...mideaDemo({...MIDEA_PROFILE,syncMode:'portasplit',capabilities:false})]
};
const sets=Object.entries(sources).flatMap(([n,array])=>array.map((b,i)=>({b,n,id:n+i})));
import {isCN105DiscoveryRequest,isX50ADiscoveryRequest} from '../dist/discovery.js';
import {isMideaRequest} from '../dist/midea.js';
import {isGreeRequest} from '../dist/gree.js';
import {isFujitsuRequest} from '../dist/fujitsu.js';
const valid={taiseia:isTaiRequest,s21:isS21Request,cn105:isCN105DiscoveryRequest,x50a:isX50ADiscoveryRequest,midea:isMideaRequest,gree:isGreeRequest,fujitsu:isFujitsuRequest};

const totals={cases:0,recoveredOnIdle:0,wrong:0,missed:0,extra:0};
function check(target,bytes,prefix,fragmented){
  const parser=new DiscoveryParser();
  const events=fragmented?bytes.flatMap((b,i)=>parser.pushSerial([b],i)):parser.pushSerial(bytes,0);
  const last=fragmented?bytes.length-1:0;
  events.push(...parser.expire(last+16));
  const waiting=parser.protocol==='auto';
  events.push(...parser.expire(last+65));
  const requests=events.filter(e=>e.type==='frame'&&valid[e.protocol](e.bytes));
  const error=parser.protocol!==target.n||requests.some(e=>e.protocol!==target.n)?'wrong':
    !requests.some(e=>e.bytes.length===target.b.length&&e.bytes.every((b,i)=>b===target.b[i]))?'missed':
    requests.length!==1?'extra':null;
  totals.cases++;
  if(error){
    if(++totals[error]<=3)console.error({error,prefix,target:target.id,fragmented,protocol:parser.protocol});
    process.exitCode=1;
  }else if(waiting)totals.recoveredOnIdle++;
}
for(const t of sets){
  for(let n=0;n<=255;n++)for(const f of [false,true])check(t,[n,...t.b],n,f);
  for(const pre of sets)for(let cut=1;cut<pre.b.length;cut++)for(const f of [false,true]){
    check(t,[...pre.b.slice(0,cut),...t.b],pre.id+'@'+cut,f);
  }
}
console.log({families:Object.keys(sources).length,samples:sets.length,...totals});

let corrupt=0,pairs=0;
for(const t of sets){
  for(let pos=0;pos<t.b.length;pos++)for(let mask=1;mask<256;mask*=2){
    const q=t.b.slice();q[pos]^=mask;
    const p=new DiscoveryParser();
    const events=[...p.pushSerial(q,0),...p.expire(16),...p.expire(100),...p.expire(330)];
    if(p.protocol!=='auto'||events.some(e=>e.type==='frame'&&valid[e.protocol](e.bytes))){
      throw Error('Corrupt request accepted '+t.id+' byte '+pos+' mask '+mask);
    }
    corrupt++;
  }
  for(const s of sets.filter(s=>s.n===t.n)){
    const p=new DiscoveryParser();
    const events=[...p.pushSerial([...t.b,...s.b],0),...p.expire(16),...p.expire(101)];
    const frames=events.filter(e=>e.type==='frame');
    if(frames.length!==2||[t,s].some(({n,b},i)=>n!==frames[i].protocol||
      b.length!==frames[i].bytes.length||!b.every((v,j)=>frames[i].bytes[j]===v))){
      throw Error('Consecutive frames changed '+t.id+' '+s.id);
    }
    pairs++;
  }
}
console.log({rejectedBitErrors:corrupt,consecutivePairs:pairs});

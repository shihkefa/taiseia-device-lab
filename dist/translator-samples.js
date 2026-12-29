// Synthetic examples, not hardware captures. Each TaiSEIA SA has its own IDs.
import {frame,hex} from './protocol.js?v=1.6.0';
import {FujitsuEngine,FUJITSU_GROUPS,initFujitsu,readFujitsu,writeFujitsu} from './fujitsu.js?v=1.6.0';

import {GreeEngine,greeDemo} from './gree.js?v=1.6.0';
import {MideaEngine,mideaDemo} from './midea.js?v=1.6.0';

export function airTranslationSample(protocol){
  if(!['gree','midea'].includes(protocol))throw Error('未支援的範例');
  const unit=protocol==='gree'?new GreeEngine():new MideaEngine();
  return exchangeSample(unit,protocol==='gree'?greeDemo():mideaDemo());
}

// Use a fresh virtual unit, isolated from the working simulator and the port.
export function fujitsuTranslationSample(){
  const unit=new FujitsuEngine();
  const {init1,init2,init3,A,B,C}=FUJITSU_GROUPS;
  const settings=[[0x1000,1],[0x1001,1],[0x1002,245],[0x1003,8]];
  const requests=[
    initFujitsu(1),initFujitsu(2),
    readFujitsu(init1),readFujitsu(init2),readFujitsu(init3),
    readFujitsu(A),writeFujitsu(settings),readFujitsu(settings.map(([address])=>address)),
    readFujitsu(B),readFujitsu(C)
  ];
  return exchangeSample(unit,requests);
}
function exchangeSample(unit,requests){
  const rows=requests.flatMap(request=>[
    'RX: '+hex(request),...unit.handle(request).responses.map(reply=>'TX: '+hex(reply))
  ]);
  return {text:rows.join('\n'),count:rows.length};
}
const examples={
  1:{name:'空調',read:[3,26],write:[0,1],status:[[0,1],[3,26],[4,28],[36,23]]},
  3:{name:'洗衣機',read:[2,10],write:[0,1],status:[[0,1],[2,10],[26,23],[30,123]]},
  4:{name:'除濕機',read:[3,55],write:[3,55],status:[[0,1],[3,55],[6,27],[7,65]]},
  8:{name:'空氣清淨機',read:[1,3],write:[8,1],status:[[0,1],[1,3],[8,1],[13,120]]},
  14:{name:'全熱交換器',read:[21,1],write:[21,1],status:[[0,1],[1,3],[21,1],[22,2]]},
  15:{name:'電風扇',read:[2,5],write:[5,1],status:[[0,1],[2,5],[5,1],[11,60]]},
};
export function taiTranslationSample(deviceId=1){
  const id=Object.hasOwn(examples,deviceId)?Number(deviceId):1,s=examples[id];
  const request=frame(id,s.write[0]|128,s.write[1]);
  const rows=[
    ['RX',frame(0,4,65535)],['TX',frame(0,4,id)],
    ['RX',frame(id,s.read[0],65535)],['TX',frame(id,...s.read)],
    ['RX',request],['TX',request],
    ['TX',frame(0,8,s.status.flatMap(([sid,raw])=>[sid,raw>>>8,raw&255]))]
  ];
  return {deviceId:id,name:s.name,text:rows.map(([direction,b])=>direction+': '+hex(b)).join('\n')};
}

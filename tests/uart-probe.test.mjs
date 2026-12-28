import test from 'node:test';
import assert from 'node:assert/strict';
import {FujitsuEngine,initFujitsu,readFujitsu} from '../dist/fujitsu.js';
import {count,newProbe,describe} from '../dist/uart-probe.js';
test('ESPHome 兩次握手與後續讀取',()=>{
 const p=newProbe({usbVendorId:0x1a86,usbProductId:0x7523}),e=new FujitsuEngine();
 for(const bytes of [initFujitsu(1),initFujitsu(2),readFujitsu([0x1000])]){
  const r={source:'串口',protocol:'fujitsu',direction:'RX',bytes,checksumValid:true};
  count(p,{...r,kind:'chunk'});count(p,{...r,source:'離線'});count(p,r);
  const result=e.handle(bytes);assert.ok(result.accepted);
  count(p,{...r,direction:'TX',bytes:result.responses[0]});
 }
 assert.deepEqual(p.counts,[1,1,1,1]);assert.equal(p.poll,1);assert.match(describe(p),/已觀察到/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {Capture,PacketWindow} from '../dist/capture.js';

test('packet log only filters new records and can catch up after a long pause',()=>{
  const capture=new Capture(),window=new PacketWindow();
  let checked=0;
  const accept=r=>{checked++;return r.direction==='TX';};
  function add(n){
    for(let i=0;i<n;i++)capture.add({kind:'frame',direction:i%2?'TX':'RX',bytes:[0x03]});
  }
  function update(){
    const result=window.update(capture.records,'TX',accept);
    const matches=capture.records.filter(r=>r.direction==='TX');
    assert.deepEqual(result.rows,matches.slice(-600));
    assert.equal(result.overflow,matches.length>600);
    return result;
  }
  add(5000);
  assert.equal(update().reset,true);
  assert.equal(checked,5000);
  add(2);
  assert.equal(update().reset,false);
  assert.equal(checked,5002);
  update();
  assert.equal(checked,5002);
  add(5100);
  assert.equal(update().reset,true);
  assert.equal(checked,10002);
  assert.equal(capture.records.length,5000);
  assert.equal(capture.dropped,5102);
  assert.deepEqual(capture.counts,{RX:5051,TX:5051,error:0});
});

test('packet log search, direction changes, clear and sparse capture evictions match a full scan',()=>{
  const capture=new Capture(20),window=new PacketWindow(5);
  const modes={all:()=>true,error:r=>r.error,query:r=>r.description.includes('A'),raw:r=>r.kind==='chunk'};
  for(let i=0;i<300;i++){
    if(i===180)capture.clear();
    const mode=Object.keys(modes)[Math.floor(i/35)%4],filter=modes[mode];
    capture.add({kind:i%3===0?'chunk':'frame',description:i%5===0?'A':'B',error:i<50||i%21===0});
    const matches=capture.records.filter(filter);
    const result=window.update(capture.records,mode,filter);
    assert.deepEqual(result.rows,matches.slice(-5));
    assert.equal(result.overflow,matches.length>5);
  }
  capture.clear();
  assert.deepEqual(window.update(capture.records,'all',modes.all),{reset:true,rows:[],overflow:false});
});

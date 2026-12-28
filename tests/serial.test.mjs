import test from 'node:test';
import assert from 'node:assert/strict';
import {SerialTransport} from '../dist/serial.js';
function fake(){let source;const writes=[];const port={readable:null,writable:null,async open(){this.readable=new ReadableStream({start(c){source=c;}});this.writable=new WritableStream({async write(bytes){await new Promise(r=>setTimeout(r,2));writes.push(Array.from(bytes));}});},async close(){assert.equal(this.readable.locked,false);assert.equal(this.writable.locked,false);this.readable=null;this.writable=null;},getInfo(){return {};}};return {port,writes,push:b=>source.enqueue(Uint8Array.from(b)),api:{async requestPort(){return port;},addEventListener(){},removeEventListener(){}}};}
test('a read resolving during disconnect is not delivered to the device engine',async()=>{let resolveRead;const seen=[];const reader={read:()=>new Promise(resolve=>{resolveRead=resolve;}),cancel:async()=>resolveRead({done:false,value:new Uint8Array([6,1,128,0,1,134])}),releaseLock(){}};const writer={async write(){},async abort(){},releaseLock(){}};const port={readable:{getReader:()=>reader},writable:{getWriter:()=>writer},async open(){},async close(){},getInfo(){return {};}};const serial={requestPort:async()=>port,addEventListener(){},removeEventListener(){}};const t=new SerialTransport({onData:b=>seen.push(b)});await t.connect({},serial);await t.disconnect();assert.equal(seen.length,0);});
test('writer queue preserves order and binary reader forwards chunks',async()=>{const f=fake(),seen=[],t=new SerialTransport({onData:b=>seen.push(Array.from(b))});await t.connect({baudRate:9600},f.api);f.push([6,0]);await Promise.all([t.send([1]),t.send([2]),t.send([3])]);assert.deepEqual(f.writes,[[1],[2],[3]]);assert.deepEqual(seen,[[6,0]]);await t.disconnect();assert.equal(t.connected,false);});
test('disconnect cancels delayed replies and old session never writes to new port',async()=>{const f=fake(),t=new SerialTransport();await t.connect({},f.api);const pending=t.send([7],1000);await Promise.resolve();await t.disconnect();assert.equal(await pending,false);assert.deepEqual(f.writes,[]);const f2=fake();await t.connect({},f2.api);await t.send([9]);assert.deepEqual(f2.writes,[[9]]);await t.disconnect();});
test('double connection is rejected and sending while disconnected fails',async()=>{const t=new SerialTransport(),f=fake();await assert.rejects(t.send([1]));await t.connect({},f.api);await assert.rejects(t.connect({},f.api));await t.disconnect();});

test('abandoning a candidate cancels its whole delayed queue without closing a shared UART', {timeout:1200}, async()=>{
  const f=fake(),t=new SerialTransport(),candidate=new AbortController(),callbacks=[];
  await t.connect({baudRate:9600},f.api);
  const stale=t.send([1],5000,()=>callbacks.push(1),candidate.signal);
  const queued=t.send([2],5000,()=>callbacks.push(2),candidate.signal);
  const current=t.send([3],0,()=>callbacks.push(3));
  await Promise.resolve();candidate.abort();
  assert.deepEqual(await Promise.all([stale,queued,current]),[false,false,true]);
  assert.deepEqual(callbacks,[3]);assert.deepEqual(f.writes,[[3]]);
  assert.equal(t.connected,true);await t.disconnect();
});

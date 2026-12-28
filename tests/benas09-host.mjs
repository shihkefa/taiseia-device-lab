// Run via python tests/benas09-host.py ../ref-fujitsu (see its --help).
// The only input to FujitsuEngine is the byte stream emitted by the compiled
// controller. The only reply sent back is the engine's actual response.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {FujitsuEngine, FUJITSU_GROUPS} from '../dist/fujitsu.js';

// A fresh Node process and controller run the whole suite for each route.
// The optional sample model covers requests only. Replies remain byte-level.
const sampler = process.argv.includes('--ch34024') ? await import('../dist/ch34024.js') : null;
const session = sampler && new sampler.Direct24();
console.log(session ? 'Experimental CH340 request sampling (no physical UART or reply encoding)'
                    : 'Ordinary Fujitsu 9600 8N1 host stream');
const engine = new FujitsuEngine();
const host = spawn(process.argv[2], [], {stdio:['pipe','pipe','inherit']});
const closed = once(host, 'close');
const output = createInterface({input:host.stdout, crlfDelay:Infinity})[Symbol.asyncIterator]();
let tx = 0, writes = 0, fields = 0;
const seen = new Set();
const register = (bytes, i) => bytes[i]*256 + bytes[i+1];
const label = id => 'register 0x' + id.toString(16);
async function receive() {
  const {value,done} = await output.next();
  assert.ok(!done, 'Controller exited early at exchange ' + tx);
  return JSON.parse(value);
}

function checkPacket(bytes, cmd) {
  assert.deepEqual(Array.from(bytes.slice(0,4)), [cmd,0,0,0]);
  assert.equal(bytes.length, bytes[4]+7);
  assert.equal(register(bytes, bytes.length-2), bytes.slice(0,-2).reduce((n,b)=>n-b,65535));
}

async function exchange(cmd, group, action='poll', value=0) {
  host.stdin.write(action + ' ' + value + '\n');
  const [ms,...data] = await receive();
  const request = Uint8Array.from(data);
  assert.equal(ms, ++tx * 400, 'Request time for ' + action);
  checkPacket(request, cmd);
  let input = request;
  if (session) {
    const context = 'CH340 request #' + tx + ' ' + action + ' ' + value + ' ' + Buffer.from(request).toString('hex');
    const row = session.match(sampler.sample24(request.slice()));
    assert.ok(row, 'Unrecognized ' + context);
    assert.deepEqual(row.bytes, request, 'Incorrectly identified ' + context);
    input = row.bytes;
  }
  const result = engine.handle(input);
  assert.ok(result.accepted, action + ' ' + value + ': ' + result.reason);
  assert.equal(result.responses.length, 1);
  const [reply] = result.responses;
  checkPacket(reply, cmd);
  assert.equal(reply[5], 1, 'Positive status required for request ' + tx);
  if (cmd !== 3) assert.equal(reply.length, 8, 'ACK');
  if (cmd === 2) {
    assert.equal(request[4], 4*group.length);
    assert.deepEqual(result.changes.map(({id,after})=>[id,after]), group);
    group.forEach(([id,raw], i) => {
      assert.equal(register(request,5+4*i), id);
      assert.equal(register(request,7+4*i), raw);
      assert.equal(engine.service(id).raw, raw, label(id));
    });
  } else if (cmd === 3) {
    assert.equal(request[4], 2*group.length);
    assert.equal(reply[4], 1+4*group.length);
    group.forEach((id,i) => {
      assert.equal(register(request,5+2*i), id);
      assert.equal(register(reply,6+4*i), id);
      assert.equal(register(reply,8+4*i), engine.value(id), label(id));
      seen.add(id);
    });
  }
  host.stdin.write(reply.length + ' ' + reply.join(' ') + '\n');
  const controller = new Map(await receive());
  assert.equal(controller.size, 70);
  if (cmd === 3) {
    for (const id of group) assert.equal(controller.get(id), engine.value(id), label(id));
  }
  return controller;
}

const read = group => exchange(3, FUJITSU_GROUPS[group]);
async function nextCycle() {
  await read('B');
  await read('C');
  const state = await read('A');
  for (const [id,raw] of state) assert.equal(raw, engine.value(id), label(id));
  return state;
}

async function set(action, value, entries) {
  await exchange(2, entries, action, value);
  const check = await exchange(3, entries.map(([id])=>id));
  for (const [id,raw] of entries) assert.equal(check.get(id), raw, action + ' readback');
  const later = await nextCycle();
  for (const [id,raw] of entries) assert.equal(later.get(id), raw, action + ' next poll');
  for (const [swing,position,direction] of [[0x1011,0x1010,0x10a0],[0x1023,0x1022,0x10a9]]) {
    assert.equal(later.get(direction), later.get(swing) ? 32 : later.get(position));
  }
  ++writes;
  fields += entries.length;
}

try {
  await exchange(0);
  await exchange(1);
  for (const g of ['init1','init2','init3','A']) await read(g);
  const initial = await nextCycle();
  assert.equal(seen.size,70);
  assert.equal(initial.get(0x0131),1);
  assert.equal(initial.get(0x0143),1);
  // Change both simulated sensors to prove subsequent polls use live state.
  engine.service(0x1033).raw = 5025 + 2350;
  engine.service(0x2020).raw = 5025 - 375;
  const changed = await nextCycle();
  assert.equal(changed.get(0x1033),7375);
  assert.equal(changed.get(0x2020),4650);
  console.log('PASS Init1/Init2, 3 discovery reads, A/B/C/A/B/C/A, 70 registers, live indoor/outdoor changes');

  await set('power',1,[[0x1000,1]]);
  for (const mode of [0,1,2,3,4]) await set('mode',mode,[[0x1001,mode]]);
  await set('temp',16,[[0x1002,160]]); // heat
  await set('mode',1,[[0x1001,1]]);
  for (const degrees of [18,24.5,30]) await set('temp',degrees,[[0x1002,10*degrees]]);
  for (const speed of [2,5,8,11,0]) await set('fan',speed,[[0x1003,speed]]);
  for (const value of [1,0,1]) {
    await set('vertical',value,[[0x1011,value]]);
    await set('horizontal',value,[[0x1023,value]]);
  }
  await set('positionV',4,[[0x1011,0],[0x1010,4]]);
  await set('positionH',6,[[0x1023,0],[0x1022,6]]);
  for (const [name,id] of [['economy',0x1100],['minimumHeat',0x1101],['human',0x1102],
                           ['saving',0x1108],['powerful',0x1120],['quiet',0x1121],['coilDry',0x1144]]) {
    for (const value of [1,0]) await set(name,value,[[id,value]]);
  }
  await set('power',0,[[0x1000,0]]);
  host.stdin.end();
  assert.deepEqual(await closed,[0,null]);
  console.log('PASS power, 5 modes, 4 temperatures, 5 fan speeds, both swings, 2 batch vane writes, 7 optional toggles');
  console.log('PASS',tx,'exchanges at 400 ms virtual intervals,',writes,'write ACKs + readbacks,',fields,'register writes, B/C/A after each write');
} finally {
  if (host.exitCode === null) host.kill();
}

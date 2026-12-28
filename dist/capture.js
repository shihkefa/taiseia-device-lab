export class Capture{
  constructor(limit=5000){this.limit=limit;this.records=[];this.nextId=1;this.dropped=0;this.counts={RX:0,TX:0,error:0};}
  add(record){const entry={id:this.nextId++,timestamp:new Date().toISOString(),monotonicMs:performance.now(),...record,bytes:Array.from(record.bytes||[])};if(entry.kind==='frame'&&entry.direction in this.counts)this.counts[entry.direction]++;if(entry.error)this.counts.error++;this.records.push(entry);if(this.records.length>this.limit){this.records.shift();this.dropped++;}return entry;}
  clear(){this.records=[];this.dropped=0;this.counts={RX:0,TX:0,error:0};}
  csv(){const columns=['id','timestamp','monotonicMs','direction','source','protocol','kind','profileRevision','hex','description','error','requestId','latencyMs'];const q=v=>'"'+String(v??'').replaceAll('"','""')+'"';return '\uFEFF'+[columns.join(','),...this.records.map(r=>columns.map(k=>q(k==='hex'?r.bytes.map(b=>b.toString(16).padStart(2,'0').toUpperCase()).join(' '):r[k])).join(','))].join('\r\n');}
}

// Capture assigns contiguous, increasing IDs, including across clear(). Filter
// only the new suffix on each paint. One extra match tracks the overflow label
// even when a very selective search loses an old result to the capture limit.
export class PacketWindow {
  constructor(limit=600) {
    this.limit=limit;
    this.tail=[];
    this.lastId=0;
  }
  update(records,key,accepts) {
    const oldest=records[0]?.id??0;
    const reset=this.key!==key||!oldest||this.lastId<oldest;
    this.key=key;
    this.tail=reset?[]:this.tail.filter(r=>r.id>=oldest);
    for(let i=reset?0:this.lastId-oldest+1;i<records.length;i++) {
      if(accepts(records[i]))this.tail.push(records[i]);
    }
    this.lastId=records.at(-1)?.id??0;
    this.tail=this.tail.slice(-this.limit-1);
    return {reset,rows:this.tail.slice(-this.limit),overflow:this.tail.length>this.limit};
  }
}

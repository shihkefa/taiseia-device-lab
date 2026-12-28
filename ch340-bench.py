"""Windows simulator fallback. No ESP32 USB, flash or network access."""
import argparse, collections, json, pathlib, subprocess, time
import serial
from serial.tools.list_ports import comports

def main():
    args=argparse.ArgumentParser()
    args.add_argument("--seconds",type=int,default=0)
    args.add_argument("--port",default="COM5",help="CH340 serial port (default COM5)")
    options=args.parse_args()
    limit=options.seconds
    device=options.port.upper()
    if not any(p.device.upper()==device and (p.vid,p.pid)==(0x1a86,0x7523) for p in comports()):
        raise SystemExit(f"{device} is not the expected CH340 (1A86:7523).")
    rows=json.loads(subprocess.check_output(["node","ch340-table.mjs"],cwd=pathlib.Path(__file__).resolve().parent))
    table={bytes(240 if c=="F" else 0 for c in row["sig"]):row for row in rows}
    print(f'TaiSEIA Lab | CH340 {device} | 48000 8N1 | Ctrl+C to stop')
    print('Only Init1 / Init2 / CAP / A / B. Unknown requests ignored. No writes to AC settings.')
    print('Default simulation: room 27 C / outdoor 31 C / target 26 C.')
    port=serial.Serial(None,48000,timeout=.003,write_timeout=.3)
    port.port=device
    port.dtr=port.rts=False
    counts=collections.Counter()
    start=last=time.monotonic()
    buf=bytearray()
    with port:
        while not limit or time.monotonic()-start<limit:
            chunk=port.read(port.in_waiting or 1)
            now=time.monotonic()
            if chunk:
                if len(buf)<257:buf.extend(chunk[:257-len(buf)])
                last=now
            elif buf and now-last>.018:
                row=table.get(bytes(buf))
                buf.clear()
                tag=row['name'] if row else 'unknown'
                if row:port.write(bytes(row['wire']))
                counts[tag]+=1
                print('%7.2fs %-8s %s'%(now-start,tag,dict(counts)),flush=True)
    print('Closed',device,dict(counts))
if __name__=='__main__':
    try:main()
    except KeyboardInterrupt:pass
    except serial.SerialException as e:raise SystemExit("Please release the serial port in your browser first. "+str(e))

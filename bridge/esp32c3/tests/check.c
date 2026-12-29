// Host-only protocol and timeout check. Compile with a C11 compiler.
#include "../main/bridge.h"
#include <assert.h>

int main(void) {
    bridge_t d={0};
    char frame[192];
    uint8_t tx[33], rx[33];
    assert(!strcmp(bridge_command(&d,"MHI1 HELLO",0),"MHI1 ID C3 1.0.0"));
    assert(!d.running);
    assert(!strcmp(bridge_command(&d,"MHI1 GO 01020730A50000",10),"MHI1 ERR HEX"));
    assert(!strcmp(bridge_command(&d,"MHI1 GO 0102073DA5000000",20),"MHI1 ERR RANGE"));
    assert(!d.running);
    assert(!strcmp(bridge_command(&d,"MHI1 GO 01020130A1000000",100),"MHI1 OK GO"));
    assert(d.running && d.active_length==20);
    mhi_status(&d.state,tx,20);
    assert(from_hex("AA0007000000FF0000800000FFFFFFFF0F04063F",20,rx));
    bridge_frame(&d,tx,rx,20,frame);
    assert(!strcmp(frame,"MHI1 F 1 01020130A1000000 6C8004898130A1000000000000000000000002CB AA0007000000FF0000800000FFFFFFFF0F04063F"));
    assert(d.active_length==33);
    mhi_status(&d.state,tx,33);
    assert(from_hex("AA00070000B1FF0000800000FFFFFFFF0F0406F00000000000000000FFFFFFFFE2",33,rx));
    rx[32]^=1;
    bridge_frame(&d,tx,rx,33,frame);
    assert(d.state.target==48);
    rx[32]^=1;
    bridge_frame(&d,tx,rx,33,frame);
    assert(d.state.target==49);
    assert(!strcmp(bridge_command(&d,"MHI1 SET 0201040730A5000000",200),"MHI1 OK SET"));
    assert(d.state.mode==4 && d.state.target==49 && d.state.fan==1);
    assert(!strcmp(bridge_command(&d,"MHI1 SET C001020730A5000014",300),"MHI1 OK SET"));
    assert(d.active_length==20);
    bridge_frame(&d,tx,rx,20,frame);
    assert(d.active_length==20);
    assert(!strcmp(bridge_command(&d,"MHI1 PING",1000),"MHI1 PONG RUN"));
    assert(!bridge_expire(&d,1000+WATCHDOG_US-1));
    assert(bridge_expire(&d,1000+WATCHDOG_US));
    assert(!d.running);
    assert(!strcmp(bridge_command(&d,"MHI1 PING",4000000),"MHI1 PONG IDLE"));
    assert(!strcmp(bridge_command(&d,"MHI1 GO 01020730A5000021",4100000),"MHI1 OK GO"));
    assert(d.active_length==33);
    assert(!strcmp(bridge_command(&d,"MHI1 STOP",4200000),"MHI1 OK STOP"));
    assert(!d.running);
    puts("PASS MHI1 USB, frames, masked updates, negotiation, watchdog and stop");
    return 0;
}

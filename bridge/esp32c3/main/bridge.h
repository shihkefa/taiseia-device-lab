// ASCII USB control protocol. All on-wire state fields are bytes, never floats.
#pragma once
#include "mhi.h"
#include <stdio.h>
#include <stddef.h>

#define MHI_VERSION "1.0.0"
#define FRAME_INTERVAL_US 100000
#define WATCHDOG_US 3000000
typedef struct {
    mhi_state_t state;
    unsigned active_length;
    bool running;
    uint32_t seq;
    int64_t deadline;
} bridge_t;

static inline int unhex(char x) {
    if (x >= '0' && x <= '9') return x - '0';
    if (x >= 'A' && x <= 'F') return x - 'A' + 10;
    return -1;
}
static inline void to_hex(const uint8_t *in, size_t n, char *out) {
    const char *d = "0123456789ABCDEF";
    for (size_t i = 0; i < n; ++i) {
        out[2*i] = d[in[i] >> 4];
        out[2*i+1] = d[in[i] & 15];
    }
    out[2*n] = 0;
}
static inline bool from_hex(const char *in, size_t n, uint8_t *out) {
    if (strlen(in) != 2*n) return false;
    for (size_t i = 0; i < n; ++i) {
        int hi = unhex(in[2*i]), lo = unhex(in[2*i+1]);
        if (hi < 0 || lo < 0) return false;
        out[i] = (uint8_t)(16*hi + lo);
    }
    return true;
}

static inline void state_bytes(mhi_state_t s, uint8_t b[8]) {
    b[0]=s.power; b[1]=s.mode; b[2]=s.fan; b[3]=s.target;
    b[4]=s.room; b[5]=s.vertical; b[6]=s.horizontal; b[7]=s.length;
}

static inline bool bridge_expire(bridge_t *d, int64_t now) {
    if (d->running && now >= d->deadline) {
        d->running = false;
        return true;
    }
    return false;
}

static inline const char *bridge_command(bridge_t *d, const char *line, int64_t now) {
    bridge_expire(d,now);
    if (!strcmp(line, "MHI1 HELLO")) {
        d->running=false;
        return "MHI1 ID C3 " MHI_VERSION;
    }
    if (!strcmp(line, "MHI1 STOP")) {
        d->running=false;
        return "MHI1 OK STOP";
    }
    if (!strcmp(line, "MHI1 PING")) {
        d->deadline=now+WATCHDOG_US;
        return d->running ? "MHI1 PONG RUN" : "MHI1 PONG IDLE";
    }
    bool start = !strncmp(line, "MHI1 GO ", 8);
    if (!start && strncmp(line, "MHI1 SET ", 9)) return "MHI1 ERR SYNTAX";
    if (start == d->running) return "MHI1 ERR PHASE";
    uint8_t msg[9]={0}, b[8]={0};
    if (start) {
        if (!from_hex(line+8, 8, b)) return "MHI1 ERR HEX";
    } else {
        // Apply only edited fields so a concurrent controller command is not lost.
        if (!from_hex(line+9, 9, msg) || !msg[0]) return "MHI1 ERR HEX";
        state_bytes(d->state,b);
        for (unsigned i=0;i<8;i++) if (msg[0] & (1U<<i)) b[i]=msg[i+1];
    }
    mhi_state_t s={b[0],b[1],b[2],b[3],b[4],b[5],b[6],b[7]};
    if (!mhi_state_valid(&s)) return "MHI1 ERR RANGE";
    if (start || d->state.length!=s.length) d->active_length=s.length==33?33:20;
    if (start) d->seq=0;
    d->state=s;
    d->deadline=now+WATCHDOG_US;
    d->running=true;
    return start ? "MHI1 OK GO" : "MHI1 OK SET";
}

// MISO reports control flags for the next cycle. Auto mode latches 33
// on a verified AA announcement, even when still clocking just 20 bytes.
static inline void bridge_frame(bridge_t *d, const uint8_t *tx, const uint8_t *rx,
                                unsigned n, char out[192]) {
    if (mhi_apply(&d->state,rx,n) && d->state.length==0 && rx[0]==0xaa)
        d->active_length=33;
    uint8_t fields[8];
    char state[17], sent[67], got[67];
    state_bytes(d->state,fields);
    to_hex(fields,8,state);
    to_hex(tx,n,sent);
    to_hex(rx,n,got);
    snprintf(out,192,"MHI1 F %lu %s %s %s",(unsigned long)++d->seq,state,sent,got);
}

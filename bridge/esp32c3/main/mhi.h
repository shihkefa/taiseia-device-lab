// Appliance-side MHI CNS subset for the Alefa D17 controller.
// No ESP-IDF dependencies. Host tests exercise the same codec as the board.
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

typedef struct {
    uint8_t power, mode, fan, target, room, vertical, horizontal, length;
} mhi_state_t;

static inline bool mhi_state_valid(const mhi_state_t *s) {
    return s->power <= 1 && s->mode <= 4 &&
        (s->fan <= 2 || s->fan == 6 || s->fan == 7) &&
        s->target >= 32 && s->target <= 60 && s->room >= 1 && s->room <= 253 &&
        s->vertical <= 1 && s->horizontal <= 1 &&
        (!s->length || s->length == 33 || (s->length == 20 && !s->horizontal));
}

static inline unsigned mhi_sum(const uint8_t *b, unsigned n) {
    unsigned v = 0;
    for (unsigned i = 0; i < n; i++) v += b[i];
    return v;
}

static inline void mhi_status(const mhi_state_t *s, uint8_t *b, unsigned n) {
    if (n != 20 && n != 33) return;
    memset(b, 0, n);
    b[0] = 0x6c; b[1] = 0x80; b[2] = 4;
    b[3] = s->power | (s->mode << 2) | (s->vertical ? 0xc0 : 0x80);
    b[4] = (s->vertical ? 0 : 0x80) | s->fan;
    b[5] = s->target; // half degrees
    b[6] = s->room;   // quarter degrees + 61
    unsigned sum = mhi_sum(b, 18);
    b[18] = sum >> 8; b[19] = (uint8_t)sum;
    if (n == 33) {
        b[21] = 2;
        b[22] = s->horizontal;
        b[32] = (uint8_t)mhi_sum(b, 32);
    }
}

static inline bool mhi_reply_valid(const uint8_t *b, unsigned n) {
    if (n != 20 && n != 33) return false;
    if ((b[0] != 0xa9 && b[0] != 0xaa) || b[1] || b[2] != 7) return false;
    if (mhi_sum(b, 18) != (unsigned)(b[18] * 256 + b[19])) return false;
    return n == 20 || (b[0] == 0xaa && (uint8_t)mhi_sum(b, 32) == b[32]);
}

static inline bool mhi_apply(mhi_state_t *s, const uint8_t *b, unsigned n) {
    if (!mhi_reply_valid(b, n)) return false;
    mhi_state_t update = *s;
    if (b[3] & 2) update.power = b[3] & 1;
    if (b[3] & 0x20) update.mode = (b[3] >> 2) & 7;
    if (b[4] & 8) update.fan = b[4] & 7;
    if (b[5] & 0x80) update.target = b[5] & 0x7f;
    if (b[3] & 0x80) update.vertical = (b[3] >> 6) & 1;
    if (n == 33 && (b[22] & 2)) update.horizontal = b[22] & 1;
    if (!mhi_state_valid(&update)) return false;
    *s = update;
    return true;
}

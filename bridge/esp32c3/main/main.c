// ESP32-C3 SuperMini -> Alefa D17. Use native USB Serial/JTAG, not UART0.
#include "bridge.h"
#include "driver/gpio.h"
#include "driver/spi_master.h"
#include "driver/usb_serial_jtag.h"
#include "esp_rom_gpio.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "soc/spi_periph.h"

enum { PIN_SCK=4, PIN_MOSI=5, PIN_MISO=6 };
static spi_device_handle_t spi;
static bridge_t bridge;
static int64_t due;

static void passive(void) {
    if (spi) {
        ESP_ERROR_CHECK(spi_bus_remove_device(spi));
        ESP_ERROR_CHECK(spi_bus_free(SPI2_HOST));
        spi=NULL;
    }
    // No clock or strong output while waiting for the browser.
    const gpio_config_t pins={
        .pin_bit_mask=(1ULL<<PIN_SCK)|(1ULL<<PIN_MOSI)|(1ULL<<PIN_MISO),
        .mode=GPIO_MODE_INPUT,.pull_up_en=GPIO_PULLUP_ENABLE
    };
    ESP_ERROR_CHECK(gpio_config(&pins));
}
static bool start_bus(void) {
    spi_bus_config_t bus={
        .mosi_io_num=PIN_MOSI,.miso_io_num=-1,.sclk_io_num=PIN_SCK,
        .quadwp_io_num=-1,.quadhd_io_num=-1,
        .data4_io_num=-1,.data5_io_num=-1,.data6_io_num=-1,.data7_io_num=-1,
        .flags=SPICOMMON_BUSFLAG_MASTER|SPICOMMON_BUSFLAG_GPIO_PINS,
        .max_transfer_sz=36
    };
    if (spi_bus_initialize(SPI2_HOST,&bus,SPI_DMA_DISABLED)!=ESP_OK) return false;
    // Avoid dual-I/O initialisation putting even a momentary output on C6 TX.
    esp_rom_gpio_connect_in_signal(PIN_MISO,spi_periph_signal[SPI2_HOST].spiq_in,false);
    // ESP32-C3: 40 MHz XTAL / 16 / 64 = 39.0625 kHz. Using the default
    // 80 MHz APB clock would silently double this rate at maximum division.
    const spi_device_interface_config_t device={
        .mode=3,.clock_source=SPI_CLK_SRC_XTAL,.clock_speed_hz=39063,
        .spics_io_num=-1,.queue_size=1,
        .flags=SPI_DEVICE_BIT_LSBFIRST
    };
    if (spi_bus_add_device(SPI2_HOST,&device,&spi)!=ESP_OK) {
        spi=NULL;
        spi_bus_free(SPI2_HOST);
        return false;
    }
    int khz=0;
    if (spi_device_get_actual_freq(spi,&khz)!=ESP_OK || khz!=39) {
        passive();
        return false;
    }
    return true;
}

static void line_out(const char *msg) {
    // The browser may disappear. Never let an absent USB reader stall SPI.
    char wire[200];
    int len=snprintf(wire,sizeof wire,"%s\n",msg);
    if (len>0 && len<(int)sizeof wire)
        (void)usb_serial_jtag_write_bytes(wire,(size_t)len,pdMS_TO_TICKS(3));
}
static void command(const char *line) {
    const char *ack=bridge_command(&bridge,line,esp_timer_get_time());
    if (!bridge.running && spi) passive();
    if (bridge.running && !spi) {
        if (!start_bus()) {
            bridge.running=false;
            passive();
            line_out("MHI1 ERR SPI");
            return;
        }
        due=esp_timer_get_time();
    }
    line_out(ack);
}

static void parse_usb(uint8_t c) {
    static char line[64];
    static size_t used;
    static bool discard;
    if (c=='\n') {
        if (!discard && used) { line[used]=0; command(line); }
        discard=false; used=0;
    } else if (c!='\r') {
        if (c<32 || c>126 || used>=sizeof line-1) discard=true;
        else if (!discard) line[used++]=(char)c;
    }
}

static void transfer(void) {
    // FIFO mode permits a single contiguous 160/264-clock transaction.
    // The controller detects a frame boundary by 1 ms SCK silence.
    uint8_t tx[36]={0},rx[36]={0};
    const unsigned n=bridge.active_length;
    mhi_status(&bridge.state,tx,n);
    spi_transaction_t frame={.length=n*8,.rxlength=n*8,.tx_buffer=tx,.rx_buffer=rx};
    if (spi_device_transmit(spi,&frame)!=ESP_OK) {
        bridge.running=false;
        passive();
        line_out("MHI1 ERR SPI");
        return;
    }
    char out[192];
    bridge_frame(&bridge,tx,rx,n,out);
    line_out(out);
}

void app_main(void) {
    passive();
    usb_serial_jtag_driver_config_t cfg={.rx_buffer_size=1024,.tx_buffer_size=2048};
    ESP_ERROR_CHECK(usb_serial_jtag_driver_install(&cfg));
    for (;;) {
        uint8_t buf[128];
        int got=usb_serial_jtag_read_bytes(buf,sizeof buf,pdMS_TO_TICKS(5));
        if (bridge_expire(&bridge,esp_timer_get_time())) {
            passive();
            line_out("MHI1 ERR TIMEOUT");
        }
        for (int i=0;i<got;i++) parse_usb(buf[i]);
        const int64_t now=esp_timer_get_time();
        if (bridge.running && now>=due) {
            due=now+FRAME_INTERVAL_US;
            transfer();
        }
    }
}

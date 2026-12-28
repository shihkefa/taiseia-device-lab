"""Exercise the browser's engine with the real Benas09/FujitsuAC host controller.

From the simulator root with Python 3.9+, Node 20+ and GNU g++ on PATH:
    python tests/benas09-host.py ../ref-fujitsu
For LLVM MinGW or Clang:
    python tests/benas09-host.py ../ref-fujitsu --compiler clang++ --clang
To also replay the full suite through the experimental CH340 request sampler:
    python tests/benas09-host.py ../ref-fujitsu --ch34024

Use a local checkout with src/ and test/host/Arduino.h (tested with 1.4.12).
Only the Arduino clock and Stream are simulated. This does not test voltage,
polarity or browser/USB latency. All build products use a temporary directory.
"""
import argparse
import os
from pathlib import Path
import subprocess
import tempfile


HOST = r"""
#include "TFSXW1Controller.h"
#include <cassert>
#include <deque>
#include <iostream>
#include <string>
#include <vector>
namespace E = FujitsuAC::TFSXW1Enums;
unsigned long now_ms = 0;
unsigned long millis() { return now_ms; }

struct Serial : Stream {
    std::deque<uint8_t> rx;
    std::vector<uint8_t> tx;
    int available() override { return int(rx.size()); }
    int read() override {
        if (rx.empty()) return -1;
        int value = rx.front();
        rx.pop_front();
        return value;
    }
    size_t write(const uint8_t *data, size_t size) override {
        assert(tx.empty());
        tx.assign(data, data + size);
        return size;
    }
};

int main() {
    Serial serial;
    FujitsuAC::TFSXW1Controller controller(serial);
    controller.setDebugCallback([](const char *level, const char *message) {
        if (std::string(level) == "error") {
            std::cerr << "Controller error at " << millis() << " ms: " << message << std::endl;
            std::exit(1);
        }
    });
    controller.setup();
    std::string action, value;
    while (std::cin >> action >> value) {
        const int raw = std::stoi(value);
        if (action == "temp") controller.setTemp(value.c_str());
        else if (action == "power") controller.setPower(E::Power(raw));
        else if (action == "mode") controller.setMode(E::Mode(raw));
        else if (action == "fan") controller.setFanSpeed(E::FanSpeed(raw));
        else if (action == "vertical") controller.setVerticalSwing(E::VerticalSwing(raw));
        else if (action == "horizontal") controller.setHorizontalSwing(E::HorizontalSwing(raw));
        else if (action == "positionV") controller.setVerticalAirflow(E::VerticalAirflow(raw));
        else if (action == "positionH") controller.setHorizontalAirflow(E::HorizontalAirflow(raw));
        else if (action == "economy") controller.setEconomy(E::EconomyMode(raw));
        else if (action == "minimumHeat") controller.setMinimumHeat(E::MinimumHeat(raw));
        else if (action == "human") controller.setHumanSensor(E::HumanSensor(raw));
        else if (action == "saving") controller.setEnergySavingFan(E::EnergySavingFan(raw));
        else if (action == "powerful") controller.setPowerful(E::Powerful(raw));
        else if (action == "quiet") controller.setOutdoorUnitLowNoise(E::OutdoorUnitLowNoise(raw));
        else if (action == "coilDry") controller.setCoilDry(E::CoilDry(raw));
        else assert(action == "poll");

        const auto deadline = millis() + 1000;
        while (serial.tx.empty() && millis() < deadline) {
            ++now_ms;
            controller.loop();
        }
        if (serial.tx.empty()) {
            std::cerr << "No request for " << action << " at " << millis() << " ms\n";
            return 1;
        }
        std::cout << "[" << millis();
        for (auto b : serial.tx) std::cout << "," << unsigned(b);
        std::cout << "]" << std::endl;

        unsigned size;
        if (!(std::cin >> size) || size < 8 || size > 128) return 1;
        // 9600 8N1, 10 bits per byte; allow 30 ms for appliance turnaround.
        const auto sent = millis();
        const auto requestSize = serial.tx.size();
        serial.tx.clear();
        for (unsigned n = 1; n <= size; ++n) {
            unsigned b;
            if (!(std::cin >> b) || b > 255) return 1;
            const auto arrival = sent + 30 + ((requestSize + n)*10000 + 9599)/9600;
            while (millis() < arrival) {
                ++now_ms;
                if (millis() == arrival) serial.rx.push_back(uint8_t(b));
                controller.loop();
            }
        }
        assert(serial.rx.empty() && serial.tx.empty());
        size_t count = 0;
        auto registers = controller.getAllRegisters(count);
        std::cout << "[";
        for (size_t i = 0; i < count; ++i) {
            if (i) std::cout << ",";
            std::cout << "[" << registers[i].address << "," << registers[i].value << "]";
        }
        std::cout << "]" << std::endl;
    }
}
"""


def main():
    cli = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    cli.add_argument("reference", type=Path, help="Local Benas09/FujitsuAC checkout")
    cli.add_argument("--compiler", default=os.environ.get("CXX", "g++"))
    cli.add_argument("--node", default="node")
    cli.add_argument("--clang", action="store_true", help="Adapt two GNU VLAs for Clang in a temporary copy")
    cli.add_argument("--ch34024", action="store_true",
                     help="Also test experimental CH340 request sampling after the ordinary 9600 run")
    args = cli.parse_args()
    ref = args.reference.resolve()
    src, host = ref / "src", ref / "test/host"
    if not (host / "Arduino.h").is_file():
        cli.error(f"Missing host stub at {host / 'Arduino.h'}")
    with tempfile.TemporaryDirectory() as temp:
        out = Path(temp)
        bridge = out / "stream.cpp"
        bridge.write_text(HOST, encoding="utf-8")
        exe = out / "controller.exe"
        controller = src / "TFSXW1Controller.cpp"
        flags = ["-std=gnu++17", "-O1", "-UNDEBUG", "-I", host, "-I", src]
        if os.name == "nt":
            flags.append("-static")
        if args.clang:
            # Clang rejects GNU initialized VLAs. Change only scratch space
            # in the temporary translation unit, preserving uart.write length.
            original = controller.read_text(encoding="utf-8")
            declaration = "uint8_t request[bufferSize]"
            if original.count(declaration) != 2:
                cli.error("Controller declarations changed; inspect upstream before using --clang")
            controller = out / controller.name
            controller.write_text(original.replace(declaration, "uint8_t request[128]"), encoding="utf-8")
            print("Clang: temporary replacement of two GNU VLAs with 128-byte scratch arrays", flush=True)
            flags += ["-Wno-c++11-narrowing", "-Wno-pragma-once-outside-header"]
        subprocess.run([args.compiler, *flags, bridge, controller, src / "RegistryTable.cpp",
                        src / "Buffer.cpp", "-o", exe], check=True)
        command = [args.node, Path(__file__).resolve().with_suffix(".mjs"), exe]
        subprocess.run(command, check=True, timeout=45)
        if args.ch34024:
            subprocess.run([*command, "--ch34024"], check=True, timeout=45)


if __name__ == "__main__":
    main()

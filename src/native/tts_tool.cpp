#include "giga_edge/lib/runtime/runtime.h"
#include "giga_edge/modules/tts/synthesized_audio.h"
#include "giga_edge/nodes/registration.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <filesystem>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

namespace {

void Put(std::ofstream& output, uint32_t value, int bytes) {
  output.write(reinterpret_cast<const char*>(&value), bytes);
}

} // namespace

int main(int argc, char** argv) {
  if (argc != 4) {
    std::fprintf(stderr, "usage: gigaedge_tts <text> <output.wav> <model dir>\n");
    return 2;
  }
  try {
    giga_edge::EnsureNodesRegistered();
    const std::filesystem::path model = std::string(argv[3]) + "/tts/model";
    const auto temporary = std::filesystem::temp_directory_path() /
      ("gigaedge-tts-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
    std::filesystem::create_directories(temporary);
    std::filesystem::create_directory_symlink(model / "models", temporary / "models");
    std::filesystem::create_directory_symlink(model / "text", temporary / "text");
    std::ifstream original(model / "config.yaml");
    std::stringstream config;
    config << "num_threads: 2\n" << original.rdbuf();
    std::ofstream(temporary / "config.yaml") << config.str();
    giga_edge::Runtime runtime(temporary.string());
    struct Cleanup {
      std::filesystem::path path;
      ~Cleanup() { std::filesystem::remove_all(path); }
    } cleanup{temporary};
    std::vector<float> recorded;
    std::atomic<bool> finished{false};
    int sample_rate = 24000;
    runtime.Subscribe<giga_edge::SynthesizedAudio>({}, "audio", [&](const auto& audio, const std::any&) {
      sample_rate = audio.sample_rate;
      recorded.insert(recorded.end(), audio.samples.begin(), audio.samples.end());
      if (audio.is_last) finished.store(true);
    });
    runtime.Push<std::string>({}, "text", argv[1], 1);
    runtime.Push<std::string>({}, "voice", "voice_2", 1);
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(120);
    int tick = 1;
    auto next = std::chrono::steady_clock::now();
    while (!finished.load() && std::chrono::steady_clock::now() < deadline) {
      ++tick;
      runtime.Push<std::string>({}, "text", "", tick);
      runtime.Push<std::string>({}, "voice", "voice_2", tick);
      next += std::chrono::milliseconds(50);
      std::this_thread::sleep_until(next);
    }
    if (!finished.load()) throw std::runtime_error("TTS timeout");
    std::ofstream output(argv[2], std::ios::binary);
    const auto size = static_cast<uint32_t>(recorded.size() * 2);
    output.write("RIFF", 4);
    Put(output, 36 + size, 4);
    output.write("WAVEfmt ", 8);
    Put(output, 16, 4);
    Put(output, 1, 2);
    Put(output, 1, 2);
    Put(output, sample_rate, 4);
    Put(output, sample_rate * 2, 4);
    Put(output, 2, 2);
    Put(output, 16, 2);
    output.write("data", 4);
    Put(output, size, 4);
    for (const float sample : recorded) {
      Put(output, static_cast<uint16_t>(static_cast<int16_t>(std::clamp(sample, -1.0F, 1.0F) * 32767.0F)), 2);
    }
    return output ? 0 : 1;
  } catch (const std::exception& error) {
    std::fprintf(stderr, "gigaedge_tts: %s\n", error.what());
    return 1;
  }
}

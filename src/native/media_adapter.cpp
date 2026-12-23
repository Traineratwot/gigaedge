#include "giga_edge/lib/model_layout/model_layout.h"
#include "giga_edge/lib/runtime_manager/runtime_manager.h"
#include "giga_edge/modules/assistant_core/contracts/session.h"
#include "giga_edge/modules/mcp/capability.h"
#include "giga_edge/modules/mcp_http/http_connection.h"
#include "giga_edge/modules/personalization/capability.h"
#include "giga_edge/modules/personalization/environment.h"
#include "giga_edge/modules/tts/synthesized_audio.h"
#include "giga_edge/modules/web_transport_curl/curl_web_transport.h"
#include "giga_edge/nodes/registration.h"

#include <algorithm>
#include <any>
#include <array>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <iostream>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <unordered_set>
#include <utility>
#include <vector>

namespace {

using namespace giga_edge;

constexpr int kSampleRate = 16000;
constexpr int kSamplesPerTick = 800;
constexpr auto kTick = std::chrono::milliseconds(50);
constexpr auto kHouseTimeout = std::chrono::seconds(10);
constexpr uint32_t kMaxFrameSize = 2 * 1024 * 1024;
constexpr const char* kServerId = "ha";

struct Args {
  std::string ha_url;
  std::string model_dir;
  bool spotter_only = false;
};

Args ParseArgs(int argc, char** argv) {
  if (argc == 3 && std::string(argv[1]) == "--spotter-only") {
    return {"", argv[2], true};
  }
  if (argc == 4 && std::string(argv[1]) == "--ha-url") {
    return {argv[2], argv[3], false};
  }
  throw std::runtime_error("usage: gigaedge_media_adapter [--spotter-only | --ha-url <url>] <model dir>");
}

uint32_t ReadU32(const std::array<uint8_t, 4>& bytes) {
  return (static_cast<uint32_t>(bytes[0]) << 24) | (static_cast<uint32_t>(bytes[1]) << 16) |
    (static_cast<uint32_t>(bytes[2]) << 8) | static_cast<uint32_t>(bytes[3]);
}

void AppendU32(std::vector<uint8_t>& output, uint32_t value) {
  output.push_back(static_cast<uint8_t>(value >> 24));
  output.push_back(static_cast<uint8_t>(value >> 16));
  output.push_back(static_cast<uint8_t>(value >> 8));
  output.push_back(static_cast<uint8_t>(value));
}

bool ReadExact(std::istream& input, uint8_t* data, size_t size) {
  input.read(reinterpret_cast<char*>(data), static_cast<std::streamsize>(size));
  return static_cast<size_t>(input.gcount()) == size;
}

std::string JsonEscape(const std::string& value) {
  std::string result;
  for (const unsigned char c : value) {
    switch (c) {
      case '"': result += "\\\""; break;
      case '\\': result += "\\\\"; break;
      case '\b': result += "\\b"; break;
      case '\f': result += "\\f"; break;
      case '\n': result += "\\n"; break;
      case '\r': result += "\\r"; break;
      case '\t': result += "\\t"; break;
      default:
        if (c < 0x20) {
          constexpr char hex[] = "0123456789abcdef";
          result += "\\u00";
          result += hex[c >> 4];
          result += hex[c & 0x0f];
        } else {
          result += static_cast<char>(c);
        }
    }
  }
  return result;
}

class Output {
public:
  void Event(const std::string& json) {
    std::vector<uint8_t> payload(json.begin(), json.end());
    Write(1, payload);
  }

  void Audio(const SynthesizedAudio& audio) {
    if (audio.samples.empty()) {
      return;
    }
    std::vector<uint8_t> payload;
    payload.reserve(audio.samples.size() * 2);
    for (const float sample : audio.samples) {
      const auto value = static_cast<int16_t>(std::clamp(sample, -1.0F, 1.0F) * 32767.0F);
      payload.push_back(static_cast<uint8_t>(value));
      payload.push_back(static_cast<uint8_t>(static_cast<uint16_t>(value) >> 8));
    }
    Write(2, payload);
  }

private:
  void Write(uint8_t kind, const std::vector<uint8_t>& payload) {
    std::vector<uint8_t> frame;
    frame.reserve(5 + payload.size());
    frame.push_back(kind);
    AppendU32(frame, static_cast<uint32_t>(payload.size()));
    frame.insert(frame.end(), payload.begin(), payload.end());
    std::lock_guard lock(mutex_);
    std::cout.write(reinterpret_cast<const char*>(frame.data()), static_cast<std::streamsize>(frame.size()));
    std::cout.flush();
  }

  std::mutex mutex_;
};

struct Control {
  uint8_t kind = 0;
  std::string text;
};

class InputState {
public:
  void Audio(const std::vector<uint8_t>& payload) {
    if (payload.size() % 2 != 0) {
      throw std::runtime_error("PCM16 frame has an odd byte length");
    }
    std::lock_guard lock(mutex_);
    if (audio_.size() > kSampleRate * 5) {
      audio_.erase(audio_.begin(), audio_.end() - kSampleRate * 2);
    }
    for (size_t i = 0; i < payload.size(); i += 2) {
      const auto value = static_cast<int16_t>(static_cast<uint16_t>(payload[i]) |
        (static_cast<uint16_t>(payload[i + 1]) << 8));
      audio_.push_back(value / 32768.0F);
    }
  }

  void Command(uint8_t kind, const std::vector<uint8_t>& payload) {
    std::lock_guard lock(mutex_);
    controls_.push_back({kind, std::string(payload.begin(), payload.end())});
  }

  std::vector<float> TakeAudio() {
    std::lock_guard lock(mutex_);
    std::vector<float> result(kSamplesPerTick, 0.0F);
    const size_t count = std::min(result.size(), audio_.size());
    std::copy_n(audio_.begin(), count, result.begin());
    audio_.erase(audio_.begin(), audio_.begin() + static_cast<std::ptrdiff_t>(count));
    return result;
  }

  std::vector<Control> TakeControls() {
    std::lock_guard lock(mutex_);
    std::vector<Control> result;
    result.swap(controls_);
    return result;
  }

  void ClearAudio() {
    std::lock_guard lock(mutex_);
    audio_.clear();
  }

private:
  std::mutex mutex_;
  std::deque<float> audio_;
  std::vector<Control> controls_;
};

void ReadInput(InputState& state, std::atomic<bool>& stop) {
  try {
    while (!stop.load()) {
      uint8_t kind = 0;
      if (!ReadExact(std::cin, &kind, 1)) {
        break;
      }
      std::array<uint8_t, 4> size_bytes{};
      if (!ReadExact(std::cin, size_bytes.data(), size_bytes.size())) {
        throw std::runtime_error("truncated frame header");
      }
      const uint32_t size = ReadU32(size_bytes);
      if (size > kMaxFrameSize) {
        throw std::runtime_error("frame exceeds the size limit");
      }
      std::vector<uint8_t> payload(size);
      if (size && !ReadExact(std::cin, payload.data(), size)) {
        throw std::runtime_error("truncated frame payload");
      }
      if (kind == 1) {
        state.Audio(payload);
      } else if (kind >= 2 && kind <= 9) {
        state.Command(kind, payload);
        if (kind == 7) {
          break;
        }
      } else {
        throw std::runtime_error("unknown input frame type");
      }
    }
  } catch (const std::exception& error) {
    std::fprintf(stderr, "gigaedge_media_adapter: input: %s\n", error.what());
  }
  stop.store(true);
}

int Run(const Args& args) {
  EnsureNodesRegistered();
  const auto layout = ReadModelLayout(args.model_dir);
  const bool synthesis = std::any_of(layout.parts.begin(), layout.parts.end(), [](const RuntimePart& part) {
    return part.id == "tts";
  });
  if (!synthesis) {
    throw std::runtime_error("the model does not contain the tts part");
  }

  const char* token = std::getenv("GIGA_EDGE_HA_TOKEN");
  if (!args.spotter_only && (!token || !*token)) {
    throw std::runtime_error("no MCP token: set GIGA_EDGE_HA_TOKEN");
  }

  Output output;
  const auto personalization = std::make_shared<PersonalizationEnvironment>();
  EnvironmentsMap environments;
  CreatePersonalizationEnvironmentProvider(personalization)->RegisterEnvironments(environments);
  std::unordered_set<std::string> features;
  if (!args.spotter_only) {
    features = {"offline_assistant", "assistant_debug_text", "tts"};
  }
  RuntimeManager manager(layout.core, layout.parts, std::move(environments), features);
  const auto persona = CreatePersonalizationCapability(manager, personalization);
  manager.RegisterCapability<IPersonalizationCapability>(persona);
  persona->SetVoice("male");
  persona->SetPronoun(PersonalizationPronoun::FORMAL);
  if (const auto state = manager.InitialUpdateState(); !state.inactive_versions.empty()) {
    throw std::runtime_error("one or more model versions failed to load");
  }
  auto runtime = manager.Model();

  std::shared_ptr<web_transport_curl::CurlWebTransport> transport;
  mcp::ConnectionPtr house;
  std::shared_ptr<mcp::IMCPCapability> capability;
  if (!args.spotter_only) {
    transport = web_transport_curl::CreateCurlWebTransport(args.ha_url);
    if (!transport) {
      throw std::runtime_error("the web_transport_curl module is not built");
    }
    mcp_http::HttpConnectionOptions options;
    options.headers.emplace_back("Authorization", std::string("Bearer ") + token);
    house = mcp_http::CreateHttpConnection(transport, std::move(options));
    if (!house) {
      transport->Shutdown();
      throw std::runtime_error("the mcp_http module is not built");
    }
    capability = mcp::CreateMcpCapability(manager);
    manager.RegisterCapability<mcp::IMCPCapability>(capability);
    capability->OnConnectionAdded(kServerId, house);
    const auto deadline = std::chrono::steady_clock::now() + kHouseTimeout;
    while (capability->GetServerIds().empty()) {
      if (std::chrono::steady_clock::now() > deadline) {
        throw std::runtime_error("MCP server did not answer");
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }
  }

  std::atomic<bool> tts_active{false};
  std::atomic<bool> session_open{false};
  runtime->Subscribe<std::string>({}, "user_query_text", [&output](const std::string& text, const std::any&) {
    if (!text.empty()) {
      output.Event("{\"type\":\"command.final\",\"text\":\"" + JsonEscape(text) + "\"}");
    }
  });
  runtime->Subscribe<AssistantSessionEvents>({}, "assistant_session", [&output, &session_open](const auto& events, const std::any&) {
    for (const auto& event : events) {
      if (event.kind == AssistantSessionEvent::Kind::STARTED) {
        session_open.store(true);
        output.Event(std::string("{\"type\":\"session.started\",\"manual\":") + (event.manual ? "true" : "false") + "}");
      } else if (session_open.exchange(false)) {
        output.Event(
          "{\"type\":\"answer\",\"text\":\"" + JsonEscape(event.text) + "\",\"reason\":\"" +
          JsonEscape(event.reason) + "\",\"listenAgain\":" + (event.listen_again ? "true" : "false") + "}"
        );
      }
    }
  });
  runtime->Subscribe<SynthesizedAudio>({}, "tts_audio", [&output, &tts_active](const SynthesizedAudio& audio, const std::any&) {
    if (audio.samples.empty() && !tts_active.load()) {
      return;
    }
    if (!tts_active.exchange(true)) {
      output.Event("{\"type\":\"tts.started\",\"sampleRate\":" + std::to_string(audio.sample_rate) + "}");
    }
    output.Audio(audio);
    if (audio.is_last) {
      tts_active.store(false);
      output.Event("{\"type\":\"tts.finished\"}");
    }
  });

  InputState input;
  std::atomic<bool> stop{false};
  std::thread reader(ReadInput, std::ref(input), std::ref(stop));
  output.Event("{\"type\":\"ready\",\"sampleRate\":16000,\"tickMs\":50}");
  int32_t chunk_id = 0;
  auto next = std::chrono::steady_clock::now();
  while (!stop.load()) {
    std::string text;
    bool activate = false;
    bool cancel = false;
    bool reset = false;
    for (const auto& control : input.TakeControls()) {
      switch (control.kind) {
        case 2: text = control.text; break;
        case 3: reset = true; break;
        case 4: cancel = true; break;
        case 5: activate = true; break;
        case 6: output.Event("{\"type\":\"pong\"}"); break;
        case 7: stop.store(true); break;
        case 9: input.ClearAudio(); break;
        default: break;
      }
    }
    if (stop.load()) {
      break;
    }
    ++chunk_id;
    runtime->Push<std::vector<float>>({}, "audio", input.TakeAudio(), chunk_id);
    runtime->Push<std::string>({}, "debug_text", std::move(text), chunk_id);
    runtime->Push<bool>({}, "manual_activation", activate, chunk_id);
    runtime->Push<bool>({}, "cancel_session", cancel, chunk_id);
    runtime->Push<bool>({}, "dialogue_reset", reset, chunk_id);
    if (reset) {
      output.Event("{\"type\":\"reset\"}");
    }
    next += kTick;
    std::this_thread::sleep_until(next);
  }

  stop.store(true);
  if (reader.joinable()) {
    reader.detach();
  }
  if (house) {
    house->close();
    capability->OnConnectionRemoved(kServerId);
    transport->Shutdown();
  }
  return 0;
}

} // namespace

int main(int argc, char** argv) {
  try {
    return Run(ParseArgs(argc, argv));
  } catch (const std::exception& error) {
    std::fprintf(stderr, "gigaedge_media_adapter: %s\n", error.what());
    return 1;
  }
}

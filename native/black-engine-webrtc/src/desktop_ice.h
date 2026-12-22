#pragma once
#include <string>
#include <cstdint>

namespace blackstream {
// Consume the canonical URLs emitted by index.cjs. Avoid the library's URL
// regex and preserve TLS even when a turns: URL also requests TCP.
inline bool DecodeIcePart(const std::string& input, std::string& output) {
  output.clear();
  const auto hex = [](char c) -> int {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    return -1;
  };
  for (size_t i = 0; i < input.size(); ++i) {
    unsigned char c = input[i];
    if (c == '%') {
      if (i + 2 >= input.size()) return false;
      int hi = hex(input[i+1]), lo = hex(input[i+2]);
      if (hi < 0 || lo < 0) return false;
      c = static_cast<unsigned char>(hi * 16 + lo);
      i += 2;
    }
    if (c < 32 || c == 127) return false;
    output.push_back(static_cast<char>(c));
  }
  return true;
}

template<class Servers>
bool AddDesktopIce(Servers& servers, const std::string& url) {
  using Ice = typename Servers::value_type;
  auto schemeEnd = url.find(':');
  if (schemeEnd == std::string::npos) return false;
  auto scheme = url.substr(0, schemeEnd);
  const bool tls = scheme == "turns";
  const bool stun = scheme == "stun";
  if (!tls && !stun && scheme != "turn") return false;
  auto addr = url.substr(schemeEnd+1);
  auto query = addr.find('?');
  std::string params;
  if (query != std::string::npos) {
    params = addr.substr(query+1);
    addr.resize(query);
    if (stun || (params != "transport=tcp" && (tls || params != "transport=udp"))) return false;
  }
  std::string user, pass;
  auto at = addr.find('@');
  if (at != std::string::npos) {
    auto colon = addr.find(':');
    if (stun || colon >= at || !DecodeIcePart(addr.substr(0,colon),user) ||
        !DecodeIcePart(addr.substr(colon+1,at-colon-1),pass)) return false;
    addr.erase(0,at+1);
  }
  auto end = addr.find(']');
  auto sep = addr.find(':', end == std::string::npos ? 0 : end+1);
  auto host = addr.substr(0,sep);
  if (host.size() > 2 && host.front() == '[' && host.back() == ']')
    host = host.substr(1,host.size()-2);
  if (host.empty() || host.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-_:") != std::string::npos) return false;
  unsigned port = tls ? 5349 : 3478;
  if (sep != std::string::npos) {
    port = 0;
    for (auto c : addr.substr(sep+1)) {
      if (c < '0' || c > '9') return false;
      port = port * 10 + (c - '0');
      if (port > 65535) return false;
    }
    if (!port) return false;
  }
  if (stun) servers.emplace_back(host, static_cast<std::uint16_t>(port));
  else servers.emplace_back(host, static_cast<std::uint16_t>(port), user, pass,
    tls ? Ice::RelayType::TurnTls : params == "transport=tcp" ? Ice::RelayType::TurnTcp : Ice::RelayType::TurnUdp);
  return true;
}
}

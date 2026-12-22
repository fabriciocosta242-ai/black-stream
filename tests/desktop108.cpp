#include "../native/black-engine-webrtc/src/desktop_ice.h"
#include "../native/black-engine-webrtc/src/live_frame_cadence.h"
#include <rtc/configuration.hpp>
#include <cassert>
#include <iostream>
int main() {
  using namespace blackstream;
  rtc::Configuration cfg;
  assert(AddDesktopIce(cfg.iceServers,"stun:stun.example.com:19302"));
  assert(cfg.iceServers.back().port == 19302);
  assert(AddDesktopIce(cfg.iceServers,"turns:a%3Ab:p%40%2F%2B%25@[::1]?transport=tcp"));
  auto& relay=cfg.iceServers.back();
  assert(relay.username=="a:b" && relay.password=="p@/+%" && relay.hostname=="::1");
  assert(relay.port==5349 && relay.relayType==rtc::IceServer::RelayType::TurnTls);
  for(auto s:{"stun:","turn:host:99999","turn:user:%ZZ@host","turns:relay?transport=udp"})
    assert(!AddDesktopIce(cfg.iceServers,s));
  for (double hz : {30.,59.94,60.,90.,120.,144.,180.}) {
    LiveFrameCadence clock(60);
    int count=0;
    for(int i=0; i<hz*60; ++i) {
      const double arrival = i*1000./hz + std::sin(i*0.37)*1.5;
      if(clock.ShouldEmit(arrival,true,false)) ++count;
    }
    std::cout << hz << " Hz -> " << count/60. << " FPS" << std::endl;
    assert(count<=3601 && count>= (hz<59 ? 1799 : 3540));
  }
  LiveFrameCadence stalled(60);
  assert(stalled.ShouldEmit(0,true,false));
  assert(stalled.ShouldEmit(900,true,false));
  assert(!stalled.ShouldEmit(901,true,false));
  assert(!stalled.ShouldEmit(950,false,false));
}

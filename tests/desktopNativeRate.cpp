#include "../native/black-engine-webrtc/src/desktop_receiver_feedback.h"
#include <cassert>
#include <vector>
int main() {
  blackstream::ReceiverFeedback f;
  std::vector<std::uint8_t> rr(32);
  rr[0]=0x81; rr[1]=201; rr[3]=7; rr[11]=42; rr[12]=32; rr[19]=1;
  for(unsigned size=0;size<32;++size) f.Observe(rr.data(),size,42,0);
  f.Observe(rr.data(),32,41,0);
  assert(f.Read().reports==0);
  f.Observe(rr.data(),32,42,10);
  f.Observe(rr.data(),32,42,20);
  assert(f.Read().reports==1 && f.Read().lossUnits==32 && f.Read().lastMs==10);
  rr[19]=2; rr[12]=0;
  std::vector<std::uint8_t> compound{128,202,0,0};
  compound.insert(compound.end(),rr.begin(),rr.end());
  f.Observe(compound.data(),compound.size(),42,30);
  assert(f.Read().reports==2 && f.Read().lossUnits==32);
  rr[1]=200; rr[3]=12; rr[19]=3; rr[12]=64;
  rr.insert(rr.begin()+8,20,0);
  f.Observe(rr.data(),rr.size(),42,40);
  assert(f.Read().reports==3 && f.Read().lossUnits==96);
  rr[0]=0xa1; rr[39]=4; rr[51]=100;
  f.Observe(rr.data(),rr.size(),42,50);
  assert(f.Read().reports==3);
}

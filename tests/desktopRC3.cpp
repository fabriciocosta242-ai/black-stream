#include "../native/black-engine-webrtc/src/desktop_send_spacing.h"
#include <cassert>
int main(){
  using blackstream::VideoSpacingMs;
  assert(VideoSpacingMs(100,1600,16.6,false,false)==0);
  assert(VideoSpacingMs(100,1600,0,false,false)==3);
  assert(VideoSpacingMs(100,1600,0,true,false)==0);
  assert(VideoSpacingMs(100,1600,0,false,true)==0);
  assert(VideoSpacingMs(100,50,0,false,false)==0);
  assert(VideoSpacingMs(0xffffff00u,1244,1,false,false)==3);
  for(unsigned i=0;i<9000;i++){
    double delay=VideoSpacingMs(0,i,0,false,false);
    assert(delay>=0 && delay<=3);
  }
}

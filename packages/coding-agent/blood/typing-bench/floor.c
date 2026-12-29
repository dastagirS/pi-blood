#include <poll.h>
#include <string.h>
#include <termios.h>
#include <unistd.h>
int main(void){
  struct termios t; tcgetattr(0,&t); cfmakeraw(&t); tcsetattr(0,TCSANOW,&t);
  char line[64]; int n=0; char out[512]; char in[64];
  for(;;){
    struct pollfd p={0,POLLIN,0}; if(poll(&p,1,-1)<1) continue;
    int got=read(0,in,sizeof in); if(got<=0) return 0;
    for(int i=0;i<got;i++){ if(in[i]==0x15) n=0; else if(n<60) line[n++]=in[i]; }
    int at=0; memcpy(out,"\x1b[?2026h",8); at=8; memcpy(out+at,line,n); at+=n;
    while(at<195) out[at++]=' ';
    memcpy(out+at,"\x1b[?2026l",8); at+=8; write(1,out,at);
  }
}

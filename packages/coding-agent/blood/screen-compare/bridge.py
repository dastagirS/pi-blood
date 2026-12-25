import fcntl,os,pty,select,signal,struct,sys,termios
cols,rows=int(sys.argv[1]),int(sys.argv[2])
pid,fd=pty.fork()
if pid==0:
    os.execvpe(sys.argv[3],sys.argv[3:],os.environ)
fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack('HHHH',rows,cols,0,0))
def end(*_):
    try: os.kill(pid,signal.SIGKILL)
    except ProcessLookupError: pass
    sys.exit(0)
signal.signal(signal.SIGTERM,end)
while True:
    ready=select.select([0,fd],[],[])[0]
    if fd in ready:
        try: data=os.read(fd,65536)
        except OSError: break
        if not data: break
        os.write(1,data)
    if 0 in ready:
        data=os.read(0,65536)
        if not data: break
        os.write(fd,data)
end()

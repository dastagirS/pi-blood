import fcntl,json,os,pty,random,resource,select,signal,struct,subprocess,sys,termios,time
spec=json.load(open(sys.argv[1]))
cols,rows,keys=spec["cols"],spec["rows"],spec["keys"]
END=b"\x1b[?2026l"
pid,fd=pty.fork()
if pid==0:
    os.chdir(spec["cwd"])
    os.execvpe(spec["command"][0],spec["command"],spec["env"])
fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack("HHHH",rows,cols,0,0))
def read(limit):
    if not select.select([fd],[],[],max(0,limit))[0]: return b""
    try: return os.read(fd,1<<20)
    except OSError: raise SystemExit("app ended")
def quiet(calm,limit):
    out=b"";end=time.perf_counter()+limit
    while time.perf_counter()<end:
        got=read(calm)
        if not got: break
        out+=got
    return out
def until(mark,limit):
    out=b"";end=time.perf_counter()+limit
    while time.perf_counter()<end:
        out+=read(0.05)
        if mark.encode() in out: return True
    return False
def cpu():
    out=subprocess.run(["ps","-o","time=","-p",str(pid)],capture_output=True,text=True).stdout.strip()
    parts=out.replace("-",":").split(":");total=0.0
    for part in parts: total=total*60+float(part)
    return total
result={"missed":0}
try:
    quiet(1.0,15)
    for step in spec["steps"]:
        os.write(fd,step["send"].encode())
        if "until" in step and not until(step["until"],step.get("limit",30)): result["setup"]="not seen: "+step["until"]
        quiet(step.get("calm",0.4),step.get("limit",5) if not step.get("live") else 0.5)
    rng=random.Random(7);times=[];sizes=[];typed="";begun=cpu();clock=time.perf_counter()
    for index in range(keys):
        if len(typed)>=40:
            os.write(fd,b"\x15");typed="";end=time.perf_counter()+0.15
            while time.perf_counter()<end: read(0.02)
        rest=time.perf_counter()+(rng.uniform(*spec["gap"]))
        while time.perf_counter()<rest: read(rest-time.perf_counter())
        letter=rng.choice([c for c in "ABCDEFGHJKLMNPQRSTUVWXYZ" if c not in typed[-6:]]);typed+=letter
        want=typed[-4:].encode() if len(typed)>=4 else typed.encode()
        out=b"";sent=time.perf_counter();os.write(fd,letter.encode());seen=False
        while time.perf_counter()-sent<2:
            out+=read(0.01);at=out.find(want)
            if at>=0 and out.find(END,at)>=0: seen=True;break
        if seen: times.append((time.perf_counter()-sent)*1000);sizes.append(len(out))
        else: result["missed"]+=1
    result["cpu_ms_per_s"]=round((cpu()-begun)*1000/(time.perf_counter()-clock))
    times.sort();pick=lambda p: round(times[min(len(times)-1,int(len(times)*p))],1) if times else None
    result.update(n=len(times),p50=pick(.5),p95=pick(.95),p99=pick(.99),max=round(times[-1],1) if times else None,bytes=sorted(sizes)[len(sizes)//2] if sizes else None)
finally:
    os.kill(pid,signal.SIGKILL);os.waitpid(pid,0)
print(json.dumps(result))

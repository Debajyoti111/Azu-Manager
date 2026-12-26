"""Temporary: opens the release-type build on an emulator and walks through the level moments."""
import os, re, sqlite3, subprocess, sys, time
import xml.etree.ElementTree as ET
PKG='com.azublaze.questline'; OUT='shots'; os.makedirs(OUT,exist_ok=True)
def sh(*a,**k): return subprocess.run(['adb',*a],capture_output=True,timeout=90,**k)
def shell(c): return sh('shell',c).stdout.decode(errors='replace')
def nodes():
    for _ in range(6):
        shell('uiautomator dump /sdcard/u.xml >/dev/null 2>&1')
        x=shell('cat /sdcard/u.xml')
        try: return [n.attrib for n in ET.fromstring(x[x.index('<?xml'):]).iter('node')]
        except Exception: time.sleep(1)
    return []
def label(n): return (n.get('text') or n.get('content-desc') or n.get('hint') or '').strip()
def find(pat,cls=None):
    for n in nodes():
        if re.search(pat,label(n)) and (not cls or cls in n['class']):
            l,t,r,b=map(int,re.findall(r'\d+',n['bounds']))
            if r>l and b>t: return ((l+r)//2,(t+b)//2)
def tap(pat,cls=None,wait=20,need=True):
    end=time.time()+wait
    while time.time()<end:
        p=find(pat,cls)
        if p: shell(f'input tap {p[0]} {p[1]}'); print('tap',pat,p,flush=True); time.sleep(1.2); return True
        time.sleep(1)
    print('MISSING',pat,[label(n) for n in nodes() if label(n)][:60],flush=True); shot('missing')
    if need: sys.exit(1)
    return False
i=0
def shot(n):
    global i; i+=1
    open(f'{OUT}/{i:02d}-{n}.png','wb').write(sh('exec-out','screencap','-p').stdout); print('shot',n,flush=True)
def alive():
    p=shell(f'pidof {PKG}').strip(); print('pid',p,flush=True)
    if not p: shot('dead'); sys.exit('APP DIED')
def launch(): shell(f'monkey -p {PKG} -c android.intent.category.LAUNCHER 1'); time.sleep(9); alive()
def record(name,secs): return subprocess.Popen(['adb','shell',f'screenrecord --bit-rate 6000000 --time-limit {secs} /sdcard/{name}.mp4'])
def xp(l): 
    import math; return round(700*((l-1)/9)**(math.log(45/7)/math.log(29/9)))
def seed(total):
    shell(f'am force-stop {PKG}'); time.sleep(1)
    root=shell(f"find /data/data/{PKG} /data/user/0/{PKG} -name azu.sqlite 2>/dev/null").split()[0]
    print('db',root)
    for s in ('','-wal','-shm'): sh('pull',root+s,'t.sqlite'+s)
    db=sqlite3.connect('t.sqlite'); db.execute('DELETE FROM xp_awards'); db.execute('DELETE FROM task_occurrences')
    db.execute("INSERT INTO xp_awards (source_key,event_type,award_date,xp,awarded_at_utc,hlc) VALUES ('task:x','task','2026-12-01',?,0,'0')",(total,))
    db.commit(); db.execute('PRAGMA wal_checkpoint(TRUNCATE)'); db.execute('PRAGMA journal_mode=DELETE'); db.close()
    sh('push','t.sqlite','/data/local/tmp/t.sqlite'); shell(f'cat /data/local/tmp/t.sqlite > {root}; rm -f {root}-wal {root}-shm')
    for s in ('','-wal','-shm'):
        if os.path.exists('t.sqlite'+s): os.remove('t.sqlite'+s)
def enter():
    launch()
    if not find('Drink a glass'): tap('^Azulul',need=False,wait=6); time.sleep(2)
sh('root'); time.sleep(3); sh('wait-for-device')
launch(); time.sleep(4); shot('first')
def typ(pat,t): tap(pat,'EditText',wait=30); shell(f'input text {t}'); time.sleep(.5)
f=[n for n in nodes() if 'EditText' in n['class']]; print([ (label(n),n['bounds']) for n in f])
def field(k,t):
    n=[n for n in nodes() if 'EditText' in n['class']][k]; l,a,r,b=map(int,re.findall(r'\d+',n['bounds'])); shell(f'input tap {(l+r)//2} {(a+b)//2}'); time.sleep(1); shell(f'input text {t}'); time.sleep(1)
field(0,'azulul'); field(1,'Azulul'); shell('input keyevent 4'); time.sleep(1)
tap('^Next$'); time.sleep(1); shot('gate-avatars'); tap('^Yuki'); tap('^(Next|Create account)$'); time.sleep(2)
tap('^Create account$',need=False,wait=5); time.sleep(3)
tap('^Add these habits$'); time.sleep(2)
for n in ('(?i)^not now','(?i)^skip','(?i)^later','(?i)^done$','(?i)^start'):
    if find(n): tap(n)
shot('today'); alive()
for level in (10,30,50):
    seed(xp(level)-5); enter(); shot(f'before-{level}')
    r=record(f'level-{level}',9); time.sleep(1.2)
    tap('Mark Drink a glass of water',wait=10); time.sleep(2); shot(f'unlock-{level}'); r.wait(); time.sleep(1)
    sh('pull',f'/sdcard/level-{level}.mp4',f'{OUT}/level-{level}.mp4'); alive()
    time.sleep(1); shot(f'after-{level}')
    for _ in range(4):
        if not tap('^(Collect|Continue|Later|Keep going|Not now)$',wait=5,need=False): break
        shot(f'next-{level}'); alive()
    if find('Mark Drink a glass of water'): tap('Mark Drink a glass of water',need=False)
def menu(item): tap('(?i)profiles and settings'); tap('^'+item)
menu('Levels and rewards'); time.sleep(2); shot('levels'); alive(); tap('^Back$')
menu('Avatars and frames'); time.sleep(2); shot('avatars'); tap('^Frames$'); time.sleep(1); shot('frames')
for _ in range(3): shell('input swipe 540 1700 540 500 300'); time.sleep(1)
shot('plus-frames'); tap('^Flames',need=False); time.sleep(1); shot('try-flames'); alive()
tap('^Unlock with Plus',need=False); time.sleep(2); shot('plus-page'); alive()
shell('settings put global animator_duration_scale 0; settings put global transition_animation_scale 0')
seed(xp(30)-5); enter(); tap('Mark Drink a glass of water',wait=10,need=False); time.sleep(2); shot('calm-30'); alive()
log=shell('logcat -d -b crash'); open(f'{OUT}/crash.txt','w').write(log); print('crash log bytes',len(log)); print(log[-1500:])
print('ALL DONE')

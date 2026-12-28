#!/bin/zsh
ROOT="/Users/developer/Library/Mobile Documents/com~apple~CloudDocs/Projets/FortExternalServer-season-13"
P="$ROOT/Binaries/Mac/MacReflectProbe"; PID=$(pgrep -f FortniteClient-Mac-Shipping | head -1)
LOG=/tmp/saturnad/logs/start$1.log; CAP=/tmp/saturnad/cap
probe() { echo "--- $(date +%T) $*"; "$P" $PID --with-host "$@" 2>&1 | grep -v "^\x1b" | grep -E "^  |^==" | tail -12; }
cd "$ROOT"; FIX_RB=c0cea061c07df66108fd567e87994055,7d2f0a549415f693e0c59323e325753a nohup node -r /tmp/saturnad/tools/fixrb.js Tools/Match/start.js lategame_solo > $LOG 2>&1 &
until grep -q "Athena world is live" $LOG; do sleep 1; done
sleep 3; probe "console:r.setres 1920x1080w"
until grep -q "the bus leaves" $LOG; do sleep 0.3; done
(/tmp/saturnad/rec/rec 16574 240 $CAP/lg$1_shots.mp4 > /tmp/saturnad/logs/rec$1.log 2>&1 &)
echo "rec start $(date +%T)"
until grep -q "received the loadout" $LOG; do sleep 0.3; done
echo "landed $(date +%T)"; grep "drops at" $LOG | cut -c1-120
sleep 2.5
probe goto:66716:25886:-1380 set-vitals:100:100 view:-8:-90 wait:1500
probe play-emote:EID_Hype orbit:-6:-90:250:5500 wait:500
probe play-emote:EID_Floss orbit:-14:250:610:5000 wait:300
probe orbit:-28:-90:270:6000 set-vitals:100:100
probe goto:66716:25886:-1380 equip:Stair view:-20:0 wait:500 build:Stair_W:-25:0:200 walk:0:700:jump build:Stair_W:-25:0:180 walk:0:700:jump build:Stair_W:-25:0:180 walk:0:700:jump build:Stair_W:-25:0:180 walk:0:800:jump wait:600 orbit:-20:0:180:2500
probe goto:66916:26886:-1380 set-vitals:100:100 view:-5:-90 wait:600 build:Wall:-5:-90:200 build:Wall:-5:0:150 build:Wall:-5:90:150 build:Wall:-5:180:150 build:RoofS:70:180:200 wait:400 orbit:-35:180:540:3500 wait:300
probe goto:66516:25586:-1380 equip:Assault view:-2:-90 wait:400 spawn-wall wait:300 fire:1800 wait:600
probe equip:Shotgun wait:500 spawn-wall wait:300 fire:250 wait:800 fire:250 wait:800 set-vitals:100:100
probe report-kill:solo wait:2000 report-kill:solo wait:2000 report-placement:5:30 wait:2500 report-placement:1:60 wait:3000
probe play-emote:EID_TakeTheL orbit:-5:-90:200:4500 wait:300
echo "done $(date +%T)"
